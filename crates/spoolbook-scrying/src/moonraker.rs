//! Moonraker, the API Klipper printers share (Mainsail and Fluidd use it).
//! Covers Rinkhals on Anycubic Kobra printers (with its ACE `mmu` object) and
//! other Klipper printers. Only reads: `objects/query`, `info`, file metadata
//! and thumbnails, the webcam snapshot and the job history.

use std::io::Read;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::{json, Map, Value};

use crate::{camera, color_hex, split_host, Fan, Job, Live, Slot, Temp};

pub const DEFAULT_PORT: u16 = 7125;
pub const DEFAULT_SNAPSHOT_EVERY: Duration = Duration::from_secs(1);
const MAX_FRAME_BYTES: usize = 8 * 1024 * 1024;
const STREAM_OPEN_TIMEOUT: Duration = Duration::from_secs(5);

pub struct Client {
    base: String,
    agent: ureq::Agent,
}

/// What a query needs to know about the printer, found once per connection.
#[derive(Debug, Clone, Default)]
pub struct Objects {
    pub names: Vec<String>,
    /// Moonraker lists a webcam. None until it has answered: a busy printer
    /// (starting a print) can time out, and that mustn't read as "no camera".
    pub camera: Option<bool>,
}

impl Objects {
    /// The objects worth asking for: job, progress, heaters, the ACE/MMU.
    pub fn wanted(&self) -> Vec<String> {
        let mut out: Vec<String> = ["print_stats", "display_status", "virtual_sdcard", "heater_bed", "mmu", "webhooks", "fan", "toolhead", "idle_timeout"]
            .iter()
            .filter(|n| self.names.iter().any(|x| x == *n))
            .map(|s| s.to_string())
            .collect();
        for n in &self.names {
            let extruder = n == "extruder" || (n.starts_with("extruder") && n[8..].chars().all(|c| c.is_ascii_digit()));
            let chamber = (n.starts_with("heater_generic ") || n.starts_with("temperature_sensor ")) && n.to_ascii_lowercase().contains("chamber");
            let fan = n.starts_with("fan_generic ");
            if extruder || chamber || fan {
                out.push(n.clone());
            }
        }
        out
    }
}

fn result(v: Value) -> Value {
    match v {
        Value::Object(mut m) => m.remove("result").unwrap_or(Value::Object(m)),
        other => other,
    }
}

fn friendly_for(target: &str, e: ureq::Error, elapsed: Duration) -> String {
    if let Some(msg) = crate::net::ureq_connect_problem(target, &e, elapsed) {
        return msg;
    }
    match e {
        ureq::Error::Status(code, _) => format!("The printer answered with an error ({code})."),
        ureq::Error::Transport(t) => match t.kind() {
            ureq::ErrorKind::Dns => "That address can't be found on the network.".into(),
            ureq::ErrorKind::ConnectionFailed => "The printer isn't answering. Is it on, and is this the right address?".into(),
            ureq::ErrorKind::Io => "The printer didn't answer in time.".into(),
            _ => format!("Couldn't reach the printer ({t})."),
        },
    }
}

