//! Pure-Rust decoders for BLE advertisement payloads from common hygrometers.
//!
//! No Bluetooth radio code lives here — callers pass the local name (if any),
//! 16-bit Service Data `(uuid, bytes)` pairs, and Manufacturer Specific Data
//! `(company_id, bytes)` pairs from a BLE scan, and [`decode`] turns them into
//! a [`BleDecode`] result without ever panicking on short or malformed input.
//!
//! Supported formats and primary references:
//! - **BTHome v2** (service UUID `0xFCD2`, unencrypted — pvvx firmware default):
//!   <https://bthome.io/format/>
//! - **pvvx custom** and **ATC1441** (service UUID `0x181A`, Xiaomi LYWSD03MMC
//!   and other Telink thermometers with custom firmware):
//!   <https://github.com/pvvx/ATC_MiThermometer> and
//!   <https://github.com/atc1441/ATC_MiThermometer>
//! - **Xiaomi MiBeacon** (service UUID `0xFE95`, stock encrypted firmware):
//!   detected and reported via [`BleDecode::Encrypted`] (no decryption).
//!   Frame control layout: <https://home-is-where-you-hang-your-hack.github.io/ble_monitor/MiBeacon_protocol>
//! - **Govee H5075 / H5074 / H5179** (manufacturer IDs `0xEC88` and `0x8801`):
//!   <https://github.com/emericg/WatchFlower/blob/master/docs/govee-ble-api.md>
//! - **SwitchBot Meter / Meter Plus / Outdoor Meter** (service UUID `0xFD3D`
//!   and manufacturer ID `0x0969`):
//!   <https://github.com/OpenWonderLabs/SwitchBotAPI-BLE/blob/latest/devicetypes/meter.md>

const UUID_ENV_SENSING: u16 = 0x181A;
const UUID_BTHOME: u16 = 0xFCD2;
const UUID_XIAOMI_MIBEACON: u16 = 0xFE95;
const UUID_SWITCHBOT: u16 = 0xFD3D;

const MFG_GOVEE_0001: u16 = 0x0001;
const MFG_GOVEE_EC88: u16 = 0xEC88;
const MFG_GOVEE_8801: u16 = 0x8801;
const MFG_SWITCHBOT: u16 = 0x0969;

const XIAOMI_ENCRYPTED_MSG: &str =
    "Xiaomi stock firmware: flash pvvx custom firmware, or add a bind key";
const BTHOME_ENCRYPTED_MSG: &str =
    "BTHome v2 payload is encrypted: disable encryption in sensor settings, or add a bind key";
const SWITCHBOT_ENCRYPTED_MSG: &str = "SwitchBot advertisement payload is encrypted";

/// Decoded reading from a BLE hygrometer advertisement.
#[derive(Debug, Clone, PartialEq)]
pub struct BleReading {
    pub model: &'static str,
    pub temp_c: Option<f32>,
    pub rh: Option<f32>,
    pub battery_pct: Option<u8>,
}

/// Alias for [`BleReading`] when referenced as `ble::Reading`.
pub type Reading = BleReading;

/// Rated operating temperature range `[min_c, max_c]` from the maker's spec,
/// only filled in when documented.
pub fn model_rated_c(model: &str) -> Option<[f32; 2]> {
    match model.trim().to_ascii_lowercase().as_str() {
        "govee h5074" | "h5074" => Some([-20.0, 60.0]),
        _ => None,
    }
}

/// Result of attempting to decode a BLE advertisement.
#[derive(Debug, Clone, PartialEq)]
pub enum BleDecode {
    Reading(BleReading),
    Encrypted(&'static str),
    Unknown,
}

/// Stable cross-computer identity derived from a BLE advertisement.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BleIdentity {
    /// Canonical `ble:`-prefixed library ID, e.g. `ble:govee:H5074:A072`
    /// or `ble:mac:A4:C1:38:11:22:33`.
    pub id: String,
    /// Short human-visible identifier matching the end of the Bluetooth name
    /// (e.g. `A072` for Govee, `112233` for Xiaomi/ATC).
    pub short_id: String,
}

/// Derives a stable cross-computer library ID from a BLE advertisement when a
/// known maker pattern or embedded hardware MAC address is present.
///
/// Returns `None` when the advertisement has no stable identifier (callers
/// should fall back to the per-computer radio ID and mark `per_computer: true`).
pub fn stable_key(
    name: Option<&str>,
    service_data: &[(u16, &[u8])],
    manufacturer: &[(u16, &[u8])],
) -> Option<BleIdentity> {
    // 1. Govee device names: Govee_H5074_A072, GVH5075_1234, GVH5102_C1B9, Govee_H5179_ABCD, etc.
    if let Some(raw_name) = name {
        if let Some((model, suffix)) = parse_govee_name(raw_name) {
            return Some(BleIdentity {
                id: format!("ble:govee:{model}:{suffix}"),
                short_id: suffix,
            });
        }
    }

    // 2. Xiaomi / ATC on UUID 0x181A (pvvx 15B LE MAC, ATC1441 13B BE MAC).
    for &(uuid, data) in service_data {
        if uuid == UUID_ENV_SENSING {
            let mac = match data.len() {
                15 => Some([data[5], data[4], data[3], data[2], data[1], data[0]]),
                13 => Some([data[0], data[1], data[2], data[3], data[4], data[5]]),
                _ => None,
            };
            if let Some(id) = mac.and_then(mac_identity) {
                return Some(id);
            }
        }
    }

    // 3. Xiaomi MiBeacon (0xFE95): bit 4 of frame_ctrl (0x0010) means MAC at bytes 5..11 (LE).
    for &(uuid, data) in service_data {
        if uuid == UUID_XIAOMI_MIBEACON && data.len() >= 11 {
            let frame_ctrl = u16::from_le_bytes([data[0], data[1]]);
            if (frame_ctrl & 0x0010) != 0 {
                let mac = [data[10], data[9], data[8], data[7], data[6], data[5]];
                if let Some(id) = mac_identity(mac) {
                    return Some(id);
                }
            }
        }
    }

    // 4. SwitchBot manufacturer data (0x0969) carries big-endian MAC in bytes 0..6.
    let has_sb_svc = service_data.iter().any(|&(uuid, data)| {
        uuid == UUID_SWITCHBOT
            && !data.is_empty()
            && matches!(data[0] & 0x7F, 0x54 | 0x74 | 0x69 | 0x49 | 0x77)
    });
    for &(cid, data) in manufacturer {
        if cid == MFG_SWITCHBOT && ((has_sb_svc && data.len() >= 11) || data.len() == 12) {
            let mac = [data[0], data[1], data[2], data[3], data[4], data[5]];
            if let Some(id) = mac_identity(mac) {
                return Some(id);
            }
        }
    }

    None
}

