//! Finds 3D printers on the local network (spec, "Find printers on my
//! network"). Opt-in and gentle: it listens for what printers announce, asks
//! the ones that answer a discovery call, and only knocks on a few printer
//! ports when asked to (`Options::sweep`). Nothing is linked or changed here;
//! the app shows the finds and the person decides.
//!
//! - Bambu Lab: SSDP NOTIFY on UDP 2021 (model code, name, serial).
//! - Elegoo: SDCP discovery, `M99999` broadcast to UDP 3000.
//! - mDNS: OctoPrint and Moonraker hosts that advertise themselves.
//! - Port checks (ARP neighbours, or the whole subnet with `sweep`):
//!   Moonraker 7125 (confirmed with `/server/info`), Creality 9999 and 4408,
//!   Anycubic LAN mode 9883 + 18910, Bambu LAN 8883 + 990/6000.
//! - The MAC address comes from this computer's neighbour (ARP) table.
//!
//! Works on macOS, Windows and Linux.

use std::collections::{BTreeMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4, TcpStream, UdpSocket};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// How hard to look.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Options {
    /// Seconds to listen for announcements (Bambu repeats every few seconds).
    pub listen_secs: u64,
    /// Knock on printer ports at every address on this computer's local
    /// networks, not only the neighbours it already knows. Slower.
    pub sweep: bool,
}

impl Default for Options {
    fn default() -> Self {
        Options { listen_secs: 8, sweep: false }
    }
}

/// One printer (or likely printer) seen on the network.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Find {
    pub ip: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mac: Option<String>,
    /// "bambu", "elegoo", "moonraker", "octoprint", "anycubic", "creality".
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maker: Option<String>,
    /// The model as the printer names it (e.g. Elegoo's "Centauri Carbon").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The maker's model code (Bambu "N2S" is the A1); matches the catalog's
    /// `model_id`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_code: Option<String>,
    /// The name the owner gave it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub firmware: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    /// Printer ports that answered.
    #[serde(default)]
    pub ports: Vec<u16>,
    /// How it was found: "announced", "discovery reply", "mDNS", "port check".
    #[serde(default)]
    pub how: Vec<String>,
    /// True when the printer said what it is; false for a port-only clue.
    #[serde(default)]
    pub sure: bool,
}

/// What a scan found, with notes about anything that couldn't be checked.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Scan {
    pub finds: Vec<Find>,
    pub notes: Vec<String>,
    /// Addresses checked for printer ports.
    pub checked: usize,
    pub seconds: f32,
}