impl Client {
    pub fn new(host: &str) -> Client {
        let (h, port) = split_host(host, DEFAULT_PORT);
        let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_millis(1500)).timeout(Duration::from_secs(4)).build();
        Client { base: format!("http://{h}:{port}"), agent }
    }

    fn get(&self, path: &str) -> Result<Value, String> {
        let started = Instant::now();
        let v: Value = self
            .agent
            .get(&format!("{}{path}", self.base))
            .call()
            .map_err(|e| friendly_for(&self.base, e, started.elapsed()))?
            .into_json()
            .map_err(|e| format!("The printer's answer wasn't readable: {e}"))?;
        Ok(result(v))
    }

    fn bytes(&self, path: &str) -> Result<(String, Vec<u8>), String> {
        let started = Instant::now();
        let r = self.agent.get(&format!("{}{path}", self.base)).call().map_err(|e| friendly_for(&self.base, e, started.elapsed()))?;
        let mime = r.content_type().to_string();
        let mut buf = Vec::new();
        use std::io::Read;
        r.into_reader().take(8 * 1024 * 1024).read_to_end(&mut buf).map_err(|e| e.to_string())?;
        Ok((mime, buf))
    }

    /// Klipper's own state (`ready`, `startup`, `shutdown`, `error`) and more.
    pub fn info(&self) -> Result<Value, String> {
        self.get("/printer/info")
    }

    pub fn objects(&self) -> Result<Objects, String> {
        let v = self.get("/printer/objects/list")?;
        let names = v.get("objects").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
        Ok(Objects { names, camera: self.has_camera() })
    }

    /// Whether Moonraker lists a webcam; None when it didn't answer.
    pub fn has_camera(&self) -> Option<bool> {
        let v = self.get("/server/webcams/list").ok()?;
        Some(v.get("webcams").and_then(Value::as_array).is_some_and(|a| !a.is_empty()))
    }

    pub fn query(&self, objects: &Objects) -> Result<Value, String> {
        let mut want = Map::new();
        for n in objects.wanted() {
            want.insert(n, Value::Null);
        }
        let started = Instant::now();
        let v: Value = self
            .agent
            .post(&format!("{}/printer/objects/query", self.base))
            .send_json(json!({ "objects": want }))
            .map_err(|e| friendly_for(&self.base, e, started.elapsed()))?
            .into_json()
            .map_err(|e| e.to_string())?;
        Ok(result(v).get("status").cloned().unwrap_or(Value::Null))
    }

    /// Runs G-code on the printer (fan speeds).
    pub fn gcode(&self, script: &str) -> Result<(), String> {
        let started = Instant::now();
        self.agent
            .post(&format!("{}/printer/gcode/script?script={}", self.base, enc(script)))
            .call()
            .map_err(|e| friendly_for(&self.base, e, started.elapsed()))?;
        Ok(())
    }

    /// Sets a fan: `part` (M106) or a `fan_generic` by its name, 0 to 100 %.
    pub fn set_fan(&self, fan: &str, pct: u32) -> Result<(), String> {
        let pct = pct.min(100);
        if fan == "part" {
            return self.gcode(&format!("M106 S{}", (pct as f64 * 2.55).round() as u32));
        }
        if fan.is_empty() || !fan.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return Err("That isn't a fan on this printer.".into());
        }
        self.gcode(&format!("SET_FAN_SPEED FAN={fan} SPEED={:.2}", pct as f64 / 100.0))
    }

    /// The slicer's notes on a file: estimated time, filament, thumbnails.
    pub fn metadata(&self, file: &str) -> Result<Value, String> {
        self.get(&format!("/server/files/metadata?filename={}", enc(file)))
    }

    /// The biggest picture the slicer put in the file, as a data URL.
    pub fn thumbnail(&self, file: &str) -> Result<Option<String>, String> {
        let meta = self.metadata(file)?;
        let Some(rel) = best_thumbnail(&meta) else { return Ok(None) };
        let dir = file.rsplit_once('/').map(|(d, _)| format!("{d}/")).unwrap_or_default();
        let path = format!("/server/files/gcodes/{}", enc_path(&format!("{dir}{rel}")));
        let (mime, b) = self.bytes(&path)?;
        Ok(Some(data_url(if mime.starts_with("image/") { &mime } else { "image/png" }, &b)))
    }

    /// The first webcam's snapshot URL (Moonraker's list, else the usual one).
    pub fn snapshot_path(&self) -> String {
        let listed = self.get("/server/webcams/list").ok().and_then(|v| {
            v.get("webcams")?.as_array()?.iter().find(|w| w.get("enabled").and_then(Value::as_bool) != Some(false))?.get("snapshot_url")?.as_str().map(String::from)
        });
        match listed {
            Some(u) if u.starts_with('/') => u,
            Some(u) if u.starts_with("http") => u, // absolute: used as is below
            Some(u) if !u.is_empty() => format!("/{u}"),
            _ => "/webcam/?action=snapshot".into(),
        }
    }

    /// The first webcam's live stream path (an MJPEG stream), Moonraker's list else the usual one.
    pub fn stream_path(&self) -> String {
        let listed = self.get("/server/webcams/list").ok().and_then(|v| {
            v.get("webcams")?.as_array()?.iter().find(|w| w.get("enabled").and_then(Value::as_bool) != Some(false))?.get("stream_url")?.as_str().map(String::from)
        });
        match listed {
            Some(u) if u.starts_with('/') || u.starts_with("http") => u,
            Some(u) if !u.is_empty() => format!("/{u}"),
            _ => "/webcam/?action=stream".into(),
        }
    }

    /// Base URL for the printer's web server (port 80) where webcams are normally served.
    fn camera_base(&self) -> String {
        let rest = self.base.trim_start_matches("http://");
        let host = rest.rsplit_once(':').map(|(h, _)| h).unwrap_or(rest);
        format!("http://{host}")
    }

    /// Camera source backed by the shared relay: tries [`StreamSource`] first and
    /// falls back to [`SnapshotSource`] if the stream doesn't open within 5 s.
    pub fn camera_source(&self) -> Arc<dyn camera::Source> {
        let base = self.camera_base();
        let stream = StreamSource { base: base.clone(), path: self.stream_path() };
        let snapshot = SnapshotSource { base, path: self.snapshot_path(), every: DEFAULT_SNAPSHOT_EVERY };
        Arc::new(FallbackCameraSource { stream, snapshot })
    }

    /// Opens the camera's live stream (multipart MJPEG) through the shared relay.
    pub fn open_stream(&self) -> Result<(String, Box<dyn std::io::Read + Send>), String> {
        camera::open_stream(self.camera_source())
    }

    /// A camera picture right now, as a data URL, through the shared relay.
    pub fn snapshot(&self) -> Result<String, String> {
        camera::snapshot_data_url(self.camera_source())
    }

    /// The printer's recent prints, newest first.
    pub fn history(&self, limit: u32) -> Result<Vec<Job>, String> {
        let v = self.get(&format!("/server/history/list?limit={limit}&order=desc"))?;
        Ok(v.get("jobs").and_then(Value::as_array).map(|a| a.iter().filter_map(job_of).collect()).unwrap_or_default())
    }

    /// Everything for one look at the printer. `objects` is filled in on the first call.
    pub fn live(&self, objects: &mut Option<Objects>, meta: &mut Option<(String, Value)>) -> Live {
        let info = match self.info() {
            Ok(i) => i,
            Err(e) => return Live::offline(e),
        };
        let klippy = info.get("state").and_then(Value::as_str).unwrap_or("");
        if klippy != "ready" {
            let mut l = parse(&Value::Null, Some(&info), None);
            l.online = true;
            return l;
        }
        if objects.is_none() {
            match self.objects() {
                Ok(o) => *objects = Some(o),
                Err(e) => return Live::offline(e),
            }
        }
        let status = match self.query(objects.as_ref().unwrap()) {
            Ok(s) => s,
            Err(e) => {
                *objects = None;
                return Live::offline(e);
            }
        };
        let file = status.pointer("/print_stats/filename").and_then(Value::as_str).unwrap_or("").to_string();
        if !file.is_empty() && meta.as_ref().map(|(f, _)| f != &file).unwrap_or(true) {
            *meta = self.metadata(&file).ok().map(|m| (file.clone(), m));
        }
        let m = meta.as_ref().filter(|(f, _)| f == &file).map(|(_, m)| m);
        let mut l = parse(&status, Some(&info), m);
        if let Some(o) = objects.as_mut().filter(|o| o.camera.is_none()) {
            o.camera = self.has_camera();
        }
        l.camera = objects.as_ref().and_then(|o| o.camera).unwrap_or(false);
        l.light = self.light().map(|(_, on)| on);
        l
    }

    /// The printer's light: a Moonraker power device named like a light
    /// (Rinkhals calls it `chamber_light`), and whether it's on.
    pub fn light(&self) -> Option<(String, bool)> {
        let v = self.get("/machine/device_power/devices").ok()?;
        v.get("devices")?.as_array()?.iter().find_map(|d| {
            let name = d.get("device")?.as_str()?;
            let n = name.to_ascii_lowercase();
            (n.contains("light") || n.contains("led") || n.contains("lamp")).then(|| (name.to_string(), d.get("status").and_then(Value::as_str) == Some("on")))
        })
    }

    /// Pause, resume or cancel the current print (confirmed by the user first).
    pub fn job(&self, action: &str) -> Result<(), String> {
        let path = match action {
            "pause" => "/printer/print/pause",
            "resume" => "/printer/print/resume",
            "stop" => "/printer/print/cancel",
            _ => return Err("Unknown job command.".into()),
        };
        let started = Instant::now();
        self.agent.post(&format!("{}{path}", self.base)).call().map_err(|e| friendly_for(&self.base, e, started.elapsed()))?;
        Ok(())
    }

    /// Switches the light on or off.
    pub fn set_light(&self, on: bool) -> Result<bool, String> {
        let (name, _) = self.light().ok_or("This printer has no light SpoolBook can switch.")?;
        let url = format!("{}/machine/device_power/device?device={}&action={}", self.base, enc(&name), if on { "on" } else { "off" });
        let started = Instant::now();
        self.agent.post(&url).call().map_err(|e| friendly_for(&self.base, e, started.elapsed()))?;
        Ok(on)
    }
}

fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn enc_path(s: &str) -> String {
    s.split('/').map(enc).collect::<Vec<_>>().join("/")
}

fn data_url(mime: &str, b: &[u8]) -> String {
    let mime = mime.split(';').next().unwrap_or("image/jpeg").trim();
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(b))
}

fn best_thumbnail(meta: &Value) -> Option<String> {
    let t = meta.get("thumbnails")?.as_array()?;
    t.iter()
        .filter_map(|x| Some((x.get("width").and_then(Value::as_u64).unwrap_or(0), x.get("relative_path")?.as_str()?.to_string())))
        .max_by_key(|(w, _)| *w)
        .map(|(_, p)| p)
}

fn f(v: &Value, p: &str) -> Option<f64> {
    v.pointer(p).and_then(Value::as_f64)
}

fn job_of(j: &Value) -> Option<Job> {
    Some(Job {
        id: j.get("job_id")?.as_str().map(String::from).or_else(|| j.get("job_id").map(|x| x.to_string()))?,
        file: j.get("filename").and_then(Value::as_str).unwrap_or("").to_string(),
        status: j.get("status").and_then(Value::as_str).unwrap_or("").to_string(),
        start: f(j, "/start_time"),
        end: f(j, "/end_time"),
        print_s: f(j, "/print_duration"),
        used_mm: f(j, "/filament_used"),
        used_g: f(j, "/metadata/filament_weight_total"),
    })
}

