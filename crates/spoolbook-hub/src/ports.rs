//! Which ports the Hub listens on, and what to do when one is taken.

use std::net::{SocketAddr, TcpListener, TcpStream};
use std::time::Duration;

use serde::Serialize;

pub const HUB_PORT: u16 = 443;
/// Tried in turn when 443 is taken, or needs rights SpoolBook doesn't have.
pub const HUB_FALLBACKS: [u16; 3] = [8443, 9443, 10443];
/// How many ports the slicer bridge tries, from its first one.
pub const BRIDGE_TRIES: u16 = 4;

/// Ports chosen by hand. A chosen port is used or refused, never swapped for
/// another one without saying so.
#[derive(Debug, Clone, Default)]
pub struct Rules {
    pub hub_chosen: bool,
    pub bridge_chosen: bool,
    /// Ports the Hub had before. It answers there too when they are free, so
    /// paired devices still find it.
    pub also: Vec<u16>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Trouble {
    /// Another program listens there.
    InUse,
    /// The system keeps it for programs with more rights (Linux, below 1024).
    NotAllowed,
    Other,
}

impl Trouble {
    pub fn say(self, port: u16) -> String {
        match self {
            Trouble::InUse => format!("Port {port} is being used by another program."),
            Trouble::NotAllowed => format!("This computer doesn't let SpoolBook use port {port}. Ports from 1024 up work."),
            Trouble::Other => format!("Port {port} can't be used on this computer."),
        }
    }

    /// Like `say`, with the other program's name when the system tells it.
    pub fn explain(self, port: u16) -> String {
        match (self, if self == Trouble::InUse { who(port) } else { None }) {
            (_, Some(name)) => format!("Port {port} is being used by {name}."),
            _ => self.say(port),
        }
    }
}

/// A free port close to `port` that isn't in `skip`: 443 gives 8443 or one after it.
pub fn suggest(port: u16, skip: &[u16]) -> Option<u16> {
    let first = if port < 1024 { port + 8000 } else { port.checked_add(1)? };
    (first..=first.saturating_add(30)).find(|p| !skip.contains(p) && check(*p).is_ok())
}

/// The program that listens on `port`. The system may not say, as for programs
/// of another user, and then there is no name.
pub fn who(port: u16) -> Option<String> {
    #[cfg(target_os = "macos")]
    return mac_name(&run("/usr/sbin/lsof", &["-nP", "+c", "0", &format!("-iTCP:{port}"), "-sTCP:LISTEN", "-Fc"])?);
    #[cfg(target_os = "linux")]
    return linux_name(&run("ss", &["-H", "-ltnp", &format!("sport = :{port}")])?);
    #[cfg(windows)]
    {
        let pid = windows_pid(&run("netstat", &["-ano", "-p", "TCP"])?, port)?;
        return windows_name(&run("tasklist", &["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])?);
    }
    #[allow(unreachable_code)]
    {
        let _ = port;
        None
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", windows))]
fn run(program: &str, args: &[&str]) -> Option<String> {
    let mut c = std::process::Command::new(program);
    c.args(args).stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // no console window
    }
    c.output().ok().map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
}

fn clean(name: &str) -> Option<String> {
    let name: String = name.replace("\\x20", " ").chars().filter(|c| !c.is_control()).take(60).collect();
    Some(name.trim().to_string()).filter(|n| !n.is_empty())
}

/// `lsof -Fc` writes the name on a line that starts with "c".
#[cfg(any(target_os = "macos", test))]
fn mac_name(out: &str) -> Option<String> {
    clean(out.lines().find_map(|l| l.strip_prefix('c'))?)
}

/// `ss -p` ends a line with `users:(("name",pid=1,fd=2))`.
#[cfg(any(target_os = "linux", test))]
fn linux_name(out: &str) -> Option<String> {
    clean(out.split_once("users:((\"")?.1.split_once('"')?.0)
}

/// `netstat -ano` in any language: a listener has no other end (port 0).
#[cfg(any(windows, test))]
fn windows_pid(out: &str, port: u16) -> Option<u32> {
    out.lines().find_map(|l| {
        let c: Vec<&str> = l.split_whitespace().collect();
        let (here, there, pid) = (c.get(1)?, c.get(2)?, c.last()?);
        (here.ends_with(&format!(":{port}")) && there.ends_with(":0")).then(|| pid.parse().ok())?
    })
}

/// `"name.exe","1234",...`; a sentence without quotes when it is gone.
#[cfg(any(windows, test))]
fn windows_name(out: &str) -> Option<String> {
    let name = out.trim().strip_prefix('"')?.split_once('"')?.0;
    clean(name.strip_suffix(".exe").unwrap_or(name))
}

/// Listens on `port` (0: any free one), on every address of this computer.
pub fn listen(port: u16) -> Result<TcpListener, Trouble> {
    // macOS lets two programs have the same port when one of them only listens
    // on this computer's own address, and that one gets the local visitors.
    if port != 0 && TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], port)), Duration::from_millis(250)).is_ok() {
        return Err(Trouble::InUse);
    }
    let l = TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port))).map_err(|e| match e.kind() {
        std::io::ErrorKind::AddrInUse => Trouble::InUse,
        std::io::ErrorKind::PermissionDenied => Trouble::NotAllowed,
        _ => Trouble::Other,
    })?;
    l.set_nonblocking(true).map_err(|_| Trouble::Other)?;
    Ok(l)
}

