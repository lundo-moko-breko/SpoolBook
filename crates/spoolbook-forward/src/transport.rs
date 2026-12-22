//! Network transports for syslog/SIEM forwarding (UDP, TCP, and TLS seam).

use std::io::{self, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs, UdpSocket};
use std::time::Duration;

use crate::{Destination, TransportKind};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const IO_TIMEOUT: Duration = Duration::from_secs(10);

/// Outbound transport for a single destination.
pub trait Transport: Send {
    fn send(&mut self, frame: &[u8]) -> io::Result<()>;
}

struct UdpTransport {
    socket: UdpSocket,
}

impl Transport for UdpTransport {
    fn send(&mut self, frame: &[u8]) -> io::Result<()> {
        let n = self.socket.send(frame)?;
        if n != frame.len() {
            return Err(io::Error::new(
                io::ErrorKind::WriteZero,
                format!("short UDP datagram send ({n}/{} bytes)", frame.len()),
            ));
        }
        Ok(())
    }
}

struct TcpTransport {
    stream: TcpStream,
}

impl Transport for TcpTransport {
    fn send(&mut self, frame: &[u8]) -> io::Result<()> {
        self.stream.write_all(frame)?;
        self.stream.flush()
    }
}

fn resolve_first(host: &str, port: u16) -> io::Result<SocketAddr> {
    let host = host.trim();
    if host.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "destination host is empty",
        ));
    }
    if port == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "destination port must be non-zero",
        ));
    }
    (host, port)
        .to_socket_addrs()?
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::AddrNotAvailable, format!("could not resolve {host}:{port}")))
}

/// Connects to a forwarding [`Destination`]. TLS is RFC 5425 (see [`crate::tls`]);
/// TCP and TLS both use RFC 6587 §3.4.1 octet-counted framing.
pub fn connect(d: &Destination) -> io::Result<Box<dyn Transport>> {
    match d.transport {
        TransportKind::Udp => {
            let addr = resolve_first(&d.host, d.port)?;
            let bind_addr = if addr.is_ipv6() { "[::]:0" } else { "0.0.0.0:0" };
            let socket = UdpSocket::bind(bind_addr)?;
            socket.set_write_timeout(Some(IO_TIMEOUT))?;
            socket.connect(addr)?;
            Ok(Box::new(UdpTransport { socket }))
        }
        TransportKind::Tcp => {
            let addr = resolve_first(&d.host, d.port)?;
            let stream = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT)?;
            stream.set_write_timeout(Some(IO_TIMEOUT))?;
            stream.set_nodelay(true)?;
            Ok(Box::new(TcpTransport { stream }))
        }
        TransportKind::Tls => {
            let addr = resolve_first(&d.host, d.port)?;
            let stream = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT)?;
            stream.set_write_timeout(Some(IO_TIMEOUT))?;
            // Bounds the handshake; after it the session only writes.
            stream.set_read_timeout(Some(IO_TIMEOUT))?;
            stream.set_nodelay(true)?;
            crate::tls::connect_tls(stream, &d.host, d.tls.as_ref())
        }
    }
}