/// Turns Moonraker's answers into [`Live`]. `status` is `objects/query`'s
/// `status`, `info` is `/printer/info`, `meta` the current file's metadata.
pub fn parse(status: &Value, info: Option<&Value>, meta: Option<&Value>) -> Live {
    let mut l = Live { online: true, ..Default::default() };
    let klippy = info.and_then(|i| i.get("state")).and_then(Value::as_str).unwrap_or("ready");
    l.firmware = info.and_then(|i| i.get("software_version")).and_then(Value::as_str).map(String::from);
    l.model = info.and_then(|i| i.get("device_type").or_else(|| i.get("hostname"))).and_then(Value::as_str).map(String::from);
    if klippy != "ready" {
        l.state = if klippy == "startup" { "idle".into() } else { "error".into() };
        l.message = info.and_then(|i| i.get("state_message")).and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        return l;
    }
    let ps = status.get("print_stats").cloned().unwrap_or(Value::Null);
    let st = ps.get("state").and_then(Value::as_str).unwrap_or("standby");
    l.state = match st {
        "printing" | "paused" | "complete" | "cancelled" | "error" => st.to_string(),
        // Not Klipper's own words, in the middle of a print (Rinkhals says "flow_cali").
        "flow_cali" => "printing".to_string(),
        s if s != "standby" && status.pointer("/virtual_sdcard/is_active").and_then(Value::as_bool) == Some(true) => "printing".to_string(),
        _ => "idle".to_string(),
    };
    l.message = ps.get("message").and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    l.file = ps.get("filename").and_then(Value::as_str).map(String::from).filter(|s| !s.is_empty());
    let active = matches!(l.state.as_str(), "printing" | "paused");
    let progress = f(status, "/virtual_sdcard/progress").or_else(|| f(status, "/display_status/progress"));
    if l.file.is_some() {
        l.progress = progress.map(|p| p.clamp(0.0, 1.0));
        if l.state == "complete" {
            l.progress = Some(1.0);
        }
        l.elapsed_s = f(status, "/print_stats/print_duration");
        l.used_mm = f(status, "/print_stats/filament_used");
        l.used_g = f(status, "/virtual_sdcard/filament_used_g");
        l.total_g = f(status, "/virtual_sdcard/filament_total_g").or_else(|| meta.and_then(|m| f(m, "/filament_weight_total")));
        l.layer = status.pointer("/print_stats/info/current_layer").and_then(Value::as_u64).or_else(|| status.pointer("/virtual_sdcard/current_layer").and_then(Value::as_u64)).map(|x| x as u32);
        l.layers = status.pointer("/print_stats/info/total_layer").and_then(Value::as_u64).or_else(|| meta.and_then(|m| m.get("layer_count")).and_then(Value::as_u64)).map(|x| x as u32);
        l.thumbnail = meta.and_then(best_thumbnail).is_some();
        if active {
            let elapsed = l.elapsed_s.unwrap_or(0.0);
            // Rinkhals gives no metadata for a file until it has printed, but says the slicer's total itself.
            let est = meta.and_then(|m| f(m, "/estimated_time")).filter(|e| *e > 0.0).or_else(|| f(status, "/virtual_sdcard/total_time").filter(|e| *e > 0.0));
            l.remaining_s = match (est, l.progress) {
                (Some(e), Some(p)) => Some((e * (1.0 - p)).max(0.0)),
                (Some(e), None) => Some((e - elapsed).max(0.0)),
                (None, Some(p)) if p > 0.02 && elapsed > 0.0 => Some((elapsed / p - elapsed).max(0.0)),
                _ => None,
            };
        }
    }
    // Heaters.
    if let Value::Object(m) = status {
        let mut extruders: Vec<&String> = m.keys().filter(|k| k.starts_with("extruder")).collect();
        extruders.sort();
        let many = extruders.len() > 1;
        for (i, k) in extruders.iter().enumerate() {
            if let Some(t) = temp(&m[*k], if many { format!("nozzle {}", i + 1) } else { "nozzle".into() }) {
                l.temps.push(t);
            }
        }
        if let Some(t) = m.get("heater_bed").and_then(|v| temp(v, "bed".into())) {
            l.temps.push(t);
        }
        if let Some((_, v)) = m.iter().find(|(k, _)| k.to_ascii_lowercase().contains("chamber")) {
            if let Some(t) = temp(v, "chamber".into()) {
                l.temps.push(t);
            }
        }
    }
    // Fans: the part fan and any named ones.
    if let Value::Object(m) = status {
        if let Some(v) = m.get("fan").and_then(|f| f.get("speed")).and_then(Value::as_f64) {
            l.fans.push(Fan { id: "part".into(), name: "Part cooling".into(), pct: (v * 100.0).round(), settable: true });
        }
        let mut named: Vec<(&String, &Value)> = m.iter().filter(|(k, _)| k.starts_with("fan_generic ")).collect();
        named.sort_by_key(|(k, _)| k.as_str());
        for (k, v) in named {
            let id = k["fan_generic ".len()..].to_string();
            let name = id.replace('_', " ");
            let name = name[..1].to_uppercase() + &name[1..];
            if let Some(sp) = v.get("speed").and_then(Value::as_f64) {
                l.fans.push(Fan { id, name, pct: (sp * 100.0).round(), settable: true });
            }
        }
    }
    // ACE / MMU gates (Happy Hare's shape, which Rinkhals follows for the ACE).
    if let Some(mmu) = status.get("mmu").filter(|v| v.is_object()) {
        let n = mmu.get("num_gates").and_then(Value::as_u64).unwrap_or(0).min(64) as usize;
        let arr = |k: &str| mmu.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
        let (gs, mat, col, name, vendor, sid) = (arr("gate_status"), arr("gate_material"), arr("gate_color"), arr("gate_filament_name"), arr("gate_vendor"), arr("gate_spool_id"));
        let s = |a: &Vec<Value>, i: usize| a.get(i).and_then(Value::as_str).map(|x| x.trim().to_string()).filter(|x| !x.is_empty());
        for i in 0..n {
            let status = match gs.get(i).and_then(Value::as_i64) {
                Some(0) => "empty",
                Some(x) if x > 0 => "loaded",
                _ => "unknown",
            };
            let spool = match sid.get(i) {
                // Rinkhals sends 0 and Happy Hare -1 for "no spool".
                Some(Value::Number(x)) if x.as_i64().unwrap_or(0) > 0 => Some(x.to_string()),
                Some(Value::String(x)) if !x.is_empty() && x != "-1" && x != "0" => Some(x.clone()),
                _ => None,
            };
            let loaded = status != "empty";
            l.slots.push(Slot {
                index: i as u32,
                status: status.into(),
                material: s(&mat, i).filter(|_| loaded),
                color: s(&col, i).and_then(|c| color_hex(&c)).filter(|_| loaded),
                name: s(&name, i).filter(|_| loaded),
                vendor: s(&vendor, i).filter(|_| loaded),
                spool_id: spool.filter(|_| loaded),
                ..Default::default()
            });
        }
        l.active_slot = mmu.get("gate").and_then(Value::as_i64).filter(|g| *g >= 0 && (*g as usize) < n).map(|g| g as u32);
    }
    if let Some(pos) = status.pointer("/toolhead/position").and_then(Value::as_array) {
        if let (Some(x), Some(y), Some(z)) = (
            pos.first().and_then(Value::as_f64),
            pos.get(1).and_then(Value::as_f64),
            pos.get(2).and_then(Value::as_f64),
        ) {
            l.toolhead_pos = Some([x, y, z]);
        }
    }
    if let Some(idle_st) = status.pointer("/idle_timeout/state").and_then(Value::as_str) {
        l.stage_idle = match idle_st {
            "Printing" => Some(false),
            "Ready" | "Idle" => Some(true),
            _ => None,
        };
    }
    l
}

fn temp(v: &Value, name: String) -> Option<Temp> {
    let actual = v.get("temperature").and_then(Value::as_f64)?;
    let target = v.get("target").and_then(Value::as_f64);
    Some(Temp { name, actual: (actual * 10.0).round() / 10.0, target })
}

// ---- Camera relay sources ------------------------------------------------------

fn resolve_camera_url(base: &str, path: &str) -> String {
    if path.starts_with("http://") || path.starts_with("https://") {
        return path.to_string();
    }
    let b = base.trim_end_matches('/');
    if path.starts_with('/') {
        format!("{b}{path}")
    } else {
        format!("{b}/{path}")
    }
}