/// Extracts the short human-visible ID from a stable `ble:` key, if any.
pub fn short_id_from_key(id: &str) -> Option<String> {
    if let Some(rest) = id.strip_prefix("ble:govee:") {
        let (_, suffix) = rest.split_once(':')?;
        if suffix.len() == 4 && suffix.chars().all(|c| c.is_ascii_hexdigit()) {
            return Some(suffix.to_ascii_uppercase());
        }
    } else if let Some(mac) = id.strip_prefix("ble:mac:") {
        let parts: Vec<&str> = mac.split(':').collect();
        if parts.len() == 6 && parts.iter().all(|p| p.len() == 2 && p.chars().all(|c| c.is_ascii_hexdigit())) {
            return Some(format!("{}{}{}", parts[3], parts[4], parts[5]).to_ascii_uppercase());
        }
    }
    None
}

fn parse_govee_name(raw: &str) -> Option<(String, String)> {
    let trimmed = raw.trim();
    let upper = trimmed.to_ascii_uppercase();
    let after_prefix = upper
        .strip_prefix("GOVEE_")
        .or_else(|| upper.strip_prefix("GV"))?;
    let (model, suffix) = after_prefix.split_once('_')?;
    // Model: 'H' followed by 4 digits (e.g. H5074, H5075, H5102, H5179).
    let model_bytes = model.as_bytes();
    if model_bytes.len() != 5
        || model_bytes[0] != b'H'
        || !model_bytes[1..].iter().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    // Suffix: 4 hex characters (last 2 bytes of hardware MAC).
    if suffix.len() != 4 || !suffix.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    Some((model.to_string(), suffix.to_string()))
}

fn mac_identity(mac: [u8; 6]) -> Option<BleIdentity> {
    if mac == [0u8; 6] || mac == [0xFFu8; 6] {
        return None;
    }
    let formatted = format!(
        "{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}",
        mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]
    );
    let short_id = format!("{:02X}{:02X}{:02X}", mac[3], mac[4], mac[5]);
    Some(BleIdentity {
        id: format!("ble:mac:{formatted}"),
        short_id,
    })
}

/// Decodes a BLE advertisement from a supported hygrometer.
///
/// `service_data`: `(16-bit UUID, bytes)` pairs (payload after the 2-byte UUID).
/// `manufacturer`: `(company_id, bytes)` pairs (payload after the 2-byte company ID).
/// `name`: optional local name from the advertisement or scan response.
pub fn decode(
    name: Option<&str>,
    service_data: &[(u16, &[u8])],
    manufacturer: &[(u16, &[u8])],
) -> BleDecode {
    // 1. BTHome v2 (0xFCD2) — pvvx default format.
    for &(uuid, data) in service_data {
        if uuid == UUID_BTHOME {
            let res = decode_bthome_v2(data);
            if !matches!(res, BleDecode::Unknown) {
                return res;
            }
        }
    }

    // 2. pvvx custom (15 bytes) and ATC1441 (13 bytes) on UUID 0x181A.
    for &(uuid, data) in service_data {
        if uuid == UUID_ENV_SENSING {
            let res = decode_env_sensing_181a(data);
            if !matches!(res, BleDecode::Unknown) {
                return res;
            }
        }
    }

    // 3. Stock Xiaomi MiBeacon (0xFE95) — encrypted detection only.
    for &(uuid, data) in service_data {
        if uuid == UUID_XIAOMI_MIBEACON {
            let res = decode_xiaomi_mibeacon(data);
            if !matches!(res, BleDecode::Unknown) {
                return res;
            }
        }
    }

    // 4. Govee H5074 / H5075 / H5072 (0xEC88), H5100-H5105 / H5174 / H5177 (0x0001), and H5179 (0x8801).
    for &(company_id, data) in manufacturer {
        let res = match company_id {
            MFG_GOVEE_EC88 => decode_govee_ec88(name, data),
            MFG_GOVEE_0001 => decode_govee_0001(name, data),
            MFG_GOVEE_8801 => decode_govee_h5179(data),
            _ => BleDecode::Unknown,
        };
        if !matches!(res, BleDecode::Unknown) {
            return res;
        }
    }

    // 5. SwitchBot Meter / Meter Plus / Outdoor Meter (0xFD3D + 0x0969).
    let sb_svc = service_data
        .iter()
        .find(|&&(uuid, _)| uuid == UUID_SWITCHBOT)
        .map(|&(_, data)| data);
    let sb_mfg = manufacturer
        .iter()
        .find(|&&(id, _)| id == MFG_SWITCHBOT)
        .map(|&(_, data)| data);
    if sb_svc.is_some() || sb_mfg.is_some() {
        let res = decode_switchbot(name, sb_svc, sb_mfg);
        if !matches!(res, BleDecode::Unknown) {
            return res;
        }
    }

    BleDecode::Unknown
}

fn valid_temp_c(t: f32) -> Option<f32> {
    if t.is_finite() && (-40.0..=100.0).contains(&t) {
        Some(t)
    } else {
        None
    }
}

fn valid_rh(rh: f32) -> Option<f32> {
    if rh.is_finite() && (0.0..=100.0).contains(&rh) {
        Some(rh)
    } else {
        None
    }
}

fn valid_battery(pct: u8) -> Option<u8> {
    (pct <= 100).then_some(pct)
}

fn finish_reading(
    model: &'static str,
    temp_c: Option<f32>,
    rh: Option<f32>,
    battery_pct: Option<u8>,
) -> BleDecode {
    if temp_c.is_none() && rh.is_none() {
        return BleDecode::Unknown;
    }
    BleDecode::Reading(BleReading {
        model,
        temp_c,
        rh,
        battery_pct,
    })
}