/// Looks for printers. Blocks for about `listen_secs` (plus the sweep).
pub fn scan(o: &Options) -> Scan {
    let start = Instant::now();
    let nets = local_nets();
    let mut notes = Vec::new();
    if nets.is_empty() {
        notes.push("This computer isn't on a local network.".to_string());
        return Scan { notes, ..Default::default() };
    }
    let listen = Duration::from_secs(o.listen_secs.clamp(2, 30));
    let found: Arc<Mutex<Vec<Find>>> = Arc::default();
    let notes_m: Arc<Mutex<Vec<String>>> = Arc::default();

    let mut jobs = Vec::new();
    {
        let (f, n, nets) = (found.clone(), notes_m.clone(), nets.clone());
        jobs.push(std::thread::spawn(move || match bambu_ssdp(&nets, listen) {
            Ok(v) => f.lock().unwrap().extend(v),
            Err(e) => n.lock().unwrap().push(e),
        }));
    }
    {
        let (f, n, nets) = (found.clone(), notes_m.clone(), nets.clone());
        jobs.push(std::thread::spawn(move || match elegoo_sdcp(&nets, Duration::from_secs(3)) {
            Ok(v) => f.lock().unwrap().extend(v),
            Err(e) => n.lock().unwrap().push(e),
        }));
    }
    {
        let (f, n) = (found.clone(), notes_m.clone());
        jobs.push(std::thread::spawn(move || match mdns(listen.min(Duration::from_secs(5))) {
            Ok(v) => f.lock().unwrap().extend(v),
            Err(e) => n.lock().unwrap().push(e),
        }));
    }
    // Port checks, while the listeners listen.
    let mine: HashSet<Ipv4Addr> = nets.iter().map(|n| n.ip).collect();
    let mut hosts: Vec<Ipv4Addr> = neighbours().keys().copied().filter(|ip| nets.iter().any(|n| n.contains(*ip))).collect();
    if o.sweep {
        for n in &nets {
            hosts.extend(n.hosts());
        }
    }
    hosts.retain(|h| !mine.contains(h));
    hosts.sort();
    hosts.dedup();
    let checked = hosts.len();
    let knocked = knock_all(&hosts);
    for j in jobs {
        let _ = j.join();
    }
    let mut finds = std::mem::take(&mut *found.lock().unwrap());
    finds.extend(knocked);
    notes.extend(std::mem::take(&mut *notes_m.lock().unwrap()));

    // One entry per address; what the printer said beats a port clue.
    let mut by_ip: BTreeMap<String, Find> = BTreeMap::new();
    for f in finds {
        match by_ip.get_mut(&f.ip) {
            Some(have) => merge(have, f),
            None => {
                by_ip.insert(f.ip.clone(), f);
            }
        }
    }
    // MACs last: the checks above fill this computer's neighbour table.
    let table = neighbours();
    let mut finds: Vec<Find> = by_ip.into_values().filter(|f| f.ip.parse::<Ipv4Addr>().map(|ip| !mine.contains(&ip)).unwrap_or(true)).collect();
    for f in &mut finds {
        if f.mac.is_none() {
            f.mac = f.ip.parse::<Ipv4Addr>().ok().and_then(|ip| table.get(&ip).cloned());
        }
        f.ports.sort();
        f.ports.dedup();
    }
    finds.sort_by_key(|f| f.ip.parse::<Ipv4Addr>().map(u32::from).unwrap_or(0));
    Scan { finds, notes, checked, seconds: start.elapsed().as_secs_f32() }
}

fn merge(a: &mut Find, b: Find) {
    if b.sure && !a.sure {
        let (ports, how) = (std::mem::take(&mut a.ports), std::mem::take(&mut a.how));
        let mac = a.mac.take();
        *a = b;
        a.ports.extend(ports);
        a.mac = a.mac.take().or(mac);
        for h in how {
            if !a.how.contains(&h) {
                a.how.push(h);
            }
        }
        return;
    }
    macro_rules! fill {
        ($($f:ident),*) => { $( if a.$f.is_none() { a.$f = b.$f; } )* };
    }
    fill!(mac, maker, model, model_code, name, serial, firmware, host);
    a.ports.extend(b.ports);
    for h in b.how {
        if !a.how.contains(&h) {
            a.how.push(h);
        }
    }
    a.sure |= b.sure;
}

// ---- local networks ----

#[derive(Debug, Clone, Copy)]
struct Net {
    ip: Ipv4Addr,
    mask: Ipv4Addr,
}

impl Net {
    fn contains(&self, ip: Ipv4Addr) -> bool {
        let m = u32::from(self.mask);
        u32::from(self.ip) & m == u32::from(ip) & m
    }
    fn broadcast(&self) -> Ipv4Addr {
        Ipv4Addr::from(u32::from(self.ip) | !u32::from(self.mask))
    }
    /// Every host address, at most a /22; a bigger network is cut to the /24
    /// this computer is in.
    fn hosts(&self) -> Vec<Ipv4Addr> {
        let mut m = u32::from(self.mask);
        if m.count_ones() < 22 {
            m = 0xffff_ff00;
        }
        let base = u32::from(self.ip) & m;
        let last = base | !m;
        (base + 1..last).map(Ipv4Addr::from).collect()
    }
}

