//! Web requests for plug-ins. SpoolBook makes them, so it decides: only to
//! places the manifest names, never quietly to somewhere else.

use std::collections::BTreeMap;
use std::io::Read;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use url::Url;

const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_SENT: usize = 1024 * 1024;
const MAX_ANSWER: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub url: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
}

/// A place a plug-in may connect to.
#[derive(Debug, Clone, PartialEq)]
pub enum Place {
    /// A public website: HTTPS, and never something on the home network.
    Website(String),
    /// An address the person typed: exactly that scheme, host and port.
    Typed(Url),
}

/// An address a person types into a "url" setting.
pub fn address(s: &str) -> Result<Url, String> {
    let u = Url::parse(s).map_err(|_| "type a full address, like http://192.168.1.20:7912")?;
    if !matches!(u.scheme(), "http" | "https") || u.host_str().is_none_or(str::is_empty) {
        return Err("type a full address, like http://192.168.1.20:7912".into());
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err("leave the name and password out of the address".into());
    }
    Ok(u)
}

impl Place {
    fn covers(&self, u: &Url) -> bool {
        match self {
            Place::Website(h) => u.scheme() == "https" && u.host_str() == Some(h) && u.port_or_known_default() == Some(443),
            Place::Typed(t) => u.scheme() == t.scheme() && u.host_str() == t.host_str() && u.port_or_known_default() == t.port_or_known_default(),
        }
    }

    pub fn name(&self) -> String {
        match self {
            Place::Website(h) => h.clone(),
            Place::Typed(u) => format!("{}{}", u.host_str().unwrap_or_default(), u.port().map(|p| format!(":{p}")).unwrap_or_default()),
        }
    }
}

/// Which allowed place a request goes to.
pub fn place<'a>(r: &Request, places: &'a [Place]) -> Result<(Url, &'a Place), String> {
    let u = Url::parse(&r.url).map_err(|_| format!("{:?} isn't a full web address", r.url))?;
    if !u.username().is_empty() || u.password().is_some() {
        return Err("a web address can't hold a name and password; use a header".into());
    }
    let p = places.iter().find(|p| p.covers(&u)).ok_or_else(|| format!("not allowed to connect to {}", u.host_str().unwrap_or("that address")))?;
    Ok((u, p))
}

/// On the internet, not on the home network or this computer.
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => public4(v),
        IpAddr::V6(v) => {
            let s = v.segments();
            let inner = |hi: u16, lo: u16| public4(Ipv4Addr::from(((hi as u32) << 16) | lo as u32));
            if let Some(v4) = v.to_ipv4_mapped() {
                return public4(v4);
            }
            match s {
                [0x64, 0xff9b, 0, 0, 0, 0, hi, lo] => inner(hi, lo),
                [0x2002, hi, lo, ..] => inner(hi, lo),
                // 2000::/3 is all that is handed out, less Teredo and the examples.
                _ => (0x2000..0x4000).contains(&s[0]) && !(s[0] == 0x2001 && (s[1] == 0 || s[1] == 0xdb8)) && v != Ipv6Addr::UNSPECIFIED,
            }
        }
    }
}

fn public4(v: Ipv4Addr) -> bool {
    let [a, b, c, _] = v.octets();
    !(a == 0
        || a >= 224
        || v.is_private()
        || v.is_loopback()
        || v.is_link_local()
        || v.is_documentation()
        || (a == 100 && (64..128).contains(&b))
        || (a == 192 && b == 0 && c == 0)
        || (a == 198 && (18..20).contains(&b)))
}

fn resolve(website: bool, netloc: &str) -> std::io::Result<Vec<SocketAddr>> {
    let mut found: Vec<SocketAddr> = netloc.to_socket_addrs()?.collect();
    if website {
        // A website's name must not lead into the home network.
        found.retain(|a| public(a.ip()));
        if found.is_empty() {
            return Err(std::io::Error::other("that website's address is on a private network"));
        }
    }
    Ok(found)
}

