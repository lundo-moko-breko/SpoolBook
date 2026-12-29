//! Just enough WebSocket to listen to a printer (Creality 9999, Elegoo 3030).

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::time::{Duration, Instant};

use base64::Engine;
use ring::rand::{SecureRandom, SystemRandom};

const MAX_FRAME: u64 = 512 * 1024;

fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    let _ = SystemRandom::new().fill(&mut b);
    b
}

/// One text message as a client sends it (always masked).
pub fn frame(text: &str, mask: [u8; 4]) -> Vec<u8> {
    let n = text.len();
    let mut f = vec![0x81];
    if n < 126 {
        f.push(0x80 | n as u8);
    } else {
        f.push(0x80 | 126);
        f.extend((n.min(u16::MAX as usize) as u16).to_be_bytes());
    }
    f.extend(mask);
    f.extend(text.bytes().enumerate().map(|(i, b)| b ^ mask[i % 4]));
    f
}

/// Reads one frame: (kind, last part, content).
pub fn read_frame(r: &mut impl Read) -> std::io::Result<(u8, bool, Vec<u8>)> {
    let mut h = [0u8; 2];
    r.read_exact(&mut h)?;
    let mut n = u64::from(h[1] & 0x7f);
    if n == 126 {
        let mut b = [0u8; 2];
        r.read_exact(&mut b)?;
        n = u16::from_be_bytes(b).into();
    } else if n == 127 {
        let mut b = [0u8; 8];
        r.read_exact(&mut b)?;
        n = u64::from_be_bytes(b);
    }
    if n > MAX_FRAME {
        return Err(std::io::Error::other("message too long"));
    }
    let mut mask = [0u8; 4];
    if h[1] & 0x80 != 0 {
        r.read_exact(&mut mask)?;
    }
    let mut body = vec![0u8; n as usize];
    r.read_exact(&mut body)?;
    for (i, b) in body.iter_mut().enumerate() {
        *b ^= mask[i % 4];
    }
    Ok((h[0] & 0x0f, h[0] & 0x80 != 0, body))
}

/// Connects, sends `ask`, and collects text messages for `wait` (or 40 of them).
pub fn listen(ip: IpAddr, port: u16, path: &str, ask: &[String], wait: Duration) -> Result<Vec<String>, String> {
    let e = |e: std::io::Error| e.to_string();
    let addr = SocketAddr::new(ip, port);
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).map_err(e)?;
    s.set_write_timeout(Some(Duration::from_secs(2))).map_err(e)?;
    s.set_read_timeout(Some(Duration::from_secs(3))).map_err(e)?;
    let key = base64::engine::general_purpose::STANDARD.encode(random::<16>());
    write!(s, "GET {path} HTTP/1.1\r\nHost: {addr}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").map_err(e)?;
    let mut r = BufReader::new(s.try_clone().map_err(e)?);
    let mut first = String::new();
    let mut head = 0;
    loop {
        let mut line = String::new();
        let n = r.by_ref().take(4096).read_line(&mut line).map_err(e)?;
        head += n;
        if first.is_empty() {
            first = line.trim().to_string();
        }
        if n == 0 || line.trim().is_empty() {
            break;
        }
        if head > 16 * 1024 {
            return Err("The answer wasn't a WebSocket.".into());
        }
    }
    if first.split(' ').nth(1) != Some("101") {
        return Err(format!("It didn't open a WebSocket ({first})."));
    }
    for a in ask {
        s.write_all(&frame(a, random::<4>())).map_err(e)?;
    }
    let until = Instant::now() + wait;
    let mut out = Vec::new();
    let mut part = Vec::new();
    while Instant::now() < until && out.len() < 40 {
        match read_frame(&mut r) {
            Ok((0 | 1, last, body)) => {
                part.extend(body);
                if part.len() as u64 > MAX_FRAME {
                    break;
                }
                if last {
                    out.push(String::from_utf8_lossy(&std::mem::take(&mut part)).into_owned());
                }
            }
            Ok((8, ..)) | Err(_) => break,
            Ok(_) => {}
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_reads_back() {
        for text in ["hi".to_string(), "x".repeat(300)] {
            let f = frame(&text, [1, 2, 3, 4]);
            let (kind, last, body) = read_frame(&mut f.as_slice()).unwrap();
            assert_eq!((kind, last), (1, true));
            assert_eq!(body, text.as_bytes());
        }
    }

    #[test]
    fn a_huge_frame_is_refused() {
        let mut f = vec![0x81, 127];
        f.extend(u64::MAX.to_be_bytes());
        assert!(read_frame(&mut f.as_slice()).is_err());
    }
}