fn private(ip: Ipv4Addr) -> bool {
    ip.is_private() || (ip.octets()[0] == 100 && (64..128).contains(&ip.octets()[1]))
}

/// This computer's own IPv4 addresses on its local networks.
pub fn own_addresses() -> Vec<Ipv4Addr> {
    local_nets().into_iter().map(|n| n.ip).collect()
}

fn local_nets() -> Vec<Net> {
    let mut v = Vec::new();
    for i in if_addrs::get_if_addrs().unwrap_or_default() {
        if i.is_loopback() {
            continue;
        }
        if let if_addrs::IfAddr::V4(a) = i.addr {
            if private(a.ip) && !a.ip.is_link_local() {
                v.push(Net { ip: a.ip, mask: a.netmask });
            }
        }
    }
    v
}

// ---- Bambu Lab: SSDP on UDP 2021 ----

const SSDP_GROUP: Ipv4Addr = Ipv4Addr::new(239, 255, 255, 250);

fn bambu_ssdp(nets: &[Net], listen: Duration) -> Result<Vec<Find>, String> {
    use socket2::{Domain, Protocol, Socket, Type};
    let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP)).map_err(|e| format!("Bambu check: {e}"))?;
    let _ = s.set_reuse_address(true);
    #[cfg(all(unix, not(any(target_os = "solaris", target_os = "illumos"))))]
    let _ = s.set_reuse_port(true);
    s.bind(&SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 2021)).into())
        .map_err(|e| format!("Couldn't listen for Bambu printers on UDP 2021 ({e}). Another app may be using it; close Bambu Studio and look again."))?;
    for n in nets {
        let _ = s.join_multicast_v4(&SSDP_GROUP, &n.ip);
    }
    let _ = s.set_broadcast(true);
    let sock: UdpSocket = s.into();
    // Ask too: some printers answer a search straight away.
    let ask = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1990\r\nMAN: \"ssdp:discover\"\r\nMX: 3\r\nST: urn:bambulab-com:device:3dprinter:1\r\n\r\n";
    let _ = sock.send_to(ask.as_bytes(), SocketAddrV4::new(SSDP_GROUP, 1990));
    let _ = sock.send_to(ask.as_bytes(), SocketAddrV4::new(SSDP_GROUP, 2021));
    let mine: HashSet<IpAddr> = nets.iter().map(|n| IpAddr::V4(n.ip)).collect();
    let mut out: Vec<Find> = Vec::new();
    let end = Instant::now() + listen;
    let mut buf = [0u8; 2048];
    while let Some(left) = end.checked_duration_since(Instant::now()) {
        let _ = sock.set_read_timeout(Some(left.max(Duration::from_millis(10))));
        match sock.recv_from(&mut buf) {
            Ok((n, from)) => {
                if mine.contains(&from.ip()) {
                    continue;
                }
                if let Some(f) = parse_bambu(&String::from_utf8_lossy(&buf[..n]), from.ip()) {
                    if !out.iter().any(|o| o.ip == f.ip) {
                        out.push(f);
                    }
                }
            }
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => break,
            Err(_) => break,
        }
    }
    Ok(out)
}