/// Multipart MJPEG stream source for Moonraker / Mainsail / Fluidd / Rinkhals cameras.
pub struct StreamSource {
    pub base: String,
    pub path: String,
}

impl camera::Source for StreamSource {
    fn key(&self) -> String {
        format!("mjpeg|{}{}", self.base, self.path)
    }

    fn open(&self) -> Result<Box<dyn camera::Frames>, String> {
        let url = resolve_camera_url(&self.base, &self.path);
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(3))
            .timeout_read(STREAM_OPEN_TIMEOUT)
            .build();
        let started = Instant::now();
        let r = agent.get(&url).call().map_err(|e| friendly_for(&url, e, started.elapsed()))?;
        let ct = r.header("Content-Type").unwrap_or_else(|| r.content_type()).to_string();
        let (token, raw_had_dashes) = parse_boundary(&ct).ok_or_else(|| "The camera didn't send an MJPEG stream.".to_string())?;
        Ok(Box::new(MultipartFrames::new(r.into_reader(), token, raw_had_dashes)))
    }
}

/// Fallback snapshot-polling camera source: fetches `snapshot_path()` every `every`
/// only while the relay is active.
pub struct SnapshotSource {
    pub base: String,
    pub path: String,
    pub every: Duration,
}

impl SnapshotSource {
    pub fn new(base: impl Into<String>, path: impl Into<String>) -> Self {
        Self { base: base.into(), path: path.into(), every: DEFAULT_SNAPSHOT_EVERY }
    }
}