/// BTHome v2 service data (UUID `0xFCD2`).
///
/// Layout per <https://bthome.io/format/>:
/// - Byte 0: Device Information
///   - bits 7..=5: BTHome version (must be `2`, i.e. `0b010`)
///   - bit 0: encryption flag (`1` = encrypted)
/// - Bytes 1..: sequence of `(object_id, value)` pairs in ascending object ID
///   order, little-endian. Parsing stops on the first unknown object ID.
fn decode_bthome_v2(data: &[u8]) -> BleDecode {
    let Some(&info) = data.first() else {
        return BleDecode::Unknown;
    };
    let version = (info >> 5) & 0x07;
    if version != 2 {
        return BleDecode::Unknown;
    }
    if (info & 0x01) != 0 {
        return BleDecode::Encrypted(BTHOME_ENCRYPTED_MSG);
    }

    let mut temp_c: Option<f32> = None;
    let mut rh: Option<f32> = None;
    let mut battery_pct: Option<u8> = None;

    let mut i = 1;
    while i < data.len() {
        let obj_id = data[i];
        i += 1;
        match obj_id {
            // Battery: uint8, factor 1 (%)
            0x01 => {
                if i + 1 > data.len() {
                    break;
                }
                battery_pct = battery_pct.or_else(|| valid_battery(data[i]));
                i += 1;
            }
            // Temperature: sint16 LE, factor 0.01 (°C)
            0x02 => {
                if i + 2 > data.len() {
                    break;
                }
                let raw = i16::from_le_bytes([data[i], data[i + 1]]);
                temp_c = temp_c.or_else(|| valid_temp_c(raw as f32 * 0.01));
                i += 2;
            }
            // Humidity: uint16 LE, factor 0.01 (%)
            0x03 => {
                if i + 2 > data.len() {
                    break;
                }
                let raw = u16::from_le_bytes([data[i], data[i + 1]]);
                rh = rh.or_else(|| valid_rh(raw as f32 * 0.01));
                i += 2;
            }
            // Humidity: uint8, factor 1 (%)
            0x2E => {
                if i + 1 > data.len() {
                    break;
                }
                rh = rh.or_else(|| valid_rh(data[i] as f32));
                i += 1;
            }
            // Temperature: sint16 LE, factor 0.1 (°C)
            0x45 => {
                if i + 2 > data.len() {
                    break;
                }
                let raw = i16::from_le_bytes([data[i], data[i + 1]]);
                temp_c = temp_c.or_else(|| valid_temp_c(raw as f32 * 0.1));
                i += 2;
            }
            // Temperature: sint8, factor 1 (°C)
            0x57 => {
                if i + 1 > data.len() {
                    break;
                }
                let raw = data[i] as i8;
                temp_c = temp_c.or_else(|| valid_temp_c(raw as f32));
                i += 1;
            }
            // Temperature: sint8, factor 0.35 (°C)
            0x58 => {
                if i + 1 > data.len() {
                    break;
                }
                let raw = data[i] as i8;
                temp_c = temp_c.or_else(|| valid_temp_c(raw as f32 * 0.35));
                i += 1;
            }
            // Variable-length text (0x53) and raw (0x54): 1-byte length prefix.
            0x53 | 0x54 => {
                if i + 1 > data.len() {
                    break;
                }
                let len = data[i] as usize;
                i += 1;
                if i + len > data.len() {
                    break;
                }
                i += len;
            }
            other => match bthome_v2_fixed_len(other) {
                Some(len) if i + len <= data.len() => i += len,
                _ => break, // Unknown or truncated object ID: stop per spec.
            },
        }
    }

    finish_reading("BTHome v2", temp_c, rh, battery_pct)
}

/// Fixed value byte length for other documented BTHome v2 object IDs so we can
/// skip past fields like packet ID (`0x00`), voltage (`0x0C`), or binary flags.
fn bthome_v2_fixed_len(obj_id: u8) -> Option<usize> {
    match obj_id {
        // 1-byte fields: packet id, count u8, binary sensors, moisture u8,
        // button event, UV, count i8, channel, light level, settings rev, progress.
        0x00
        | 0x09
        | 0x0F..=0x11
        | 0x15..=0x2D
        | 0x2F
        | 0x3A
        | 0x46
        | 0x59
        | 0x60
        | 0x64
        | 0x65
        | 0x67 => Some(1),
        // 2-byte fields: mass, dewpoint, voltage, pm2.5, pm10, co2, tvoc,
        // moisture u16, dimmer, count u16, rotation, distance, current, speed,
        // volume u16, flow rate, accel, gyro, conductivity, count i16,
        // current i16, direction, precipitation, rotational speed, frequency.
        0x06..=0x08
        | 0x0C..=0x0E
        | 0x12..=0x14
        | 0x3C
        | 0x3D
        | 0x3F..=0x41
        | 0x43
        | 0x44
        | 0x47..=0x4A
        | 0x51
        | 0x52
        | 0x56
        | 0x5A
        | 0x5D..=0x5F
        | 0x61
        | 0x66 => Some(2),
        // 3-byte fields: pressure, illuminance, energy u24, power u24, duration, gas u24.
        0x04 | 0x05 | 0x0A | 0x0B | 0x42 | 0x4B => Some(3),
        // 4-byte fields: count u32, gas/energy/volume/water u32, timestamp,
        // volume storage, count/power/speed/accel i32.
        0x3E | 0x4C..=0x50 | 0x55 | 0x5B | 0x5C | 0x62 | 0x63 => Some(4),
        _ => None,
    }
}

/// pvvx custom (15 bytes, little-endian) and ATC1441 (13 bytes, big-endian)
/// service data on Environmental Sensing UUID `0x181A`.
///
/// Sources:
/// - pvvx custom (`adv_custom_t`, 15-byte payload after UUID):
///   `MAC[6]` | `temp: i16 LE (0.01 °C)` | `rh: u16 LE (0.01 %)` |
///   `batt_mv: u16 LE` | `batt_pct: u8` | `counter: u8` | `flags: u8`
///   <https://github.com/pvvx/ATC_MiThermometer>
/// - ATC1441 (13-byte payload after UUID):
///   `MAC[6]` | `temp: i16 BE (0.1 °C)` | `rh: u8 (%)` | `batt_pct: u8` |
///   `batt_mv: u16 BE` | `counter: u8`
///   <https://github.com/atc1441/ATC_MiThermometer>
fn decode_env_sensing_181a(data: &[u8]) -> BleDecode {
    match data.len() {
        15 => {
            let temp_raw = i16::from_le_bytes([data[6], data[7]]);
            let rh_raw = u16::from_le_bytes([data[8], data[9]]);
            let temp_c = valid_temp_c(temp_raw as f32 * 0.01);
            let rh = valid_rh(rh_raw as f32 * 0.01);
            let battery_pct = valid_battery(data[12]);
            finish_reading("pvvx", temp_c, rh, battery_pct)
        }
        13 => {
            let temp_raw = i16::from_be_bytes([data[6], data[7]]);
            let temp_c = valid_temp_c(temp_raw as f32 * 0.1);
            let rh = valid_rh(data[8] as f32);
            let battery_pct = valid_battery(data[9]);
            finish_reading("ATC1441", temp_c, rh, battery_pct)
        }
        _ => BleDecode::Unknown,
    }
}

/// Xiaomi MiBeacon (UUID `0xFE95`): detect encrypted stock firmware broadcasts.
///
/// Bytes 0..2 are the little-endian Frame Control word; bit 3 (`0x0008`)
/// indicates an encrypted payload.
/// Source: <https://home-is-where-you-hang-your-hack.github.io/ble_monitor/MiBeacon_protocol>
fn decode_xiaomi_mibeacon(data: &[u8]) -> BleDecode {
    if data.len() < 4 {
        return BleDecode::Unknown;
    }
    let frame_ctrl = u16::from_le_bytes([data[0], data[1]]);
    if (frame_ctrl & 0x0008) != 0 {
        BleDecode::Encrypted(XIAOMI_ENCRYPTED_MSG)
    } else {
        BleDecode::Unknown
    }
}

/// Unpacks the 24-bit big-endian temperature + humidity word shared by
/// Govee H5072 / H5075 (`0xEC88`) and H5100–H5105 / H5174 / H5177 (`0x0001`).
///
/// Bit 23 = negative temperature sign; `mag / 1000` in 0.1 °C; `mag % 1000` in 0.1 % RH.
fn decode_govee_packed_24(b0: u8, b1: u8, b2: u8) -> (Option<f32>, Option<f32>) {
    let packed = ((b0 as u32) << 16) | ((b1 as u32) << 8) | (b2 as u32);
    let negative = (packed & 0x80_0000) != 0;
    let mag = packed & 0x7F_FFFF;
    let temp_abs = (mag / 1000) as f32 / 10.0;
    let temp_raw = if negative { -temp_abs } else { temp_abs };
    let rh_raw = (mag % 1000) as f32 / 10.0;
    (valid_temp_c(temp_raw), valid_rh(rh_raw))
}