/// Makes the request. Redirects aren't followed: the plug-in sees them, and a
/// new address goes through the same check.
pub fn fetch(r: &Request, u: &Url, place: &Place) -> Result<Value, String> {
    let method = r.method.as_deref().unwrap_or("GET").to_uppercase();
    if !["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].contains(&method.as_str()) {
        return Err(format!("{method} isn't a method you can use"));
    }
    if r.body.as_ref().is_some_and(|b| b.len() > MAX_SENT) {
        return Err("more than 1 MB can't be sent".into());
    }
    let website = matches!(place, Place::Website(_));
    let agent = ureq::AgentBuilder::new().redirects(0).timeout(TIMEOUT).try_proxy_from_env(false).resolver(move |n: &str| resolve(website, n)).build();
    let mut req = agent.request_url(&method, u).set("User-Agent", "SpoolBook plug-in");
    for (k, v) in &r.headers {
        let name = k.to_lowercase();
        if ["host", "connection", "content-length", "transfer-encoding", "upgrade", "te", "trailer", "user-agent"].contains(&name.as_str()) || name.starts_with("proxy-") {
            return Err(format!("the header {k} can't be set"));
        }
        if v.chars().any(|c| c.is_control()) || k.is_empty() || !k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            return Err(format!("the header {k:?} isn't valid"));
        }
        req = req.set(k, v);
    }
    let sent = match &r.body {
        Some(b) => req.send_string(b),
        None => req.call(),
    };
    let res = match sent {
        Ok(r) | Err(ureq::Error::Status(_, r)) => r,
        Err(ureq::Error::Transport(t)) => return Err(format!("couldn't reach {}: {}", place.name(), t.message().unwrap_or(&t.kind().to_string()))),
    };
    let status = res.status();
    let headers: BTreeMap<String, String> = res.headers_names().into_iter().filter_map(|n| Some((n.to_lowercase(), res.header(&n)?.to_string()))).collect();
    let mut body = Vec::new();
    res.into_reader().take(MAX_ANSWER + 1).read_to_end(&mut body).map_err(|e| format!("the answer from {} stopped halfway: {e}", place.name()))?;
    if body.len() as u64 > MAX_ANSWER {
        return Err("the answer is more than 4 MB".into());
    }
    Ok(json!({ "status": status, "headers": headers, "body": String::from_utf8_lossy(&body) }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(url: &str) -> Request {
        Request { url: url.into(), method: None, headers: BTreeMap::new(), body: None }
    }

    #[test]
    fn only_goes_where_it_may() {
        let places = [Place::Website("api.example.com".into()), Place::Typed(address("http://10.0.0.5:7912/api").unwrap())];
        let ok = |u: &str| place(&req(u), &places).is_ok();
        assert!(ok("https://api.example.com/v1?x=1") && ok("https://API.example.com:443/"));
        assert!(ok("http://10.0.0.5:7912/other"));
        for bad in [
            "http://api.example.com/",
            "https://api.example.com:8443/",
            "https://api.example.com.evil.net/",
            "https://evil.net/#api.example.com",
            "https://api.example.com@evil.net/",
            "https://me:pw@api.example.com/",
            "http://10.0.0.5/",
            "https://10.0.0.5:7912/",
            "http://10.0.0.6:7912/",
            "file:///etc/passwd",
            "/v1",
        ] {
            assert!(!ok(bad), "{bad}");
        }
    }

    #[test]
    fn a_website_never_leads_home() {
        for ip in ["10.1.2.3", "127.0.0.1", "192.168.1.1", "172.20.0.1", "169.254.169.254", "100.100.1.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:a00:1::", "2001:db8::1", "255.255.255.255"] {
            assert!(!public(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["1.1.1.1", "140.82.112.3", "2606:4700::1111", "::ffff:1.1.1.1"] {
            assert!(public(ip.parse().unwrap()), "{ip}");
        }
        assert!(resolve(true, "localhost:443").is_err());
        assert!(resolve(false, "localhost:443").is_ok());
        assert!(address("spoolman.local:7912").is_err() && address("ftp://x").is_err() && address("http://a:b@x").is_err());
    }
}
