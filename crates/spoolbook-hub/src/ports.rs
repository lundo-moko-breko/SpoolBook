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
        return Err(format!("{} Choose another port, or go back to the automatic one, in the advanced service settings.", first.say(port)));
    }
    HUB_FALLBACKS.into_iter().filter(|p| *p != port).find_map(|p| listen(p).ok()).ok_or_else(|| {
        let tried = HUB_FALLBACKS.map(|p| p.to_string()).join(", ");
        format!("{} So are the ports SpoolBook tries next ({tried}). Choose a free one in the advanced service settings.", first.say(port))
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
}