/// Govee manufacturer data under company ID `0xEC88`:
/// - **H5075 / H5072** (6 bytes): `byte[0]` header, `bytes[1..4]` 24-bit BE packed
///   temp/humidity, `byte[4]` battery %, `byte[5]` trailing.
/// - **H5074** (7 bytes): `byte[0]` header, `bytes[1..3]` `i16` LE temp
///   (0.01 °C), `bytes[3..5]` `u16` LE humidity (0.01 %), `byte[5]` battery %,
///   `byte[6]` trailing.
///
/// Sources:
/// - <https://github.com/emericg/WatchFlower/blob/master/docs/govee-ble-api.md>
/// - <https://github.com/Bluetooth-Devices/govee-ble>
fn decode_govee_ec88(name: Option<&str>, data: &[u8]) -> BleDecode {
    match data.len() {
        6 => {
            let (temp_c, rh) = decode_govee_packed_24(data[1], data[2], data[3]);
            let battery_pct = valid_battery(data[4]);
            let model = match name {
                Some(n) if n.to_ascii_uppercase().contains("H5072") => "Govee H5072",
                _ => "Govee H5075",
            };
            finish_reading(model, temp_c, rh, battery_pct)
        }
        7 => {
            let temp_raw = i16::from_le_bytes([data[1], data[2]]);
            let rh_raw = u16::from_le_bytes([data[3], data[4]]);
            let temp_c = valid_temp_c(temp_raw as f32 * 0.01);
            let rh = valid_rh(rh_raw as f32 * 0.01);
            let battery_pct = valid_battery(data[5]);
            finish_reading("Govee H5074", temp_c, rh, battery_pct)
        }
        _ => BleDecode::Unknown,
    }
}

/// Govee H5100–H5105 / H5174 / H5177 manufacturer data under company ID `0x0001`
/// (6 or 8 bytes): `bytes[0..2]` = `0x01 0x01`, `bytes[2..5]` = 24-bit BE packed
/// temp/humidity, `byte[5]` = battery % in bits `6..=0` (bit 7 = sensor error).
///
/// Because `0x0001` is Nokia's Bluetooth SIG company ID, we require a matching
/// Govee device name so non-Govee adverts are never misread.
///
/// Sources:
/// - <https://github.com/emericg/WatchFlower/blob/master/docs/govee-ble-api.md>
/// - <https://github.com/Bluetooth-Devices/govee-ble>
fn decode_govee_0001(name: Option<&str>, data: &[u8]) -> BleDecode {
    if (data.len() != 6 && data.len() != 8) || data[0] != 0x01 || data[1] != 0x01 {
        return BleDecode::Unknown;
    }
    let Some(raw_name) = name else {
        return BleDecode::Unknown;
    };
    let upper = raw_name.to_ascii_uppercase();
    let model = if upper.contains("H5100") {
        "Govee H5100"
    } else if upper.contains("H5101") {
        "Govee H5101"
    } else if upper.contains("H5102") {
        "Govee H5102"
    } else if upper.contains("H5104") {
        "Govee H5104"
    } else if upper.contains("H5105") {
        "Govee H5105"
    } else if upper.contains("H5174") {
        "Govee H5174"
    } else if upper.contains("H5177") {
        "Govee H5177"
    } else {
        return BleDecode::Unknown;
    };
    // Bit 7 of byte 5 signals a sensor error on H51xx models.
    if (data[5] & 0x80) != 0 {
        return BleDecode::Unknown;
    }
    let (temp_c, rh) = decode_govee_packed_24(data[2], data[3], data[4]);
    let battery_pct = valid_battery(data[5] & 0x7F);
    finish_reading(model, temp_c, rh, battery_pct)
}

/// Govee H5179 manufacturer data under company ID `0x8801` (9 bytes):
/// `bytes[0..4]` header, `bytes[4..6]` `i16` LE temp (0.01 °C),
/// `bytes[6..8]` `u16` LE humidity (0.01 %), `byte[8]` battery %.
///
/// Source: <https://github.com/emericg/WatchFlower/blob/master/docs/govee-ble-api.md>
fn decode_govee_h5179(data: &[u8]) -> BleDecode {
    if data.len() != 9 {
        return BleDecode::Unknown;
    }
    let temp_raw = i16::from_le_bytes([data[4], data[5]]);
    let rh_raw = u16::from_le_bytes([data[6], data[7]]);
    let temp_c = valid_temp_c(temp_raw as f32 * 0.01);
    let rh = valid_rh(rh_raw as f32 * 0.01);
    let battery_pct = valid_battery(data[8]);
    finish_reading("Govee H5179", temp_c, rh, battery_pct)
}

/// SwitchBot Meter / Meter Plus / Outdoor Meter decoder.
///
/// Sources:
/// - <https://github.com/OpenWonderLabs/SwitchBotAPI-BLE/blob/latest/devicetypes/meter.md>
/// - <https://github.com/emericg/WatchFlower/blob/master/docs/switchbot-ble-api.md>
///
/// Service Data (`0xFD3D`):
/// - `byte[0]`: bit 7 = encrypted; bits 6..=0 = model (`'T'`/`'t'` Meter,
///   `'i'`/`'I'` Meter Plus, `'w'` Outdoor Meter).
/// - `byte[2]`: bits 6..=0 = battery % (0..=100).
/// - `bytes[3..6]` (older Meter / Meter Plus firmware, when len >= 6):
///   `byte[3] & 0x0F` = tenths (0..=9), `byte[4]` bit 7 = positive flag
///   (`1` positive, `0` negative) + bits 6..=0 = integer °C,
///   `byte[5] & 0x7F` = humidity % (0..=99).
///
/// Manufacturer Data (`0x0969`, newer firmware & Outdoor Meter, len >= 11):
/// - `bytes[0..6]`: device MAC/ID; `bytes[6..8]`: status/sequence;
/// - `bytes[8..11]`: same 3-byte temp/humidity encoding as `0xFD3D` `bytes[3..6]`.
///   Per the SwitchBot BLE API, manufacturer data takes precedence over service
///   data for temperature and humidity when both are present.
fn decode_switchbot(
    name: Option<&str>,
    svc: Option<&[u8]>,
    mfg: Option<&[u8]>,
) -> BleDecode {
    let mut model: Option<&'static str> = None;
    let mut battery_pct: Option<u8> = None;
    let mut svc_th: Option<(Option<f32>, Option<f32>)> = None;

    if let Some(s) = svc {
        if s.len() < 3 {
            return BleDecode::Unknown;
        }
        if (s[0] & 0x80) != 0 {
            return BleDecode::Encrypted(SWITCHBOT_ENCRYPTED_MSG);
        }
        let detected = match s[0] & 0x7F {
            0x54 | 0x74 => "SwitchBot Meter",
            0x69 | 0x49 => "SwitchBot Meter Plus",
            0x77 => "SwitchBot Outdoor Meter",
            _ => return BleDecode::Unknown,
        };
        model = Some(detected);
        battery_pct = valid_battery(s[2] & 0x7F);
        // Older Meter / Meter Plus packets include temp & humidity in bytes 3..6.
        if s.len() >= 6 && detected != "SwitchBot Outdoor Meter" {
            svc_th = Some(decode_switchbot_th(s[3], s[4], s[5]));
        }
    }

    // Prefer manufacturer data (0x0969) for temp/humidity when present.
    let mfg_th = mfg.and_then(|m| {
        if svc.is_some() {
            (m.len() >= 11).then(|| decode_switchbot_th(m[8], m[9], m[10]))
        } else {
            // Without 0xFD3D, only accept the exact 12-byte meter payload.
            (m.len() == 12).then(|| decode_switchbot_th(m[8], m[9], m[10]))
        }
    });

    let (temp_c, rh) = match (mfg_th, svc_th) {
        (Some((mt, mh)), Some((st, sh))) => (mt.or(st), mh.or(sh)),
        (Some(th), None) => th,
        (None, Some(th)) => th,
        (None, None) => return BleDecode::Unknown,
    };

    let resolved_model = model.unwrap_or_else(|| match name {
        Some(n) if n.contains("Outdoor") => "SwitchBot Outdoor Meter",
        Some(n) if n.contains("Plus") => "SwitchBot Meter Plus",
        _ => "SwitchBot Meter",
    });

    finish_reading(resolved_model, temp_c, rh, battery_pct)
}