/// Reads a Bambu SSDP message (NOTIFY or a search reply).
pub fn parse_bambu(msg: &str, from: IpAddr) -> Option<Find> {
    // Only a printer's NOTIFY or its reply to a search; never a search (ours
    // or a slicer's), which carries the same ST.
    let first = msg.lines().next().unwrap_or("").trim();
    if !(first.starts_with("NOTIFY") || first.starts_with("HTTP/1.1 200")) {
        return None;
    }
    let mut h: BTreeMap<String, String> = BTreeMap::new();
    for line in msg.lines().skip(1) {
        if let Some((k, v)) = line.split_once(':') {
            h.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    let nt = h.get("nt").or_else(|| h.get("st")).map(String::as_str).unwrap_or("");
    if !nt.contains("bambulab") || !(h.contains_key("devmodel.bambu.com") || h.contains_key("usn")) {
        return None;
    }
    let ip = h.get("location").filter(|l| l.parse::<Ipv4Addr>().is_ok()).cloned().unwrap_or_else(|| from.to_string());
    let get = |k: &str| h.get(k).filter(|v| !v.is_empty()).cloned();
    Some(Find {
        ip,
        kind: "bambu".into(),
        maker: Some("Bambu Lab".into()),
        model_code: get("devmodel.bambu.com"),
        name: get("devname.bambu.com"),
        serial: get("usn"),
        firmware: get("devversion.bambu.com"),
        how: vec!["announced".into()],
        sure: true,
        ..Default::default()
    })
}

// ---- Elegoo: SDCP discovery on UDP 3000 ----

fn elegoo_sdcp(nets: &[Net], wait: Duration) -> Result<Vec<Find>, String> {
    let sock = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).map_err(|e| format!("Elegoo check: {e}"))?;
    let _ = sock.set_broadcast(true);
    let mut targets: Vec<Ipv4Addr> = nets.iter().map(Net::broadcast).collect();
    targets.push(Ipv4Addr::BROADCAST);
    for t in targets {
        let _ = sock.send_to(b"M99999", SocketAddrV4::new(t, 3000));
    }
    let mut out: Vec<Find> = Vec::new();
    let end = Instant::now() + wait;
    let mut buf = [0u8; 4096];
    while let Some(left) = end.checked_duration_since(Instant::now()) {
        let _ = sock.set_read_timeout(Some(left.max(Duration::from_millis(10))));
        match sock.recv_from(&mut buf) {
            Ok((n, from)) => {
                if let Some(f) = parse_elegoo(&buf[..n], from.ip()) {
                    if !out.iter().any(|o| o.ip == f.ip) {
                        out.push(f);
                    }
                }
            }
            Err(_) => break,
        }
    }
    Ok(out)
}

/// Reads an SDCP discovery reply.
pub fn parse_elegoo(bytes: &[u8], from: IpAddr) -> Option<Find> {
    let v: Value = serde_json::from_slice(bytes).ok()?;
    let d = v.get("Data")?;
    let d = d.get("Attributes").unwrap_or(d);
    let s = |k: &str| d.get(k).and_then(Value::as_str).map(str::trim).filter(|x| !x.is_empty()).map(String::from);
    let model = s("MachineName")?;
    Some(Find {
        ip: s("MainboardIP").filter(|i| i.parse::<Ipv4Addr>().is_ok()).unwrap_or_else(|| from.to_string()),
        kind: "elegoo".into(),
        maker: Some(s("BrandName").unwrap_or_else(|| "Elegoo".into())),
        model: Some(model),
        name: s("Name"),
        serial: s("MainboardID"),
        firmware: s("FirmwareVersion"),
        how: vec!["discovery reply".into()],
        sure: true,
        ..Default::default()
    })
}

// ---- mDNS: OctoPrint and Moonraker ----

fn mdns(wait: Duration) -> Result<Vec<Find>, String> {
    use mdns_sd::{ServiceDaemon, ServiceEvent};
    let d = ServiceDaemon::new().map_err(|e| format!("mDNS: {e}"))?;
    let kinds = [("_octoprint._tcp.local.", "octoprint"), ("_moonraker._tcp.local.", "moonraker")];
    let mut rx = Vec::new();
    for (t, k) in kinds {
        if let Ok(r) = d.browse(t) {
            rx.push((r, k));
        }
    }
    let mut out = Vec::new();
    let end = Instant::now() + wait;
    while Instant::now() < end {
        let mut any = false;
        for (r, k) in &rx {
            while let Ok(ev) = r.try_recv() {
                any = true;
                if let ServiceEvent::ServiceResolved(info) = ev {
                    for a in info.get_addresses() {
                        if let IpAddr::V4(ip) = a {
                            out.push(Find {
                                ip: ip.to_string(),
                                kind: k.to_string(),
                                host: Some(info.get_hostname().trim_end_matches('.').to_string()),
                                name: info.get_fullname().split("._").next().map(String::from),
                                ports: vec![info.get_port()],
                                how: vec!["mDNS".into()],
                                sure: true,
                                ..Default::default()
                            });
                        }
                    }
                }
            }
        }
        if !any {
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    let _ = d.shutdown();
    Ok(out)
}

// ---- port checks ----

/// Printer ports checked on each address, in order.
const PORTS: &[u16] = &[7125, 4408, 9999, 9883, 18910, 8883, 990, 6000];

fn knock_all(hosts: &[Ipv4Addr]) -> Vec<Find> {
    let queue = Arc::new(Mutex::new(hosts.to_vec()));
    let out: Arc<Mutex<Vec<Find>>> = Arc::default();
    let workers = hosts.len().clamp(1, 48);
    let mut js = Vec::new();
    for _ in 0..workers {
        let (q, o) = (queue.clone(), out.clone());
        js.push(std::thread::spawn(move || loop {
            let Some(ip) = q.lock().unwrap().pop() else { break };
            if let Some(f) = knock(ip) {
                o.lock().unwrap().push(f);
            }
        }));
    }
    for j in js {
        let _ = j.join();
    }
    let v = std::mem::take(&mut *out.lock().unwrap());
    v
}

fn open(ip: Ipv4Addr, port: u16) -> bool {
    TcpStream::connect_timeout(&SocketAddr::V4(SocketAddrV4::new(ip, port)), Duration::from_millis(350)).is_ok()
}

fn knock(ip: Ipv4Addr) -> Option<Find> {
    let open_ports: Vec<u16> = PORTS.iter().copied().filter(|p| open(ip, *p)).collect();
    let mut f = classify(&open_ports)?;
    f.ip = ip.to_string();
    if open_ports.contains(&7125) {
        if let Some((host, sure)) = moonraker(ip) {
            f.kind = "moonraker".into();
            f.host = host;
            f.sure = sure;
        }
    }
    Some(f)
}

/// What a set of open ports suggests. A clue, not proof.
pub fn classify(ports: &[u16]) -> Option<Find> {
    let has = |p| ports.contains(&p);
    let (kind, maker) = if has(9883) && has(18910) {
        ("anycubic", Some("Anycubic"))
    } else if has(8883) && (has(990) || has(6000)) {
        ("bambu", Some("Bambu Lab"))
    } else if has(7125) {
        ("moonraker", None)
    } else if has(9999) || has(4408) {
        ("creality", Some("Creality"))
    } else {
        return None;
    };
    Some(Find { kind: kind.into(), maker: maker.map(String::from), ports: ports.to_vec(), how: vec!["port check".into()], ..Default::default() })
}

/// Asks Moonraker who it is. Returns its hostname and whether it answered.
fn moonraker(ip: Ipv4Addr) -> Option<(Option<String>, bool)> {
    let a = ureq::AgentBuilder::new().timeout(Duration::from_secs(2)).build();
    let info: Value = a.get(&format!("http://{ip}:7125/server/info")).call().ok()?.into_json().ok()?;
    info.get("result")?.get("klippy_state")?;
    let host = a
        .get(&format!("http://{ip}:7125/printer/info"))
        .call()
        .ok()
        .and_then(|r| r.into_json::<Value>().ok())
        .and_then(|v| v["result"]["hostname"].as_str().map(String::from));
    Some((host, true))
}

// ---- the neighbour (ARP) table ----

/// IPv4 address → MAC (lowercase, colon separated), from this computer's
/// neighbour table.
pub fn neighbours() -> BTreeMap<Ipv4Addr, String> {
    #[cfg(target_os = "linux")]
    {
        if let Ok(s) = std::fs::read_to_string("/proc/net/arp") {
            return parse_proc_arp(&s);
        }
    }
    let mut cmd = std::process::Command::new("arp");
    if cfg!(windows) {
        cmd.arg("-a");
    } else {
        cmd.arg("-an");
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // no console window
    }
    match cmd.output() {
        Ok(o) => parse_arp(&String::from_utf8_lossy(&o.stdout)),
        Err(_) => BTreeMap::new(),
    }
}

/// Normalises a MAC like "0:1a:2b:c:d:e" or "00-1A-2B-0C-0D-0E".
pub fn norm_mac(s: &str) -> Option<String> {
    let parts: Vec<&str> = s.split([':', '-']).collect();
    if parts.len() != 6 {
        return None;
    }
    let mut out = Vec::with_capacity(6);
    for p in parts {
        let b = u8::from_str_radix(p, 16).ok()?;
        out.push(format!("{b:02x}"));
    }
    let m = out.join(":");
    (m != "00:00:00:00:00:00" && m != "ff:ff:ff:ff:ff:ff").then_some(m)
}

/// `arp -an` (macOS, BSD) and `arp -a` (Windows) output.
pub fn parse_arp(s: &str) -> BTreeMap<Ipv4Addr, String> {
    let mut m = BTreeMap::new();
    for line in s.lines() {
        let words: Vec<&str> = line.split_whitespace().collect();
        let ip = words.iter().find_map(|w| w.trim_matches(|c| c == '(' || c == ')').parse::<Ipv4Addr>().ok());
        let mac = words.iter().find_map(|w| norm_mac(w));
        if let (Some(ip), Some(mac)) = (ip, mac) {
            if !ip.is_multicast() && !ip.is_broadcast() {
                m.insert(ip, mac);
            }
        }
    }
    m
}

/// Linux `/proc/net/arp`.
pub fn parse_proc_arp(s: &str) -> BTreeMap<Ipv4Addr, String> {
    let mut m = BTreeMap::new();
    for line in s.lines().skip(1) {
        let w: Vec<&str> = line.split_whitespace().collect();
        if w.len() >= 4 && w[2] != "0x0" {
            if let (Ok(ip), Some(mac)) = (w[0].parse::<Ipv4Addr>(), norm_mac(w[3])) {
                m.insert(ip, mac);
            }
        }
    }
    m
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_bambu_notify() {
        let msg = "NOTIFY * HTTP/1.1\r\nHOST: 239.255.255.250:1990\r\nServer: UPnP/1.0\r\nLocation: 10.0.0.45\r\nNT: urn:bambulab-com:device:3dprinter:1\r\nUSN: 03919A000000000\r\nCache-Control: max-age=1800\r\nDevModel.bambu.com: N2S\r\nDevName.bambu.com: Shop A1\r\nDevConnect.bambu.com: lan\r\nDevBind.bambu.com: free\r\nDevVersion.bambu.com: 01.04.00.00\r\n\r\n";
        let f = parse_bambu(msg, "10.0.0.45".parse().unwrap()).unwrap();
        assert_eq!(f.ip, "10.0.0.45");
        assert_eq!(f.model_code.as_deref(), Some("N2S"));
        assert_eq!(f.name.as_deref(), Some("Shop A1"));
        assert_eq!(f.serial.as_deref(), Some("03919A000000000"));
        assert!(f.sure);
        assert!(parse_bambu("NOTIFY * HTTP/1.1\r\nNT: upnp:rootdevice\r\n", "10.0.0.2".parse().unwrap()).is_none());
        // Our own search, heard back on 2021, is not a printer.
        let search = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1990\r\nMAN: \"ssdp:discover\"\r\nMX: 3\r\nST: urn:bambulab-com:device:3dprinter:1\r\n\r\n";
        assert!(parse_bambu(search, "10.0.0.10".parse().unwrap()).is_none());
    }

    #[test]
    fn reads_elegoo_reply() {
        let j = br#"{"Id":"x","Data":{"Name":"Centauri","MachineName":"Centauri Carbon","BrandName":"ELEGOO","MainboardIP":"192.168.1.50","MainboardID":"abc123","ProtocolVersion":"V3.0.0","FirmwareVersion":"V1.1.29"}}"#;
        let f = parse_elegoo(j, "192.168.1.50".parse().unwrap()).unwrap();
        assert_eq!(f.model.as_deref(), Some("Centauri Carbon"));
        assert_eq!(f.serial.as_deref(), Some("abc123"));
        assert_eq!(f.maker.as_deref(), Some("ELEGOO"));
    }

    #[test]
    fn reads_neighbour_tables() {
        let mac = "? (10.0.0.1) at 74:ac:b9:1:2:3 on en0 ifscope [ethernet]\n? (10.0.0.9) at (incomplete) on en0 ifscope [ethernet]\n? (224.0.0.251) at 1:0:5e:0:0:fb on en0 ifscope permanent [ethernet]\n";
        let m = parse_arp(mac);
        assert_eq!(m.len(), 1);
        assert_eq!(m[&"10.0.0.1".parse().unwrap()], "74:ac:b9:01:02:03");
        let win = "Interface: 10.0.0.5 --- 0x7\n  Internet Address      Physical Address      Type\n  10.0.0.1              74-ac-b9-01-02-03     dynamic\n  10.0.0.255            ff-ff-ff-ff-ff-ff     static\n";
        let m = parse_arp(win);
        assert_eq!(m.len(), 1);
        let linux = "IP address       HW type     Flags       HW address            Mask     Device\n10.0.0.1         0x1         0x2         74:ac:b9:01:02:03     *        eth0\n10.0.0.7         0x1         0x0         00:00:00:00:00:00     *        eth0\n";
        assert_eq!(parse_proc_arp(linux).len(), 1);
    }

    #[test]
    fn port_clues() {
        assert_eq!(classify(&[9883, 18910]).unwrap().kind, "anycubic");
        assert_eq!(classify(&[8883, 6000]).unwrap().kind, "bambu");
        assert!(classify(&[8883]).is_none(), "a lone MQTT port could be anything");
        assert_eq!(classify(&[4408, 7125]).unwrap().kind, "moonraker");
        assert_eq!(classify(&[9999]).unwrap().kind, "creality");
        assert!(classify(&[]).is_none());
    }

    #[test]
    fn subnet_hosts() {
        let n = Net { ip: "192.168.1.10".parse().unwrap(), mask: "255.255.255.0".parse().unwrap() };
        assert_eq!(n.hosts().len(), 254);
        assert!(n.contains("192.168.1.145".parse().unwrap()));
        assert_eq!(n.broadcast(), "192.168.1.255".parse::<Ipv4Addr>().unwrap());
        let big = Net { ip: "192.168.1.10".parse().unwrap(), mask: "255.0.0.0".parse().unwrap() };
        assert_eq!(big.hosts().len(), 254);
    }

    #[test]
    fn printer_said_beats_port_clue() {
        let mut a = classify(&[8883, 6000]).unwrap();
        a.ip = "10.0.0.45".into();
        a.mac = Some("aa:bb:cc:dd:ee:ff".into());
        let b = parse_bambu("NOTIFY * HTTP/1.1\r\nNT: urn:bambulab-com:device:3dprinter:1\r\nDevModel.bambu.com: N2S\r\n", "10.0.0.45".parse().unwrap()).unwrap();
        merge(&mut a, b);
        assert!(a.sure);
        assert_eq!(a.model_code.as_deref(), Some("N2S"));
        assert_eq!(a.mac.as_deref(), Some("aa:bb:cc:dd:ee:ff"));
        assert!(a.ports.contains(&8883));
        assert_eq!(a.how, vec!["announced".to_string(), "port check".to_string()]);
    }
}
