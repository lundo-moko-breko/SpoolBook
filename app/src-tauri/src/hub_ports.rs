//! The ports this computer listens on, for the advanced service settings.
//! Automatic unless someone chooses one.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use spoolbook_hub::ports::{self, Rules, Trouble};
use tauri::State;

use crate::host::Host;
use crate::{save_settings, start_hub, AppState, CmdResult, Settings};

/// Earlier Hub ports kept, newest first.
const KEEP_OLD: usize = 3;

pub(crate) fn rules(s: &Settings) -> Rules {
    Rules { hub_chosen: s.hub_port.is_some(), bridge_chosen: s.bridge_port.is_some(), also: s.hub_old_ports.clone() }
}

#[derive(Debug, Serialize)]
pub(crate) struct PortUse {
    /// Chosen by hand; left out when automatic.
    #[serde(skip_serializing_if = "Option::is_none")]
    chosen: Option<u16>,
    /// What automatic starts with, and tries next.
    automatic: Vec<u16>,
    /// The one in use now, while the Hub runs.
    #[serde(skip_serializing_if = "Option::is_none")]
    using: Option<u16>,
    /// Only the bridge can be off.
    off: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct Ports {
    hub: PortUse,
    bridge: PortUse,
    /// Earlier Hub ports it still tries to answer on.
    old: Vec<u16>,
    /// Those it does answer on now.
    old_answering: Vec<u16>,
}

fn now(state: &AppState) -> Ports {
    let info = state.hub.lock().unwrap().as_ref().map(|h| h.info.clone());
    let s = state.settings.lock().unwrap();
    let first = spoolbook_hub::BRIDGE_PORT;
    Ports {
        hub: PortUse {
            chosen: s.hub_port,
            automatic: std::iter::once(ports::HUB_PORT).chain(ports::HUB_FALLBACKS).collect(),
            using: info.as_ref().map(|i| i.port),
            off: false,
        },
        bridge: PortUse {
            chosen: s.bridge_port.filter(|p| *p != 0),
            automatic: (first..first + ports::BRIDGE_TRIES).collect(),
            using: info.as_ref().and_then(|i| i.bridge_port),
            off: s.bridge_port == Some(0),
        },
        old: s.hub_old_ports.clone(),
        old_answering: info.map(|i| i.also_ports).unwrap_or_default(),
    }
}

impl Ports {
    /// Whether our own Hub is what listens there.
    fn ours(&self, port: u16) -> bool {
        self.hub.using == Some(port) || self.bridge.using == Some(port) || self.old_answering.contains(&port)
    }
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct PortCheck {
    free: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    trouble: Option<Trouble>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    /// A free port close by, when this one can't be used.
    #[serde(skip_serializing_if = "Option::is_none")]
    suggest: Option<u16>,
}

fn check(state: &AppState, port: u16) -> PortCheck {
    let ports = now(state);
    let trouble = if port == 0 {
        Some(Trouble::Other)
    } else if ports.ours(port) {
        None
    } else {
        ports::check(port).err()
    };
    let skip: Vec<u16> = [ports.hub.chosen, ports.hub.using, ports.bridge.chosen, ports.bridge.using].into_iter().flatten().collect();
    PortCheck {
        free: trouble.is_none(),
        trouble,
        message: trouble.map(|t| t.explain(port)),
        suggest: trouble.and_then(|_| ports::suggest(port, &skip)),
    }
}

/// "auto", "off" (the bridge only), or a port.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(untagged)]
pub(crate) enum Choice {
    Port(u16),
    Word(Word),
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Word {
    Auto,
    Off,
}

/// Left out: unchanged.
#[derive(Debug, Default, Deserialize)]
pub(crate) struct Change {
    hub: Option<Choice>,
    bridge: Option<Choice>,
    /// Stop answering on the earlier ports.
    #[serde(default)]
    forget_old: bool,
}

/// The settings after a change, or why it can't be made. Changes nothing.
fn plan(state: &AppState, c: &Change) -> CmdResult<Settings> {
    let using = now(state).hub.using;
    let mut s = state.settings.lock().unwrap().clone();
    let before = s.hub_port;
    match c.hub {
        Some(Choice::Port(0)) | Some(Choice::Word(Word::Off)) => return Err("The Hub needs a port from 1 to 65535.".into()),
        Some(Choice::Port(p)) => s.hub_port = Some(p),
        Some(Choice::Word(Word::Auto)) => s.hub_port = None,
        None => {}
    }
    match c.bridge {
        Some(Choice::Port(p)) if p != 0 => s.bridge_port = Some(p),
        Some(Choice::Port(_)) | Some(Choice::Word(Word::Off)) => s.bridge_port = Some(0),
        Some(Choice::Word(Word::Auto)) => s.bridge_port = None,
        None => {}
    }
    if let (Some(h), Some(b)) = (s.hub_port, s.bridge_port) {
        if h == b {
            return Err(format!("The Hub and the slicer bridge can't both use port {h}."));
        }
    }
    if c.forget_old {
        s.hub_old_ports.clear();
    } else if s.hub_port != before {
        if let Some(old) = using.or(before) {
            s.hub_old_ports.insert(0, old);
        }
    }
    let taken = [s.hub_port, s.bridge_port];
    let mut seen = std::collections::HashSet::new();
    s.hub_old_ports.retain(|p| !taken.contains(&Some(*p)) && seen.insert(*p));
    s.hub_old_ports.truncate(KEEP_OLD);
    Ok(s)
}

#[tauri::command]
pub(crate) fn hub_ports(state: State<'_, Arc<AppState>>) -> Ports {
    now(&state)
}

/// Whether a port could be used, before it is chosen.
#[tauri::command]
pub(crate) async fn hub_ports_check(state: State<'_, Arc<AppState>>, port: u16) -> CmdResult<PortCheck> {
    Ok(check(&state, port))
}

/// Saves the choice and restarts the Hub if it runs. A port that is taken is
/// refused, and the Hub keeps running as it was.
#[tauri::command]
pub(crate) async fn hub_ports_set(host: State<'_, Host>, change: Change) -> CmdResult<Ports> {
    let state = host.state();
    let new = plan(state, &change)?;
    for c in [change.hub, change.bridge].into_iter().flatten() {
        if let Choice::Port(p) = c {
            if p != 0 {
                if let Some(m) = check(state, p).message {
                    return Err(m);
                }
            }
        }
    }
    save_settings(state, &new)?;
    *state.settings.lock().unwrap() = new;
    let running = state.hub.lock().unwrap().take();
    if let Some(h) = running {
        h.stop();
        if let Err(e) = start_hub(&host, true).await {
            *state.hub_error.lock().unwrap() = Some(e.clone());
            return Err(e);
        }
    }
    Ok(now(state))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plans_port_changes() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = crate::build_state(dir.path().join("config"), dir.path().join("data"), None);
        let change = |json: &str| plan(&state, &serde_json::from_str(json).unwrap());
        let keep = |s: Settings| *state.settings.lock().unwrap() = s;

        let s = change(r#"{"hub":9000,"bridge":"off"}"#).unwrap();
        assert_eq!((s.hub_port, s.bridge_port, rules(&s).hub_chosen), (Some(9000), Some(0), true));
        keep(s);
        // The port from before keeps answering, until it is chosen again.
        let s = change(r#"{"hub":9001}"#).unwrap();
        assert_eq!((s.hub_old_ports.clone(), s.bridge_port), (vec![9000], Some(0)));
        keep(s);
        assert_eq!(change(r#"{"hub":9000}"#).unwrap().hub_old_ports, vec![9001]);
        assert_eq!(change(r#"{"hub":"auto","bridge":"auto"}"#).unwrap().hub_port, None);
        assert!(change(r#"{"forget_old":true}"#).unwrap().hub_old_ports.is_empty());

        assert!(change(r#"{"bridge":9001}"#).unwrap_err().contains("both"));
        assert!(change(r#"{"hub":"off"}"#).is_err() && change(r#"{"hub":0}"#).is_err());
        assert!(!check(&state, 0).free);
        let other = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let c = check(&state, other.local_addr().unwrap().port());
        assert_eq!((c.free, c.trouble), (false, Some(Trouble::InUse)));
        assert!(c.suggest.is_none_or(|p| check(&state, p).free));
    }
}
