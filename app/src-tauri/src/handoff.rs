//! Hands a file to a printer that fetches it itself (Anycubic LAN Mode):
//! serves the bytes once over plain HTTP on the local network, at an address
//! nobody can guess, only to the printer's own address, and only for a while.

use std::io::{BufRead, BufReader, Write};
use std::net::{IpAddr, TcpListener, ToSocketAddrs, UdpSocket};
use std::time::{Duration, Instant};

/// How long the printer has to fetch the file.
const WINDOW: Duration = Duration::from_secs(10 * 60);

fn token() -> String {
    let mut b = [0u8; 16];
    ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut b).ok();
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// A name safe in a URL path and on the printer's storage.
pub fn safe_name(name: &str) -> String {
    let n: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' }).collect();
    let n = n.trim_matches('_').to_string();
    if n.is_empty() { "print.gcode".into() } else { n }
}

/// The printer's address, and this computer's address on the way to it.
fn addresses(printer_host: &str) -> Result<(IpAddr, IpAddr), String> {
    let (h, _) = spoolbook_scrying::split_host(printer_host, 80);
    let printer = (h.as_str(), 80).to_socket_addrs().map_err(|_| "That printer address can't be found on the network.".to_string())?.next().ok_or("That printer address can't be found.")?.ip();
    let probe = UdpSocket::bind(if printer.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" }).map_err(|e| e.to_string())?;
    probe.connect((printer, 9)).map_err(|_| "This computer has no route to the printer.".to_string())?;
    let me = probe.local_addr().map_err(|e| e.to_string())?.ip();
    Ok((printer, me))
}

/// Starts serving `bytes` as `name` and returns the address to give the printer.
/// The server stops after one full download, or when the window closes.
pub fn serve_once(bytes: Vec<u8>, name: &str, printer_host: &str) -> Result<String, String> {
    let (printer, me) = addresses(printer_host)?;
    let listener = TcpListener::bind((me, 0)).map_err(|e| format!("Couldn't open a port to hand the file over: {e}"))?;
    listener.set_nonblocking(true).ok();
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let name = safe_name(name);
    let path = format!("/{}/{}", token(), name);
    let host = if me.is_ipv6() { format!("[{me}]") } else { me.to_string() };
    let url = format!("http://{host}:{port}{path}");
    std::thread::spawn(move || {
        let until = Instant::now() + WINDOW;
        while Instant::now() < until {
            let (mut s, peer) = match listener.accept() {
                Ok(x) => x,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(200));
                    continue;
                }
                Err(_) => return,
            };
            s.set_nonblocking(false).ok();
            s.set_read_timeout(Some(Duration::from_secs(10))).ok();
            s.set_write_timeout(Some(Duration::from_secs(60))).ok();
            if peer.ip() != printer {
                let _ = s.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                continue;
            }
            let mut r = BufReader::new(match s.try_clone() {
                Ok(c) => c,
                Err(_) => continue,
            });
            let mut line = String::new();
            if r.read_line(&mut line).is_err() {
                continue;
            }
            // Skip the headers.
            loop {
                let mut h = String::new();
                if r.read_line(&mut h).map(|n| n == 0).unwrap_or(true) || h == "\r\n" || h == "\n" {
                    break;
                }
            }
            let mut parts = line.split_whitespace();
            let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
            if !(method == "GET" || method == "HEAD") || target != path {
                let _ = s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                continue;
            }
            let head = format!("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len());
            if s.write_all(head.as_bytes()).is_err() {
                continue;
            }
            if method == "HEAD" {
                continue;
            }
            if s.write_all(&bytes).and_then(|_| s.flush()).is_ok() {
                return;
            }
        }
    });
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_safe() {
        assert_eq!(safe_name("Benchy plate(1).gcode.3mf"), "Benchy_plate_1_.gcode.3mf");
        assert_eq!(safe_name("../x"), ".._x");
        assert_eq!(safe_name("??"), "print.gcode");
    }

    #[test]
    fn serves_only_the_right_path_to_the_printer() {
        use std::io::Read;
        let url = serve_once(b"hello".to_vec(), "a.gcode", "127.0.0.1").unwrap();
        let rest = url.trim_start_matches("http://");
        let (hp, path) = rest.split_at(rest.find('/').unwrap());
        let get = |p: &str| {
            let mut s = std::net::TcpStream::connect(hp).unwrap();
            write!(s, "GET {p} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
            let mut out = String::new();
            s.read_to_string(&mut out).unwrap();
            out
        };
        assert!(get("/nope").starts_with("HTTP/1.1 404"));
        let ok = get(path);
        assert!(ok.starts_with("HTTP/1.1 200") && ok.ends_with("hello"));
    }
}