/// Whether `port` could be used right now.
pub fn check(port: u16) -> Result<(), Trouble> {
    listen(port).map(drop)
}

/// The Hub's own port. Waits a moment for one that is just being let go, as
/// when the Hub restarts.
pub(crate) async fn hub(port: u16, chosen: bool) -> Result<TcpListener, String> {
    let mut first = Trouble::Other;
    for _ in 0..8 {
        match listen(port) {
            Ok(l) => return Ok(l),
            Err(e) => first = e,
        }
        if first != Trouble::InUse {
            break;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    if chosen {
        return Err(format!("{} Choose another port, or go back to the automatic one, in Hub Settings › Advanced services.", first.explain(port)));
    }
    HUB_FALLBACKS.into_iter().filter(|p| *p != port).find_map(|p| listen(p).ok()).ok_or_else(|| {
        let tried = HUB_FALLBACKS.map(|p| p.to_string()).join(", ");
        format!("{} So are the ports SpoolBook tries next ({tried}). Choose a free one in Hub Settings › Advanced services.", first.explain(port))
    })
}

pub(crate) fn bridge(first: u16, chosen: bool) -> Option<TcpListener> {
    let tries = if chosen { 1 } else { BRIDGE_TRIES };
    (first..first.saturating_add(tries)).find_map(|p| listen(p).ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_chosen_port_is_never_swapped() {
        // Only on this computer's own address, as many programs listen.
        let other = TcpListener::bind("127.0.0.1:0").unwrap();
        let taken = other.local_addr().unwrap().port();
        assert_eq!(check(taken), Err(Trouble::InUse));
        assert!(hub(taken, true).await.unwrap_err().contains(&taken.to_string()));
        assert!(bridge(taken, true).is_none());
        drop(other);
        assert_eq!(check(taken), Ok(()));
        assert_eq!(hub(taken, true).await.unwrap().local_addr().unwrap().port(), taken);
    }

    #[test]
    fn names_the_other_program() {
        assert_eq!(mac_name("p412\ncOther\\x20App\nf7\n").as_deref(), Some("Other App"));
        assert_eq!(mac_name(""), None);
        let ss = "LISTEN 0 511 0.0.0.0:8443 0.0.0.0:* users:((\"nginx\",pid=9,fd=6),(\"nginx\",pid=8,fd=6))";
        assert_eq!(linux_name(ss).as_deref(), Some("nginx"));
        assert_eq!(linux_name("LISTEN 0 511 0.0.0.0:8443 0.0.0.0:*"), None);
        let netstat = "\n  Proto  Local Address  Foreign Address  State  PID\n  TCP  0.0.0.0:18443  0.0.0.0:0  ABH\u{d6}REN  7\n  TCP  10.0.0.2:8443  10.0.0.3:5000  HERGESTELLT  5\n  TCP  0.0.0.0:8443  0.0.0.0:0  ABH\u{d6}REN  1234\n";
        assert_eq!((windows_pid(netstat, 8443), windows_pid(netstat, 80)), (Some(1234), None));
        assert_eq!(windows_name("\"httpd.exe\",\"1234\",\"Services\",\"0\",\"9 K\"\r\n").as_deref(), Some("httpd"));
        assert_eq!(windows_name("INFO: No tasks are running"), None);
    }

    #[test]
    fn suggests_a_free_port_nearby() {
        let other = TcpListener::bind("127.0.0.1:0").unwrap();
        let taken = other.local_addr().unwrap().port();
        // Another program may take the port right after it was suggested.
        let still_free = |p: u16| check(p).is_ok();
        assert!((0..5).any(|_| suggest(taken - 1, &[]).is_none_or(still_free)));
        if let Some(p) = suggest(taken - 1, &[]) {
            assert_ne!(p, taken);
            assert_ne!(suggest(taken - 1, &[p]), Some(p));
        }
        assert!(suggest(443, &[]).is_none_or(|p| (8443..=8473).contains(&p)));
        assert_eq!(suggest(u16::MAX, &[]), None);
        #[cfg(any(target_os = "macos", windows))]
        assert!(who(taken).is_some() && Trouble::InUse.explain(taken) != Trouble::InUse.say(taken));
    }
}