fn fetch_snapshot(agent: &ureq::Agent, url: &str) -> Result<Vec<u8>, String> {
    let started = Instant::now();
    let r = agent.get(url).call().map_err(|e| friendly_for(url, e, started.elapsed()))?;
    let mime = r.content_type().to_string();
    if !mime.starts_with("image/") {
        return Err("The camera didn't send a picture.".into());
    }
    let mut buf = Vec::new();
    r.into_reader()
        .take((MAX_FRAME_BYTES + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    if buf.is_empty() {
        return Err("The camera didn't send a picture.".into());
    }
    if buf.len() > MAX_FRAME_BYTES {
        return Err("The camera picture is over 8 MB.".into());
    }
    Ok(buf)
}

struct SnapshotFrames {
    agent: ureq::Agent,
    url: String,
    every: Duration,
    first: Option<Vec<u8>>,
    last_at: Instant,
}

impl camera::Frames for SnapshotFrames {
    fn next(&mut self) -> std::io::Result<Vec<u8>> {
        if let Some(jpg) = self.first.take() {
            return Ok(jpg);
        }
        let wait = self.every.saturating_sub(self.last_at.elapsed());
        if !wait.is_zero() {
            std::thread::sleep(wait);
        }
        let jpg = fetch_snapshot(&self.agent, &self.url).map_err(std::io::Error::other)?;
        self.last_at = Instant::now();
        Ok(jpg)
    }
}

impl camera::Source for SnapshotSource {
    fn key(&self) -> String {
        format!("snap|{}{}", self.base, self.path)
    }

    fn open(&self) -> Result<Box<dyn camera::Frames>, String> {
        let url = resolve_camera_url(&self.base, &self.path);
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_millis(1500))
            .timeout(Duration::from_secs(4))
            .build();
        let first = fetch_snapshot(&agent, &url)?;
        Ok(Box::new(SnapshotFrames {
            agent,
            url,
            every: self.every,
            first: Some(first),
            last_at: Instant::now(),
        }))
    }
}

/// Tries `StreamSource` first (5 s timeout) and falls back to `SnapshotSource`
/// once per relay start, keeping a stable relay key for health tracking.
struct FallbackCameraSource {
    stream: StreamSource,
    snapshot: SnapshotSource,
}

impl camera::Source for FallbackCameraSource {
    fn key(&self) -> String {
        self.stream.key()
    }

    fn open(&self) -> Result<Box<dyn camera::Frames>, String> {
        match self.stream.open() {
            Ok(frames) => {
                eprintln!("[scrying::moonraker] camera {}: using MJPEG stream", self.stream.key());
                Ok(frames)
            }
            Err(err) => {
                eprintln!(
                    "[scrying::moonraker] camera {}: stream open failed ({err}), falling back to snapshot polling ({})",
                    self.stream.key(),
                    self.snapshot.key()
                );
                self.snapshot.open()
            }
        }
    }
}

/// Parses `boundary=...` from a `multipart/*` `Content-Type` header.
/// Returns `(boundary_without_leading_dashes, raw_boundary_had_leading_dashes)`.
fn parse_boundary(content_type: &str) -> Option<(String, bool)> {
    let mut parts = content_type.split(';');
    let mime = parts.next()?.trim().to_ascii_lowercase();
    if !mime.starts_with("multipart/") {
        return None;
    }
    for param in parts {
        let Some((k, v)) = param.split_once('=') else { continue };
        if k.trim().eq_ignore_ascii_case("boundary") {
            let raw = v.trim().trim_matches('"').trim();
            if raw.is_empty() {
                return None;
            }
            let (token, had_dashes) = match raw.strip_prefix("--") {
                Some(rest) if !rest.is_empty() => (rest, true),
                _ => (raw, false),
            };
            return Some((token.to_string(), had_dashes));
        }
    }
    None
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn find_header_end(buf: &[u8]) -> Option<(usize, usize)> {
    if buf.starts_with(b"\r\n") {
        return Some((0, 2));
    }
    if buf.starts_with(b"\n") {
        return Some((0, 1));
    }
    let crlf = find_bytes(buf, b"\r\n\r\n").map(|i| (i, 4));
    let lf = find_bytes(buf, b"\n\n").map(|i| (i, 2));
    match (crlf, lf) {
        (Some(a), Some(b)) => Some(if a.0 <= b.0 { a } else { b }),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

fn parse_content_length(headers: &[u8]) -> Option<usize> {
    let text = std::str::from_utf8(headers).ok()?;
    for line in text.lines() {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                return value.trim().parse::<usize>().ok();
            }
        }
    }
    None
}

/// Splits a multipart MJPEG HTTP body into individual JPEG frames.
struct MultipartFrames<R> {
    reader: R,
    marker: Vec<u8>,
    raw_had_dashes: bool,
    buf: Vec<u8>,
    eof: bool,
}

impl<R: Read> MultipartFrames<R> {
    fn new(reader: R, boundary_token: String, raw_had_dashes: bool) -> Self {
        Self {
            reader,
            marker: format!("--{boundary_token}").into_bytes(),
            raw_had_dashes,
            buf: Vec::with_capacity(16 * 1024),
            eof: false,
        }
    }

    fn fill(&mut self) -> std::io::Result<usize> {
        if self.eof {
            return Ok(0);
        }
        let mut tmp = [0u8; 8192];
        let n = self.reader.read(&mut tmp)?;
        if n == 0 {
            self.eof = true;
        } else {
            self.buf.extend_from_slice(&tmp[..n]);
        }
        Ok(n)
    }

    fn read_to_newline(&mut self) -> std::io::Result<()> {
        loop {
            if let Some(nl) = self.buf.iter().position(|&b| b == b'\n') {
                self.buf.drain(..=nl);
                return Ok(());
            }
            if self.buf.len() > 1024 {
                return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "malformed boundary line"));
            }
            if self.fill()? == 0 {
                return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "eof in boundary line"));
            }
        }
    }

    fn next_frame(&mut self) -> std::io::Result<Vec<u8>> {
        loop {
            // 1. Locate the next `--boundary` marker.
            loop {
                if let Some(pos) = find_bytes(&self.buf, &self.marker) {
                    let after = pos + self.marker.len();
                    while self.buf.len() < after + 2 && !self.eof {
                        self.fill()?;
                    }
                    if self.buf.len() >= after + 2 && &self.buf[after..after + 2] == b"--" {
                        return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "end of multipart stream"));
                    }
                    self.buf.drain(..after);
                    self.read_to_newline()?;
                    break;
                }
                let keep = self.marker.len().saturating_sub(1);
                if self.buf.len() > keep {
                    let drop_n = self.buf.len() - keep;
                    self.buf.drain(..drop_n);
                }
                if self.fill()? == 0 {
                    return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "eof before boundary"));
                }
            }

            // 2. Read part headers up to `\r\n\r\n` or `\n\n`.
            let content_length = loop {
                if let Some((hdr_end, sep_len)) = find_header_end(&self.buf) {
                    let cl = parse_content_length(&self.buf[..hdr_end]);
                    self.buf.drain(..hdr_end + sep_len);
                    break cl;
                }
                if self.buf.len() > 64 * 1024 {
                    return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "multipart headers too large"));
                }
                if self.fill()? == 0 {
                    return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "eof in part headers"));
                }
            };

            // 3. Read frame body.
            if let Some(len) = content_length {
                if len > MAX_FRAME_BYTES {
                    return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "camera frame exceeds 8 MB"));
                }
                if len == 0 {
                    continue;
                }
                while self.buf.len() < len {
                    if self.fill()? == 0 {
                        return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "eof in frame body"));
                    }
                }
                return Ok(self.buf.drain(..len).collect());
            }

            // No Content-Length: scan until the next `--boundary` marker.
            let mut scan_from = 0usize;
            loop {
                if let Some(rel) = find_bytes(&self.buf[scan_from..], &self.marker) {
                    let pos = scan_from + rel;
                    let mut end = pos;
                    if self.raw_had_dashes && end >= 2 && &self.buf[end - 2..end] == b"--" {
                        end -= 2;
                    }
                    if end >= 2 && &self.buf[end - 2..end] == b"\r\n" {
                        end -= 2;
                    } else if end >= 1 && self.buf[end - 1] == b'\n' {
                        end -= 1;
                    }
                    if end > MAX_FRAME_BYTES {
                        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "camera frame exceeds 8 MB"));
                    }
                    let frame = self.buf[..end].to_vec();
                    self.buf.drain(..pos);
                    if frame.is_empty() {
                        break;
                    }
                    return Ok(frame);
                }
                if self.buf.len() > MAX_FRAME_BYTES + self.marker.len() + 4 {
                    return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "camera frame exceeds 8 MB"));
                }
                scan_from = self.buf.len().saturating_sub(self.marker.len() + 2);
                if self.fill()? == 0 {
                    return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "eof before next boundary"));
                }
            }
        }
    }
}

impl<R: Read + Send> camera::Frames for MultipartFrames<R> {
    fn next(&mut self) -> std::io::Result<Vec<u8>> {
        self.next_frame()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn printing() -> Value {
        serde_json::from_str(include_str!("fixtures/rinkhals_printing.json")).unwrap()
    }

    #[test]
    fn reads_a_print_in_progress() {
        let info = json!({ "state": "ready", "software_version": "v0.12.0", "device_type": "Anycubic Kobra S1 Max" });
        let meta = json!({ "estimated_time": 7200.0, "filament_weight_total": 42.5, "thumbnails": [{ "width": 32, "relative_path": ".thumbs/a-32x32.png" }, { "width": 300, "relative_path": ".thumbs/a-300x300.png" }] });
        let l = parse(&printing(), Some(&info), Some(&meta));
        assert_eq!(l.state, "printing");
        assert_eq!(l.file.as_deref(), Some("benchy.gcode"));
        assert_eq!(l.progress, Some(0.25));
        assert_eq!(l.remaining_s, Some(5400.0));
        assert_eq!((l.layer, l.layers), (Some(30), Some(120)));
        assert_eq!(l.used_g, Some(10.2));
        assert_eq!(l.total_g, Some(41.0));
        assert!(l.thumbnail);
        assert_eq!(l.model.as_deref(), Some("Anycubic Kobra S1 Max"));
        let names: Vec<_> = l.temps.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, ["nozzle", "bed", "chamber"]);
        assert_eq!(l.temps[0].target, Some(220.0));
        assert_eq!(l.slots.len(), 4);
        assert_eq!(l.slots[0].material.as_deref(), Some("TPU"));
        assert_eq!(l.slots[0].color.as_deref(), Some("#000000"));
        assert_eq!(l.slots[1].color.as_deref(), Some("#ffffff"));
        assert_eq!(l.slots[2].status, "empty");
        assert_eq!(l.slots[2].material, None);
        assert_eq!(l.slots[3].spool_id.as_deref(), Some("12"));
        assert_eq!(l.slots[0].spool_id, None);
        assert_eq!(l.active_slot, Some(1));
    }