fn decode_switchbot_th(b_frac: u8, b_int: u8, b_hum: u8) -> (Option<f32>, Option<f32>) {
    let tenths = b_frac & 0x0F;
    let temp_c = if tenths <= 9 {
        let int_part = (b_int & 0x7F) as f32;
        let magnitude = int_part + (tenths as f32) * 0.1;
        let signed = if (b_int & 0x80) != 0 {
            magnitude
        } else {
            -magnitude
        };
        valid_temp_c(signed)
    } else {
        None
    };

    let hum = b_hum & 0x7F;
    let rh = if hum <= 99 {
        valid_rh(hum as f32)
    } else {
        None
    };

    (temp_c, rh)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approx_eq(a: Option<f32>, b: f32) -> bool {
        match a {
            Some(v) => (v - b).abs() < 0.015,
            None => false,
        }
    }

    // -------------------------------------------------------------------------
    // BTHome v2 (0xFCD2)
    // -------------------------------------------------------------------------

    #[test]
    fn bthome_v2_official_spec_vector() {
        // Official example from https://bthome.io/format/
        // 0x40 (v2, unencrypted), 0x02 C409 (25.00 °C), 0x03 BF13 (50.55 % RH)
        let payload = [0x40, 0x02, 0xC4, 0x09, 0x03, 0xBF, 0x13];
        match decode(Some("DIY-sensor"), &[(0xFCD2, &payload)], &[]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "BTHome v2");
                assert!(approx_eq(r.temp_c, 25.00), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 50.55), "{:?}", r.rh);
                assert_eq!(r.battery_pct, None);
            }
            other => panic!("expected Reading, got {other:?}"),
        }
    }

    #[test]
    fn bthome_v2_pvvx_full_packet_with_packet_id_battery_voltage_negative_temp() {
        // Hand-built from BTHome v2 spec:
        // 0x40 (v2, unencrypted)
        // 0x00 0x09 (packet id = 9, skipped)
        // 0x01 0x61 (battery = 97%)
        // 0x02 0xB8 0xFB (temperature = -1096 * 0.01 = -10.96 °C)
        // 0x03 0x98 0x08 (humidity = 2200 * 0.01 = 22.00 %)
        // 0x0C 0x02 0x0C (voltage = 3.074 V, skipped)
        let neg_temp = (-1096_i16).to_le_bytes();
        let hum = 2200_u16.to_le_bytes();
        let payload = [
            0x40,
            0x00,
            0x09,
            0x01,
            0x61,
            0x02,
            neg_temp[0],
            neg_temp[1],
            0x03,
            hum[0],
            hum[1],
            0x0C,
            0x02,
            0x0C,
        ];
        match decode(Some("ATC_A4C138"), &[(0xFCD2, &payload)], &[]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "BTHome v2");
                assert!(approx_eq(r.temp_c, -10.96), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 22.00), "{:?}", r.rh);
                assert_eq!(r.battery_pct, Some(97));
            }
            other => panic!("expected Reading, got {other:?}"),
        }
    }

    #[test]
    fn bthome_v2_alt_temp_and_humidity_ids() {
        // Official examples from https://bthome.io/format/:
        // 0x2E 0x23 (35% RH), 0x45 0x11 0x01 (27.3 °C)
        let payload = [0x40, 0x2E, 0x23, 0x45, 0x11, 0x01];
        match decode(None, &[(0xFCD2, &payload)], &[]) {
            BleDecode::Reading(r) => {
                assert!(approx_eq(r.temp_c, 27.3), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 35.0), "{:?}", r.rh);
            }
            other => panic!("expected Reading, got {other:?}"),
        }
    }

    #[test]
    fn bthome_v2_encrypted_flag() {
        // 0x41 = version 2 + encryption bit 0 set.
        let payload = [0x41, 0x02, 0xC4, 0x09, 0x03, 0xBF, 0x13];
        assert!(matches!(
            decode(None, &[(0xFCD2, &payload)], &[]),
            BleDecode::Encrypted(_)
        ));
    }

    #[test]
    fn bthome_v2_out_of_range_and_malformed() {
        // Empty payload
        assert_eq!(decode(None, &[(0xFCD2, &[])], &[]), BleDecode::Unknown);
        // Wrong version (v1 = 0x20)
        assert_eq!(
            decode(None, &[(0xFCD2, &[0x20, 0x02, 0xC4, 0x09])], &[]),
            BleDecode::Unknown
        );
        // Truncated temperature
        assert_eq!(
            decode(None, &[(0xFCD2, &[0x40, 0x02, 0xC4])], &[]),
            BleDecode::Unknown
        );
        // Out-of-range temperature (+200.00 °C) and humidity (150.00 %)
        let hot = 20000_i16.to_le_bytes();
        let wet = 15000_u16.to_le_bytes();
        assert_eq!(
            decode(
                None,
                &[(0xFCD2, &[0x40, 0x02, hot[0], hot[1], 0x03, wet[0], wet[1]])],
                &[]
            ),
            BleDecode::Unknown
        );
    }

    // -------------------------------------------------------------------------
    // pvvx custom (0x181A, 15 bytes) & ATC1441 (0x181A, 13 bytes)
    // -------------------------------------------------------------------------

    #[test]
    fn pvvx_custom_positive_and_negative() {
        // Hand-built from pvvx ATC_MiThermometer README (adv_custom_t, 15 bytes):
        // MAC[6], temp i16 LE (0.01 °C), rh u16 LE (0.01 %), batt_mv u16 LE, batt %, cnt, flags
        let t = 2345_i16.to_le_bytes(); // 23.45 °C
        let h = 4812_u16.to_le_bytes(); // 48.12 %
        let mv = 2985_u16.to_le_bytes();
        let payload = [
            0x38, 0xC1, 0xA4, 0x11, 0x22, 0x33, t[0], t[1], h[0], h[1], mv[0], mv[1], 88, 12, 0,
        ];
        match decode(Some("ATC_332211"), &[(0x181A, &payload)], &[]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "pvvx");
                assert!(approx_eq(r.temp_c, 23.45), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 48.12), "{:?}", r.rh);
                assert_eq!(r.battery_pct, Some(88));
            }
            other => panic!("expected Reading, got {other:?}"),
        }

        // Negative temperature: -12.34 °C
        let t_neg = (-1234_i16).to_le_bytes();
        let payload_neg = [
            0x38, 0xC1, 0xA4, 0x11, 0x22, 0x33, t_neg[0], t_neg[1], h[0], h[1], mv[0], mv[1], 100,
            13, 0,
        ];
        match decode(None, &[(0x181A, &payload_neg)], &[]) {
            BleDecode::Reading(r) => {
                assert!(approx_eq(r.temp_c, -12.34), "{:?}", r.temp_c);
                assert_eq!(r.battery_pct, Some(100));
            }
            other => panic!("expected Reading, got {other:?}"),
        }
    }

    #[test]
    fn atc1441_positive_and_negative() {
        // Hand-built from atc1441 / pvvx README (13 bytes, big-endian):
        // MAC[6], temp i16 BE (0.1 °C), rh u8 (%), batt %, batt_mv u16 BE, cnt
        let t = 217_i16.to_be_bytes(); // 21.7 °C
        let payload = [
            0xA4, 0xC1, 0x38, 0x11, 0x22, 0x33, t[0], t[1], 39, 75, 0x0B, 0x9A, 0x05,
        ];
        match decode(None, &[(0x181A, &payload)], &[]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "ATC1441");
                assert!(approx_eq(r.temp_c, 21.7), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 39.0), "{:?}", r.rh);
                assert_eq!(r.battery_pct, Some(75));
            }
            other => panic!("expected Reading, got {other:?}"),
        }

        // Negative temperature: -5.4 °C
        let t_neg = (-54_i16).to_be_bytes();
        let payload_neg = [
            0xA4, 0xC1, 0x38, 0x11, 0x22, 0x33, t_neg[0], t_neg[1], 60, 50, 0x0B, 0x00, 0x06,
        ];
        match decode(None, &[(0x181A, &payload_neg)], &[]) {
            BleDecode::Reading(r) => {
                assert!(approx_eq(r.temp_c, -5.4), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 60.0), "{:?}", r.rh);
            }
            other => panic!("expected Reading, got {other:?}"),
        }
    }

    #[test]
    fn env_sensing_181a_short_and_out_of_range() {
        assert_eq!(decode(None, &[(0x181A, &[0u8; 5])], &[]), BleDecode::Unknown);
        assert_eq!(decode(None, &[(0x181A, &[0u8; 14])], &[]), BleDecode::Unknown);
        // Out-of-range temp (+150.0 °C) and rh (120%) in ATC1441
        let hot = 1500_i16.to_be_bytes();
        let bad = [0, 0, 0, 0, 0, 0, hot[0], hot[1], 120, 150, 0, 0, 0];
        assert_eq!(decode(None, &[(0x181A, &bad)], &[]), BleDecode::Unknown);
    }

    // -------------------------------------------------------------------------
    // Stock Xiaomi MiBeacon (0xFE95)
    // -------------------------------------------------------------------------

    #[test]
    fn xiaomi_mibeacon_encrypted_detected() {
        // Real stock LYWSD03MMC encrypted MiBeacon payload (after 0xFE95 UUID):
        // frame_ctrl = 0x5858 (bit 3 = 1 -> encrypted), product_id = 0x055B (LYWSD03MMC)
        let payload = [
            0x58, 0x58, 0x5B, 0x05, 0x41, 0x2F, 0xCF, 0xFF, 0x38, 0xC1, 0xA4, 0x5A, 0x3E, 0xEF,
            0xF4, 0x1A, 0x01, 0x00, 0x00, 0x9F, 0xE3, 0xBD, 0xE7,
        ];
        assert_eq!(
            decode(Some("LYWSD03MMC"), &[(0xFE95, &payload)], &[]),
            BleDecode::Encrypted(XIAOMI_ENCRYPTED_MSG)
        );
    }

    #[test]
    fn xiaomi_mibeacon_unencrypted_or_short_is_unknown() {
        // Unencrypted MiBeacon frame_ctrl = 0x2050 (bit 3 = 0)
        let unenc = [0x50, 0x20, 0xAA, 0x01, 0x00];
        assert_eq!(decode(None, &[(0xFE95, &unenc)], &[]), BleDecode::Unknown);
        // Too short
        assert_eq!(decode(None, &[(0xFE95, &[0x58, 0x58])], &[]), BleDecode::Unknown);
    }

    // -------------------------------------------------------------------------
    // Govee H5075 / H5074 / H5179
    // -------------------------------------------------------------------------

    #[test]
    fn govee_h5075_positive_and_negative() {
        // Packed 24-bit BE value from WatchFlower docs: 0x03BEEA = 245482 -> 24.5 °C, 48.2 %
        let payload = [0x00, 0x03, 0xBE, 0xEA, 0x50, 0x00];
        match decode(Some("GVH5075_1234"), &[], &[(0xEC88, &payload)]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "Govee H5075");
                assert!(approx_eq(r.temp_c, 24.5), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 48.2), "{:?}", r.rh);
                assert_eq!(r.battery_pct, Some(80));
            }
            other => panic!("expected Reading, got {other:?}"),
        }

        // Negative temperature: -5.2 °C, 48.2 % -> mag = 52482 = 0x00CD02, with bit 23 set = 0x80CD02
        let payload_neg = [0x00, 0x80, 0xCD, 0x02, 0x64, 0x00];
        match decode(None, &[], &[(0xEC88, &payload_neg)]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "Govee H5075");
                assert!(approx_eq(r.temp_c, -5.2), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 48.2), "{:?}", r.rh);
                assert_eq!(r.battery_pct, Some(100));
            }
            other => panic!("expected Reading, got {other:?}"),
        }
    }

    #[test]
    fn govee_h5074_documented_and_negative() {
        // Captured H5074 packet: 00 2F09 (23.51 °C) 4117 (59.53 %) 64 (100%) 02
        let payload = [0x00, 0x2F, 0x09, 0x41, 0x17, 0x64, 0x02];
        match decode(Some("Govee_H5074_C0A6"), &[], &[(0xEC88, &payload)]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "Govee H5074");
                assert!(approx_eq(r.temp_c, 23.51), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 59.53), "{:?}", r.rh);
                assert_eq!(r.battery_pct, Some(100));
            }
            other => panic!("expected Reading, got {other:?}"),
        }

        // Negative temperature: -8.75 °C
        let t_neg = (-875_i16).to_le_bytes();
        let h = 3000_u16.to_le_bytes();
        let payload_neg = [0x00, t_neg[0], t_neg[1], h[0], h[1], 42, 0x02];
        match decode(None, &[], &[(0xEC88, &payload_neg)]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "Govee H5074");
                assert!(approx_eq(r.temp_c, -8.75), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 30.00), "{:?}", r.rh);
                assert_eq!(r.battery_pct, Some(42));
            }
            other => panic!("expected Reading, got {other:?}"),
        }
    }

    #[test]
    fn govee_h5179_positive_and_negative() {
        // Hand-built from documented H5179 layout (9 bytes after 0x8801):
        // header[4], temp i16 LE (0.01 °C), rh u16 LE (0.01 %), battery u8
        let t = 2215_i16.to_le_bytes(); // 22.15 °C
        let h = 4450_u16.to_le_bytes(); // 44.50 %
        let payload = [0x00, 0x01, 0x01, 0x01, t[0], t[1], h[0], h[1], 95];
        match decode(Some("Govee_H5179_ABCD"), &[], &[(0x8801, &payload)]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "Govee H5179");
                assert!(approx_eq(r.temp_c, 22.15), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 44.50), "{:?}", r.rh);
                assert_eq!(r.battery_pct, Some(95));
            }
            other => panic!("expected Reading, got {other:?}"),
        }

        // Negative temperature: -15.05 °C
        let t_neg = (-1505_i16).to_le_bytes();
        let payload_neg = [0x00, 0x01, 0x01, 0x01, t_neg[0], t_neg[1], h[0], h[1], 60];
        match decode(None, &[], &[(0x8801, &payload_neg)]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "Govee H5179");
                assert!(approx_eq(r.temp_c, -15.05), "{:?}", r.temp_c);
                assert_eq!(r.battery_pct, Some(60));
            }
            other => panic!("expected Reading, got {other:?}"),
        }
    }

    #[test]
    fn govee_short_and_out_of_range() {
        assert_eq!(decode(None, &[], &[(0xEC88, &[0x00, 0x01])]), BleDecode::Unknown);
        assert_eq!(decode(None, &[], &[(0x8801, &[0u8; 8])]), BleDecode::Unknown);
        // Out-of-range H5075 (temp = 200.0 °C, rh = 0.0 -> only rh valid? No, make both invalid:
        // mag = 2_000_000 -> temp = 200.0 °C (invalid), rh = 0.0 (valid); let's test H5179 both invalid)
        let hot = 15000_i16.to_le_bytes();
        let wet = 12000_u16.to_le_bytes();
        let bad = [0, 0, 0, 0, hot[0], hot[1], wet[0], wet[1], 200];
        assert_eq!(decode(None, &[], &[(0x8801, &bad)]), BleDecode::Unknown);
    }

    #[test]
    fn govee_h5072_and_h51xx_documented_models() {
        // H5072 shares the 6-byte 0xEC88 packed layout with H5075.
        let h5072_payload = [0x00, 0x03, 0xBE, 0xEA, 0x5A, 0x00];
        match decode(Some("GVH5072_4321"), &[], &[(0xEC88, &h5072_payload)]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "Govee H5072");
                assert!(approx_eq(r.temp_c, 24.5), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 48.2), "{:?}", r.rh);
                assert_eq!(r.battery_pct, Some(90));
            }
            other => panic!("expected Reading, got {other:?}"),
        }

        // Documented WatchFlower example for H5102 (company ID 0x0001, 6 bytes):
        // Device name GVH5102_C1B9, data 01 01 03 BE EA 32 -> 24.5 °C, 48.2 % RH, 50 % battery.
        let h5102_payload = [0x01, 0x01, 0x03, 0xBE, 0xEA, 0x32];
        match decode(Some("GVH5102_C1B9"), &[], &[(0x0001, &h5102_payload)]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "Govee H5102");
                assert!(approx_eq(r.temp_c, 24.5), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 48.2), "{:?}", r.rh);
                assert_eq!(r.battery_pct, Some(50));
            }
            other => panic!("expected Reading, got {other:?}"),
        }

        // 8-byte 0x0001 variant with negative temperature (-5.2 °C, 48.2 %, 85% battery) on H5174.
        let h5174_payload = [0x01, 0x01, 0x80, 0xCD, 0x02, 0x55, 0x00, 0x00];
        match decode(Some("GVH5174_9988"), &[], &[(0x0001, &h5174_payload)]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "Govee H5174");
                assert!(approx_eq(r.temp_c, -5.2), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 48.2), "{:?}", r.rh);
                assert_eq!(r.battery_pct, Some(85));
            }
            other => panic!("expected Reading, got {other:?}"),
        }

        // H5100, H5101, H5104, H5105, H5177 all map to their respective model labels.
        for (dev_name, expected) in [
            ("GVH5100_0001", "Govee H5100"),
            ("GVH5101_0002", "Govee H5101"),
            ("GVH5104_0003", "Govee H5104"),
            ("GVH5105_0004", "Govee H5105"),
            ("GVH5177_0005", "Govee H5177"),
        ] {
            match decode(Some(dev_name), &[], &[(0x0001, &h5102_payload)]) {
                BleDecode::Reading(r) => assert_eq!(r.model, expected),
                other => panic!("expected {expected}, got {other:?}"),
            }
        }

        // Sensor-error bit (bit 7 of byte 5) must be rejected.
        let err_payload = [0x01, 0x01, 0x03, 0xBE, 0xEA, 0xB2];
        assert_eq!(
            decode(Some("GVH5102_C1B9"), &[], &[(0x0001, &err_payload)]),
            BleDecode::Unknown
        );

        // Non-Govee device under company ID 0x0001 must not be mis-decoded.
        assert_eq!(
            decode(Some("Nokia_Beacon"), &[], &[(0x0001, &h5102_payload)]),
            BleDecode::Unknown
        );
        assert_eq!(
            decode(None, &[], &[(0x0001, &h5102_payload)]),
            BleDecode::Unknown
        );
    }

    // -------------------------------------------------------------------------
    // SwitchBot Meter / Meter Plus / Outdoor Meter (0xFD3D + 0x0969)
    // -------------------------------------------------------------------------

    #[test]
    fn switchbot_meter_service_data_documented_example() {
        // Documented example from WatchFlower / SwitchBotAPI-BLE:
        // 0x54 ('T', Meter, not encrypted), 0x00, 0xE4 (battery 100%),
        // 0x07 (tenths = 7), 0x99 (positive + 25 -> 25.7 °C), 0x2A (42% RH)
        let svc = [0x54, 0x00, 0xE4, 0x07, 0x99, 0x2A];
        match decode(None, &[(0xFD3D, &svc)], &[]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "SwitchBot Meter");
                assert!(approx_eq(r.temp_c, 25.7), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 42.0), "{:?}", r.rh);
                assert_eq!(r.battery_pct, Some(100));
            }
            other => panic!("expected Reading, got {other:?}"),
        }
    }

    #[test]
    fn switchbot_meter_plus_negative_temperature() {
        // Hand-built from SwitchBotAPI-BLE spec:
        // 0x69 ('i', Meter Plus), 0x00, 0x50 (80% batt),
        // 0x04 (0.4), 0x0C (bit 7 = 0 -> negative, 12 -> -12.4 °C), 0xB7 (bit 7 = °F flag, 55% RH)
        let svc = [0x69, 0x00, 0x50, 0x04, 0x0C, 0xB7];
        match decode(None, &[(0xFD3D, &svc)], &[]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "SwitchBot Meter Plus");
                assert!(approx_eq(r.temp_c, -12.4), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 55.0), "{:?}", r.rh);
                assert_eq!(r.battery_pct, Some(80));
            }
            other => panic!("expected Reading, got {other:?}"),
        }
    }

    #[test]
    fn switchbot_outdoor_meter_combined_svc_and_mfg() {
        // Service data (0xFD3D): 0x77 ('w', Outdoor Meter), 0x00, 0x64 (100% battery)
        // Manufacturer data (0x0969): MAC[6], 0x60, 0x0E, 0x03 (.3), 0x92 (+18 °C), 0xB0 (48% RH), 0x00
        let svc = [0x77, 0x00, 0x64];
        let mfg = [
            0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF, 0x60, 0x0E, 0x03, 0x92, 0xB0, 0x00,
        ];
        match decode(None, &[(0xFD3D, &svc)], &[(0x0969, &mfg)]) {
            BleDecode::Reading(r) => {
                assert_eq!(r.model, "SwitchBot Outdoor Meter");
                assert!(approx_eq(r.temp_c, 18.3), "{:?}", r.temp_c);
                assert!(approx_eq(r.rh, 48.0), "{:?}", r.rh);
                assert_eq!(r.battery_pct, Some(100));
            }
            other => panic!("expected Reading, got {other:?}"),
        }
    }

    #[test]
    fn switchbot_encrypted_non_meter_and_garbled() {
        // Encrypted flag (bit 7 = 1 on byte 0)
        assert_eq!(
            decode(None, &[(0xFD3D, &[0xD4, 0x00, 0x64, 0x00, 0x90, 0x30])], &[]),
            BleDecode::Encrypted(SWITCHBOT_ENCRYPTED_MSG)
        );
        // Non-meter SwitchBot device ('H' = 0x48 = Bot) must not decode 0x0969 as meter
        let mfg = [
            0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF, 0x60, 0x0E, 0x03, 0x92, 0xB0, 0x00,
        ];
        assert_eq!(
            decode(None, &[(0xFD3D, &[0x48, 0x00, 0x64])], &[(0x0969, &mfg)]),
            BleDecode::Unknown
        );
        // Invalid tenths nibble (0x0F > 9) and invalid humidity (0x7F = 127 > 99)
        assert_eq!(
            decode(None, &[(0xFD3D, &[0x54, 0x00, 0x64, 0x0F, 0x90, 0x7F])], &[]),
            BleDecode::Unknown
        );
        // Too short
        assert_eq!(decode(None, &[(0xFD3D, &[0x54, 0x00])], &[]), BleDecode::Unknown);
        assert_eq!(decode(None, &[], &[(0x0969, &[0u8; 5])]), BleDecode::Unknown);
    }

    #[test]
    fn unknown_and_empty_inputs_never_panic() {
        assert_eq!(decode(None, &[], &[]), BleDecode::Unknown);
        assert_eq!(
            decode(Some("Random"), &[(0x1234, &[0xFF; 20])], &[(0x004C, &[0x02, 0x15])]),
            BleDecode::Unknown
        );
    }

    // -------------------------------------------------------------------------
    // Stable cross-computer keys
    // -------------------------------------------------------------------------

    #[test]
    fn stable_key_govee_name_variants() {
        let h5074 = stable_key(Some("Govee_H5074_a072"), &[], &[]).unwrap();
        assert_eq!(h5074.id, "ble:govee:H5074:A072");
        assert_eq!(h5074.short_id, "A072");

        let h5075 = stable_key(Some("GVH5075_1234"), &[], &[]).unwrap();
        assert_eq!(h5075.id, "ble:govee:H5075:1234");
        assert_eq!(h5075.short_id, "1234");

        let h5102 = stable_key(Some("GVH5102_c1b9"), &[], &[]).unwrap();
        assert_eq!(h5102.id, "ble:govee:H5102:C1B9");
        assert_eq!(h5102.short_id, "C1B9");

        let h5179 = stable_key(Some("Govee_H5179_ABCD"), &[], &[]).unwrap();
        assert_eq!(h5179.id, "ble:govee:H5179:ABCD");
        assert_eq!(h5179.short_id, "ABCD");

        // Invalid suffix (non-hex or wrong length) returns None.
        assert_eq!(stable_key(Some("Govee_H5074_ZZZZ"), &[], &[]), None);
        assert_eq!(stable_key(Some("Govee_H5074_A0"), &[], &[]), None);
    }

    #[test]
    fn stable_key_xiaomi_pvvx_and_atc1441_mac() {
        // pvvx 15-byte custom: MAC reversed in bytes 0..6 -> A4:C1:38:33:22:11
        let pvvx = [
            0x11, 0x22, 0x33, 0x38, 0xC1, 0xA4, 0x29, 0x09, 0xCC, 0x12, 0xA9, 0x0B, 88, 12, 0,
        ];
        let id = stable_key(Some("ATC_332211"), &[(0x181A, &pvvx)], &[]).unwrap();
        assert_eq!(id.id, "ble:mac:A4:C1:38:33:22:11");
        assert_eq!(id.short_id, "332211");

        // ATC1441 13-byte: MAC big-endian in bytes 0..6 -> A4:C1:38:11:22:33
        let atc = [
            0xA4, 0xC1, 0x38, 0x11, 0x22, 0x33, 0x00, 0xD9, 39, 75, 0x0B, 0x9A, 0x05,
        ];
        let id2 = stable_key(None, &[(0x181A, &atc)], &[]).unwrap();
        assert_eq!(id2.id, "ble:mac:A4:C1:38:11:22:33");
        assert_eq!(id2.short_id, "112233");

        // All-zero MAC is rejected.
        let zeros = [0u8; 13];
        assert_eq!(stable_key(None, &[(0x181A, &zeros)], &[]), None);
    }

    #[test]
    fn stable_key_unknown_returns_none_and_short_id_helper_works() {
        let bthome = [0x40, 0x02, 0xC4, 0x09, 0x03, 0xBF, 0x13];
        assert_eq!(stable_key(Some("DIY-sensor"), &[(0xFCD2, &bthome)], &[]), None);

        assert_eq!(short_id_from_key("ble:govee:H5074:A072").as_deref(), Some("A072"));
        assert_eq!(short_id_from_key("ble:mac:A4:C1:38:11:22:33").as_deref(), Some("112233"));
        assert_eq!(short_id_from_key("ble:11111111-2222-3333-4444-555555555555"), None);
    }

    #[test]
    fn model_rated_c_known_and_unknown() {
        assert_eq!(model_rated_c("Govee H5074"), Some([-20.0, 60.0]));
        assert_eq!(model_rated_c("h5074"), Some([-20.0, 60.0]));
        assert_eq!(model_rated_c("Unknown Sensor"), None);
    }
}
