//! Passive Bluetooth Low Energy (BLE) advertisement scanner built on `btleplug`.
//!
//! Strictly passive: starts a scan, listens for advertisement events carrying
//! service data or manufacturer data, decodes them with [`crate::ble::decode`],
//! and never connects, pairs, or writes to any device.
//!
//! Note on peripheral IDs: `btleplug` exposes each peripheral's platform ID as
//! a string. On macOS (CoreBluetooth), this is an opaque per-computer UUID, NOT
//! the sensor's hardware MAC address — the same physical sensor will report a
//! different `id` on different Macs.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime};

use btleplug::api::{
    bleuuid::BleUuid, Central, CentralEvent, CentralState, Manager as _, Peripheral as _,
    ScanFilter,
};
use btleplug::platform::{Adapter, Manager, PeripheralId};
use futures_util::future::{select, Either};
use futures_util::StreamExt;
use tokio::sync::oneshot;

use crate::ble::{self, BleDecode, BleReading};

/// Raw advertisement payloads and decode result captured alongside a [`Heard`] event.
#[derive(Debug, Clone, PartialEq)]
pub struct RawAdvert {
    pub decode: BleDecode,
    pub service_data: Vec<(u16, Vec<u8>)>,
    pub manufacturer_data: Vec<(u16, Vec<u8>)>,
}

/// One BLE advertisement carrying service data and/or manufacturer data.
#[derive(Debug, Clone)]
pub struct Heard {
    /// `btleplug`'s peripheral ID as a string.
    ///
    /// Note: on macOS (CoreBluetooth), this is a per-computer UUID, not the
    /// sensor's MAC address.
    pub id: String,
    pub name: Option<String>,
    pub rssi: Option<i16>,
    pub reading: Option<BleReading>,
    pub raw: RawAdvert,
    pub at: SystemTime,
}

/// Handle to a running background BLE scan started by [`start_background`].
pub struct ScanHandle {
    stop_tx: Option<oneshot::Sender<()>>,
    join: Option<JoinHandle<()>>,
    running: Arc<AtomicBool>,
    last_error: Arc<Mutex<Option<String>>>,
}

impl ScanHandle {
    /// Stops the background scan and waits briefly for the scanner thread to exit.
    pub fn stop(mut self) {
        self.stop_inner();
    }

    /// Returns `true` while the background scanner loop is still active.
    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::Relaxed)
    }

    /// Returns the plain-language error if the background scanner stopped due to
    /// an adapter failure (for example, Bluetooth was turned off mid-scan).
    pub fn last_error(&self) -> Option<String> {
        self.last_error.lock().ok().and_then(|g| g.clone())
    }

    fn stop_inner(&mut self) {
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(());
        }
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

impl Drop for ScanHandle {
    fn drop(&mut self) {
        self.stop_inner();
    }
}

/// Runs a passive BLE scan for `seconds` seconds, calling `on_heard` for every
/// advertisement carrying service data or manufacturer data.
///
/// Never connects, pairs, or writes to any device.
pub fn scan_for(seconds: u64, mut on_heard: impl FnMut(Heard)) -> Result<(), String> {
    let rt = build_runtime()?;
    rt.block_on(async move {
        let adapter = open_ready_adapter().await?;
        let mut events = adapter.events().await.map_err(explain_bt_error)?;
        adapter
            .start_scan(ScanFilter::default())
            .await
            .map_err(explain_bt_error)?;

        let deadline = tokio::time::Instant::now() + Duration::from_secs(seconds);

        let mut scan_err: Option<String> = None;
        loop {
            let maybe_ev = match tokio::time::timeout_at(deadline, events.next()).await {
                Ok(ev) => ev,
                Err(_) => break,
            };
            let Some(ev) = maybe_ev else {
                break;
            };
            match handle_event(&adapter, ev).await {
                Ok(Some(heard)) => on_heard(heard),
                Ok(None) => {}
                Err(e) => {
                    scan_err = Some(e);
                    break;
                }
            }
        }

        let _ = adapter.stop_scan().await;
        match scan_err {
            Some(e) => Err(e),
            None => Ok(()),
        }
    })
}