    #[test]
    fn estimate_without_slicer_time() {
        let l = parse(&printing(), None, None);
        // 1800 s for a quarter: 5400 s to go.
        assert_eq!(l.remaining_s, Some(5400.0));
    }

    #[test]
    fn a_new_print_without_metadata_uses_the_printers_total() {
        let l = parse(&json!({
            "print_stats": { "state": "printing", "filename": "a.gcode", "print_duration": 0, "info": { "current_layer": 0, "total_layer": 209 } },
            "virtual_sdcard": { "progress": 0, "total_time": 9948 }
        }), None, None);
        assert_eq!((l.progress, l.remaining_s), (Some(0.0), Some(9948.0)));
        for (state, active, is) in [("flow_cali", true, "printing"), ("something_new", true, "printing"), ("something_new", false, "idle"), ("standby", true, "idle")] {
            let l = parse(&json!({ "print_stats": { "state": state, "filename": "a.gcode" }, "virtual_sdcard": { "is_active": active } }), None, None);
            assert_eq!(l.state, is, "{state}");
        }
    }

    #[test]
    fn idle_and_shutdown() {
        let idle = parse(&json!({ "print_stats": { "state": "standby", "filename": "" } }), None, None);
        assert_eq!(idle.state, "idle");
        assert_eq!(idle.progress, None);
        let down = parse(&Value::Null, Some(&json!({ "state": "shutdown", "state_message": "MCU 'mcu' shutdown: Timer too close\n" })), None);
        assert_eq!(down.state, "error");
        assert_eq!(down.message.as_deref(), Some("MCU 'mcu' shutdown: Timer too close"));
    }

    #[test]
    fn picks_objects_to_ask_for() {
        let o = Objects { camera: Some(false), names: ["print_stats", "extruder", "extruder1", "extruder_stepper x", "heater_bed", "heater_generic chamber", "mmu", "fan", "fan_generic aux"].iter().map(|s| s.to_string()).collect() };
        assert_eq!(o.wanted(), ["print_stats", "heater_bed", "mmu", "fan", "extruder", "extruder1", "heater_generic chamber", "fan_generic aux"]);
        let o2 = Objects { camera: Some(false), names: ["print_stats", "toolhead"].iter().map(|s| s.to_string()).collect() };
        assert_eq!(o2.wanted(), ["print_stats", "toolhead"]);
    }

    #[test]
    fn parses_toolhead_position() {
        let l = parse(&json!({ "print_stats": { "state": "complete" }, "toolhead": { "position": [10.5, 220.0, 45.25, 0.0] } }), None, None);
        assert_eq!(l.toolhead_pos, Some([10.5, 220.0, 45.25]));
    }

    #[test]
    fn parses_idle_timeout_into_stage_idle() {
        let busy = parse(&json!({ "print_stats": { "state": "complete" }, "idle_timeout": { "state": "Printing" } }), None, None);
        assert_eq!(busy.stage_idle, Some(false));
        let ready = parse(&json!({ "print_stats": { "state": "complete" }, "idle_timeout": { "state": "Ready" } }), None, None);
        assert_eq!(ready.stage_idle, Some(true));
        let idle = parse(&json!({ "print_stats": { "state": "complete" }, "idle_timeout": { "state": "Idle" } }), None, None);
        assert_eq!(idle.stage_idle, Some(true));
    }

    #[test]
    fn history_jobs() {
        let j = job_of(&json!({ "job_id": "000012", "filename": "a.gcode", "status": "completed", "start_time": 1.0, "end_time": 2.0, "print_duration": 1.0, "filament_used": 1234.5, "metadata": { "filament_weight_total": 3.7 } })).unwrap();
        assert_eq!(j.id, "000012");
        assert_eq!(j.used_g, Some(3.7));
    }

    #[test]
    fn encodes_paths() {
        assert_eq!(enc_path("sub dir/.thumbs/a b.png"), "sub%20dir/.thumbs/a%20b.png");
    }

    /// Reader that hands out at most `chunk` bytes per `read` call to exercise split-read handling.
    struct ChunkedReader<'a> {
        data: &'a [u8],
        pos: usize,
        chunk: usize,
    }

    impl<'a> ChunkedReader<'a> {
        fn new(data: &'a [u8], chunk: usize) -> Self {
            Self { data, pos: 0, chunk }
        }
    }

    impl Read for ChunkedReader<'_> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if self.pos >= self.data.len() {
                return Ok(0);
            }
            let n = buf.len().min(self.chunk).min(self.data.len() - self.pos);
            buf[..n].copy_from_slice(&self.data[self.pos..self.pos + n]);
            self.pos += n;
            Ok(n)
        }
    }

    #[test]
    fn parse_boundary_variants() {
        assert_eq!(parse_boundary("multipart/x-mixed-replace; boundary=frame"), Some(("frame".into(), false)));
        assert_eq!(parse_boundary("multipart/x-mixed-replace; boundary=--frame"), Some(("frame".into(), true)));
        assert_eq!(parse_boundary("multipart/x-mixed-replace; BOUNDARY=\"--my-bound\"; charset=utf-8"), Some(("my-bound".into(), true)));
        assert_eq!(parse_boundary("image/jpeg"), None);
    }

    #[test]
    fn multipart_crlf_with_content_length_and_boundary_without_dashes() {
        let (token, raw_dashes) = parse_boundary("multipart/x-mixed-replace; boundary=frame").unwrap();
        let jpg1 = b"\xFF\xD8\xFF\xE0frame-one\xFF\xD9";
        let jpg2 = b"\xFF\xD8\xFF\xE0frame-two-longer\xFF\xD9";
        let mut stream = Vec::new();
        stream.extend_from_slice(format!("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n", jpg1.len()).as_bytes());
        stream.extend_from_slice(jpg1);
        stream.extend_from_slice(b"\r\n");
        stream.extend_from_slice(format!("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n", jpg2.len()).as_bytes());
        stream.extend_from_slice(jpg2);
        stream.extend_from_slice(b"\r\n--frame--\r\n");

        let mut frames = MultipartFrames::new(std::io::Cursor::new(stream), token, raw_dashes);
        assert_eq!(frames.next_frame().unwrap(), jpg1);
        assert_eq!(frames.next_frame().unwrap(), jpg2);
        assert!(frames.next_frame().is_err());
    }

    #[test]
    fn multipart_lf_without_content_length_and_boundary_with_dashes() {
        let (token, raw_dashes) = parse_boundary("multipart/x-mixed-replace; boundary=--boundarydonotcross").unwrap();
        let jpg1 = b"\xFF\xD8\xFF\xE1first\xFF\xD9";
        let jpg2 = b"\xFF\xD8\xFF\xE1second\xFF\xD9";
        let mut stream = Vec::new();
        stream.extend_from_slice(b"--boundarydonotcross\nContent-Type: image/jpeg\n\n");
        stream.extend_from_slice(jpg1);
        stream.extend_from_slice(b"\n--boundarydonotcross\nContent-Type: image/jpeg\n\n");
        stream.extend_from_slice(jpg2);
        stream.extend_from_slice(b"\n--boundarydonotcross--\n");

        let mut frames = MultipartFrames::new(std::io::Cursor::new(stream), token, raw_dashes);
        assert_eq!(frames.next_frame().unwrap(), jpg1);
        assert_eq!(frames.next_frame().unwrap(), jpg2);
        assert!(frames.next_frame().is_err());
    }

    #[test]
    fn multipart_double_dashed_delimiter_without_content_length() {
        // Some servers advertise boundary=--frame and emit ----frame in the body.
        let (token, raw_dashes) = parse_boundary("multipart/x-mixed-replace; boundary=--frame").unwrap();
        let jpg1 = b"\xFF\xD8\xFF\xDBbody-1\xFF\xD9";
        let jpg2 = b"\xFF\xD8\xFF\xDBbody-2\xFF\xD9";
        let mut stream = Vec::new();
        stream.extend_from_slice(b"----frame\r\nContent-Type: image/jpeg\r\n\r\n");
        stream.extend_from_slice(jpg1);
        stream.extend_from_slice(b"\r\n----frame\r\nContent-Type: image/jpeg\r\n\r\n");
        stream.extend_from_slice(jpg2);
        stream.extend_from_slice(b"\r\n----frame--\r\n");

        let mut frames = MultipartFrames::new(std::io::Cursor::new(stream), token, raw_dashes);
        assert_eq!(frames.next_frame().unwrap(), jpg1);
        assert_eq!(frames.next_frame().unwrap(), jpg2);
        assert!(frames.next_frame().is_err());
    }

    #[test]
    fn multipart_frame_split_across_small_reads() {
        let (token, raw_dashes) = parse_boundary("multipart/x-mixed-replace; boundary=frame").unwrap();
        let jpg1 = b"\xFF\xD8\xFF\xE0split-frame-1-with-payload\xFF\xD9";
        let jpg2 = b"\xFF\xD8\xFF\xE0split-frame-2-no-length\xFF\xD9";
        let mut stream = Vec::new();
        stream.extend_from_slice(b"preamble noise\r\n");
        stream.extend_from_slice(format!("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n", jpg1.len()).as_bytes());
        stream.extend_from_slice(jpg1);
        stream.extend_from_slice(b"\r\n--frame\r\nContent-Type: image/jpeg\r\n\r\n");
        stream.extend_from_slice(jpg2);
        stream.extend_from_slice(b"\r\n--frame--\r\n");

        // 3-byte chunks split boundaries, headers, CRLFs, and frame bodies across reads.
        let mut frames = MultipartFrames::new(ChunkedReader::new(&stream, 3), token, raw_dashes);
        assert_eq!(frames.next_frame().unwrap(), jpg1);
        assert_eq!(frames.next_frame().unwrap(), jpg2);
        assert!(frames.next_frame().is_err());
    }

    #[test]
    fn multipart_rejects_frame_over_8mb() {
        let (token, raw_dashes) = parse_boundary("multipart/x-mixed-replace; boundary=frame").unwrap();
        let stream = format!("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n", MAX_FRAME_BYTES + 1).into_bytes();
        let mut frames = MultipartFrames::new(std::io::Cursor::new(stream), token, raw_dashes);
        let err = frames.next_frame().unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
    }

    #[test]
    fn source_keys_match_spec() {
        let base = format!("{}://printer.local", "http");
        let s = StreamSource { base: base.clone(), path: "/webcam/?action=stream".into() };
        assert_eq!(camera::Source::key(&s), format!("mjpeg|{base}/webcam/?action=stream"));
        let p = SnapshotSource { base: base.clone(), path: "/webcam/?action=snapshot".into(), every: DEFAULT_SNAPSHOT_EVERY };
        assert_eq!(camera::Source::key(&p), format!("snap|{base}/webcam/?action=snapshot"));
    }
}