/// Starts a passive BLE scan on a background thread and returns a [`ScanHandle`].
///
/// Blocks briefly until the Bluetooth adapter is verified and scanning has
/// started, returning a plain-language error immediately if Bluetooth is
/// unavailable, turned off, or permission was refused.
pub fn start_background(
    mut on_heard: impl FnMut(Heard) + Send + 'static,
) -> Result<ScanHandle, String> {
    let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);
    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    let running = Arc::new(AtomicBool::new(true));
    let last_error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

    let running_bg = Arc::clone(&running);
    let last_error_bg = Arc::clone(&last_error);

    let join = thread::Builder::new()
        .name("spoolbook-ble-scan".into())
        .spawn(move || {
            let rt = match build_runtime() {
                Ok(rt) => rt,
                Err(e) => {
                    running_bg.store(false, Ordering::Relaxed);
                    let _ = ready_tx.send(Err(e));
                    return;
                }
            };

            rt.block_on(async move {
                let adapter = match open_ready_adapter().await {
                    Ok(a) => a,
                    Err(e) => {
                        running_bg.store(false, Ordering::Relaxed);
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                };
                let mut events = match adapter.events().await.map_err(explain_bt_error) {
                    Ok(ev) => ev,
                    Err(e) => {
                        running_bg.store(false, Ordering::Relaxed);
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                };
                if let Err(e) = adapter
                    .start_scan(ScanFilter::default())
                    .await
                    .map_err(explain_bt_error)
                {
                    running_bg.store(false, Ordering::Relaxed);
                    let _ = ready_tx.send(Err(e));
                    return;
                }

                let _ = ready_tx.send(Ok(()));

                let mut stop_rx = Box::pin(stop_rx);
                loop {
                    let maybe_ev = match select(&mut stop_rx, events.next()).await {
                        Either::Left(_) => break,
                        Either::Right((ev, _)) => ev,
                    };
                    let Some(ev) = maybe_ev else {
                        if let Ok(mut g) = last_error_bg.lock() {
                            *g = Some("Bluetooth scanner stopped unexpectedly.".into());
                        }
                        break;
                    };
                    match handle_event(&adapter, ev).await {
                        Ok(Some(heard)) => on_heard(heard),
                        Ok(None) => {}
                        Err(e) => {
                            if let Ok(mut g) = last_error_bg.lock() {
                                *g = Some(e);
                            }
                            break;
                        }
                    }
                }

                let _ = adapter.stop_scan().await;
                running_bg.store(false, Ordering::Relaxed);
            });
        })
        .map_err(|e| format!("Could not start the Bluetooth listener thread: {e}"))?;

    match ready_rx.recv() {
        Ok(Ok(())) => Ok(ScanHandle {
            stop_tx: Some(stop_tx),
            join: Some(join),
            running,
            last_error,
        }),
        Ok(Err(e)) => {
            let _ = join.join();
            Err(e)
        }
        Err(_) => {
            let _ = join.join();
            Err("Bluetooth listener exited before scanning could start.".into())
        }
    }
}

fn build_runtime() -> Result<tokio::runtime::Runtime, String> {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .map_err(|e| format!("Could not start Bluetooth runtime: {e}"))
}

async fn open_ready_adapter() -> Result<Adapter, String> {
    let manager = Manager::new().await.map_err(explain_bt_error)?;
    let adapters = manager.adapters().await.map_err(explain_bt_error)?;
    let adapter = adapters
        .into_iter()
        .next()
        .ok_or_else(no_adapter_message)?;

    let state = adapter.adapter_state().await.map_err(explain_bt_error)?;
    check_adapter_state(state)?;
    Ok(adapter)
}

async fn handle_event(adapter: &Adapter, event: CentralEvent) -> Result<Option<Heard>, String> {
    match event {
        CentralEvent::StateUpdate(CentralState::PoweredOff) => Err(powered_off_message()),
        CentralEvent::ManufacturerDataAdvertisement {
            id,
            manufacturer_data,
        } => {
            let mfg: BTreeMap<u16, Vec<u8>> = manufacturer_data.into_iter().collect();
            Ok(collect_heard(adapter, &id, Some(mfg), None).await)
        }
        CentralEvent::ServiceDataAdvertisement { id, service_data } => {
            let svc: BTreeMap<u16, Vec<u8>> = service_data
                .into_iter()
                .filter_map(|(uuid, data)| uuid.to_ble_u16().map(|u16_id| (u16_id, data)))
                .collect();
            Ok(collect_heard(adapter, &id, None, Some(svc)).await)
        }
        CentralEvent::DeviceDiscovered(id) | CentralEvent::DeviceUpdated(id) => {
            Ok(collect_heard(adapter, &id, None, None).await)
        }
        _ => Ok(None),
    }
}

async fn collect_heard(
    adapter: &Adapter,
    id: &PeripheralId,
    event_mfg: Option<BTreeMap<u16, Vec<u8>>>,
    event_svc: Option<BTreeMap<u16, Vec<u8>>>,
) -> Option<Heard> {
    let props = match adapter.peripheral(id).await {
        Ok(p) => p.properties().await.ok().flatten(),
        Err(_) => None,
    };

    let mut svc_map: BTreeMap<u16, Vec<u8>> = BTreeMap::new();
    let mut mfg_map: BTreeMap<u16, Vec<u8>> = BTreeMap::new();
    let mut name: Option<String> = None;
    let mut rssi: Option<i16> = None;

    if let Some(p) = props {
        name = p
            .local_name
            .or(p.advertisement_name)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        rssi = p.rssi;
        for (uuid, data) in p.service_data {
            if let Some(u16_id) = uuid.to_ble_u16() {
                svc_map.insert(u16_id, data);
            }
        }
        for (cid, data) in p.manufacturer_data {
            mfg_map.insert(cid, data);
        }
    }

    // Event payloads are the freshest bytes from this specific packet; overlay them.
    if let Some(ev_svc) = event_svc {
        for (k, v) in ev_svc {
            svc_map.insert(k, v);
        }
    }
    if let Some(ev_mfg) = event_mfg {
        for (k, v) in ev_mfg {
            mfg_map.insert(k, v);
        }
    }

    build_heard(
        id.to_string(),
        name,
        rssi,
        svc_map.into_iter().collect(),
        mfg_map.into_iter().collect(),
        SystemTime::now(),
    )
}

/// Pure helper that decodes an advertisement into a [`Heard`] record.
/// Returns `None` if neither service data nor manufacturer data is present.
pub(crate) fn build_heard(
    id: String,
    name: Option<String>,
    rssi: Option<i16>,
    service_data: Vec<(u16, Vec<u8>)>,
    manufacturer_data: Vec<(u16, Vec<u8>)>,
    at: SystemTime,
) -> Option<Heard> {
    if service_data.is_empty() && manufacturer_data.is_empty() {
        return None;
    }

    let svc_refs: Vec<(u16, &[u8])> = service_data
        .iter()
        .map(|(k, v)| (*k, v.as_slice()))
        .collect();
    let mfg_refs: Vec<(u16, &[u8])> = manufacturer_data
        .iter()
        .map(|(k, v)| (*k, v.as_slice()))
        .collect();

    let decoded = ble::decode(name.as_deref(), &svc_refs, &mfg_refs);
    let reading = match &decoded {
        BleDecode::Reading(r) => Some(r.clone()),
        _ => None,
    };

    Some(Heard {
        id,
        name,
        rssi,
        reading,
        raw: RawAdvert {
            decode: decoded,
            service_data,
            manufacturer_data,
        },
        at,
    })
}

fn no_adapter_message() -> String {
    "No Bluetooth adapter was found on this computer.".into()
}

fn powered_off_message() -> String {
    "Bluetooth is turned off. Turn Bluetooth on to listen for sensors.".into()
}

fn permission_refused_message() -> String {
    #[cfg(target_os = "macos")]
    {
        "Bluetooth permission was refused. Allow SpoolBook in System Settings, Privacy & Security, Bluetooth.".into()
    }
    #[cfg(not(target_os = "macos"))]
    {
        "Bluetooth permission was refused. Check your system Bluetooth permissions.".into()
    }
}

fn check_adapter_state(state: CentralState) -> Result<(), String> {
    match state {
        CentralState::PoweredOn => Ok(()),
        CentralState::PoweredOff => Err(powered_off_message()),
        CentralState::Unknown => {
            #[cfg(target_os = "macos")]
            {
                Err("Bluetooth isn't available yet (it may be turned off or permission may be refused). Allow SpoolBook in System Settings, Privacy & Security, Bluetooth.".into())
            }
            #[cfg(not(target_os = "macos"))]
            {
                Err("Bluetooth adapter isn't ready. Make sure Bluetooth is turned on.".into())
            }
        }
    }
}

fn explain_bt_error(err: btleplug::Error) -> String {
    match err {
        btleplug::Error::PermissionDenied => permission_refused_message(),
        btleplug::Error::NoAdapterAvailable => no_adapter_message(),
        other => {
            let text = other.to_string();
            let lower = text.to_ascii_lowercase();
            if lower.contains("permission")
                || lower.contains("unauthorized")
                || lower.contains("denied")
                || lower.contains("access")
            {
                permission_refused_message()
            } else if lower.contains("powered off")
                || lower.contains("turned off")
                || lower.contains("not powered")
                || lower.contains("radio is off")
            {
                powered_off_message()
            } else if lower.contains("no adapter")
                || lower.contains("no bluetooth")
                || lower.contains("not found")
                || lower.contains("unsupported")
            {
                no_adapter_message()
            } else {
                format!("Bluetooth error: {text}")
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_heard_decodes_govee_h5074() {
        let payload = vec![0x00, 0x2F, 0x09, 0x41, 0x17, 0x64, 0x02];
        let heard = build_heard(
            "11111111-2222-3333-4444-555555555555".into(),
            Some("Govee_H5074_C0A6".into()),
            Some(-61),
            vec![],
            vec![(0xEC88, payload.clone())],
            SystemTime::UNIX_EPOCH,
        )
        .expect("should emit Heard");

        assert_eq!(heard.id, "11111111-2222-3333-4444-555555555555");
        assert_eq!(heard.name.as_deref(), Some("Govee_H5074_C0A6"));
        assert_eq!(heard.rssi, Some(-61));
        let reading = heard.reading.expect("H5074 reading");
        assert_eq!(reading.model, "Govee H5074");
        assert!((reading.temp_c.unwrap() - 23.51).abs() < 0.02);
        assert!((reading.rh.unwrap() - 59.53).abs() < 0.02);
        assert_eq!(reading.battery_pct, Some(100));
        assert_eq!(heard.raw.manufacturer_data, vec![(0xEC88, payload)]);
    }

    #[test]
    fn build_heard_skips_empty_adverts_and_keeps_unknown_raw() {
        assert!(build_heard(
            "empty".into(),
            Some("Nothing".into()),
            Some(-70),
            vec![],
            vec![],
            SystemTime::UNIX_EPOCH,
        )
        .is_none());

        let unknown = build_heard(
            "other".into(),
            None,
            Some(-82),
            vec![],
            vec![(0x004C, vec![0x02, 0x15])],
            SystemTime::UNIX_EPOCH,
        )
        .expect("unknown advert with manufacturer data should still be emitted");
        assert!(unknown.reading.is_none());
        assert_eq!(unknown.raw.decode, BleDecode::Unknown);
        assert_eq!(unknown.raw.manufacturer_data, vec![(0x004C, vec![0x02, 0x15])]);
    }

    #[test]
    fn plain_language_errors() {
        assert!(explain_bt_error(btleplug::Error::NoAdapterAvailable)
            .contains("No Bluetooth adapter"));
        assert!(explain_bt_error(btleplug::Error::PermissionDenied)
            .contains("Bluetooth permission was refused"));
        assert!(check_adapter_state(CentralState::PoweredOff)
            .unwrap_err()
            .contains("Bluetooth is turned off"));
        assert!(check_adapter_state(CentralState::PoweredOn).is_ok());
    }
}
