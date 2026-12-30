//! Mixed filaments: OrcaSlicer (2.5.0 and newer) and Bambu Studio (2.5.3 and
//! newer) keep a mix as one more filament slot in the project's settings,
//! after the real ones, with the filaments it's made of and their shares.
//! Objects and painted faces use its number like any other filament's.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::project::Slot;

/// A mixed filament in a project.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Mix {
    /// Its filament number in the project (from 1).
    pub number: usize,
    /// The filament numbers it's made of (from 1).
    pub components: Vec<usize>,
    /// Each one's share, adding up to 1.
    pub shares: Vec<f64>,
    /// The shares change with height.
    pub gradient: bool,
}

/// A mix to keep in the new project, in the order they follow its real filaments.
#[derive(Clone, Debug, Deserialize)]
pub struct KeepMix {
    /// Its number in the original project.
    pub from: usize,
    /// Its blended color from the new filaments.
    pub color: String,
}

/// A kept mix as the new project has it.
#[derive(Clone, Debug)]
pub struct Placed {
    components: Vec<usize>,
    shares: Vec<f64>,
    gradient: bool,
    range: String,
    curve: String,
    per_part: bool,
    color: String,
}

fn at(cfg: &Map<String, Value>, key: &str, i: usize) -> String {
    match cfg.get(key).and_then(Value::as_array).and_then(|a| a.get(i)) {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Bool(b)) => (if *b { "1" } else { "0" }).into(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn on(cfg: &Map<String, Value>, key: &str, i: usize) -> bool {
    matches!(at(cfg, key, i).as_str(), "1" | "true")
}

/// The mixes a project defines. One that isn't set up right (a deleted
/// filament, a mix of a mix) is left out, as the slicer won't print it.
pub fn mixes(cfg: &Map<String, Value>) -> Vec<Mix> {
    let n = cfg.get("filament_is_mixed").and_then(Value::as_array).map_or(0, Vec::len);
    (0..n)
        .filter(|&i| on(cfg, "filament_is_mixed", i))
        .filter_map(|i| {
            let components: Vec<usize> = at(cfg, "filament_mixed_components", i).split(',').map(|c| c.trim().parse().unwrap_or(0)).collect();
            if components.len() < 2 || components.iter().any(|&c| c == 0 || c > n || on(cfg, "filament_is_mixed", c - 1)) {
                return None;
            }
            // Like the slicer: shares it can't read are equal ones.
            let mut shares: Vec<f64> = at(cfg, "filament_mixed_sublayer_ratios", i).split(',').filter_map(|r| r.trim().parse().ok()).filter(|r: &f64| r.is_finite() && *r > 0.0).collect();
            if shares.len() != components.len() {
                shares = vec![1.0; components.len()];
            }
            let sum: f64 = shares.iter().sum();
            shares.iter_mut().for_each(|s| *s /= sum);
            Some(Mix { number: i + 1, components, shares, gradient: on(cfg, "filament_mixed_gradient", i) })
        })
        .collect()
}

/// Where the kept mixes go: `old` is the original project's settings, `remap`
/// the new number of each of its filaments, and `slots` how many real
/// filaments the new project has. The first mix is number `slots + 1`.
pub fn place(old: &Map<String, Value>, remap: &[usize], slots: usize, keep: &[KeepMix]) -> Result<Vec<Placed>, String> {
    let all = mixes(old);
    keep.iter()
        .enumerate()
        .map(|(k, want)| {
            let wrong = || format!("Mixed filament {} can't be moved to the new project.", want.from);
            let mix = all.iter().find(|m| m.number == want.from).ok_or_else(wrong)?;
            if remap.get(mix.number - 1) != Some(&(slots + k + 1)) {
                return Err(wrong());
            }
            // Two of its filaments going to one slot share that slot.
            let mut components: Vec<usize> = Vec::new();
            let mut shares: Vec<f64> = Vec::new();
            for (c, share) in mix.components.iter().zip(&mix.shares) {
                let to = *remap.get(c - 1).filter(|n| (1..=slots).contains(*n)).ok_or_else(wrong)?;
                match components.iter().position(|x| *x == to) {
                    Some(i) => shares[i] += share,
                    None => {
                        components.push(to);
                        shares.push(*share);
                    }
                }
            }
            if components.len() < 2 {
                return Err(wrong());
            }
            let i = mix.number - 1;
            let gradient = mix.gradient && components.len() == mix.components.len();
            let text = |key: &str| if gradient { at(old, key, i) } else { String::new() };
            Ok(Placed {
                components,
                shares,
                gradient,
                range: text("filament_mixed_gradient_range"),
                curve: text("filament_mixed_gradient_curve"),
                per_part: gradient && on(old, "filament_mixed_gradient_per_part", i),
                color: want.color.clone(),
            })
        })
        .collect()
}

/// The highest filament number a slicer reads, mixes included. OrcaSlicer (up
/// to 2.5.5) and Bambu Studio before 2.9 stop at 32; Bambu Studio 2.9 holds 64
/// mixes on top of 32 filaments.
pub fn most_filaments(slicer: &str, version: &str) -> usize {
    let mut v = version.split('.').map(|x| x.parse::<u32>().unwrap_or(0));
    let v = (v.next().unwrap_or(0), v.next().unwrap_or(0));
    if slicer == "bambu-studio" && v >= (2, 9) { 96 } else { 32 }
}

/// A filament slot for each mix, with the preset of the first filament in it:
/// the slicer needs an entry per number, and prints with the real ones'.
pub fn add_slots(slots: &mut Vec<Slot>, placed: &[Placed]) {
    for p in placed {
        if let Some(preset) = p.components.first().and_then(|c| slots.get(c - 1)).map(|s| s.preset.clone()) {
            slots.push(Slot { preset, color: p.color.clone() });
        }
    }
}

/// Writes the mixes into the new project's settings, after its `slots` real filaments.
pub fn write(config: &mut Map<String, Value>, slots: usize, placed: &[Placed]) {
    if placed.is_empty() {
        return;
    }
    let flag = |b: bool| (if b { "1" } else { "0" }).to_string();
    let mut list = |key: &str, real: &str, of: &dyn Fn(&Placed) -> String| {
        let all = std::iter::repeat_n(real.to_string(), slots).chain(placed.iter().map(of)).map(Value::String).collect();
        config.insert(key.into(), Value::Array(all));
    };
    list("filament_is_mixed", "0", &|_| flag(true));
    list("filament_mixed_components", "", &|p| p.components.iter().map(usize::to_string).collect::<Vec<_>>().join(","));
    list("filament_mixed_sublayer_ratios", "", &|p| p.shares.iter().map(|s| format!("{s:.4}")).collect::<Vec<_>>().join(","));
    list("filament_mixed_gradient", "0", &|p| flag(p.gradient));
    list("filament_mixed_gradient_range", "", &|p| p.range.clone());
    list("filament_mixed_gradient_curve", "", &|p| p.curve.clone());
    list("filament_mixed_gradient_per_part", "0", &|p| flag(p.per_part));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::{project_config, Preset};
    use serde_json::json;

    fn m(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    fn project() -> Map<String, Value> {
        m(json!({
            "filament_is_mixed": ["0", "0", "0", "1", "1", "1"],
            "filament_mixed_components": ["", "", "", "1,3", "1,2,3", "1,4"],
            "filament_mixed_sublayer_ratios": ["", "", "", "0.7000,0.3000", "0.5,0.25,0.25", ""],
            "filament_mixed_gradient": ["0", "0", "0", "1", "0", "0"],
            "filament_mixed_gradient_range": ["", "", "", "0.9000,0.1000", "", ""],
            "filament_mixed_gradient_curve": ["", "", "", "0,0.15|1,0.85", "", ""],
        }))
    }

    fn keep(from: usize) -> KeepMix {
        KeepMix { from, color: "#123456".into() }
    }

    #[test]
    fn knows_how_many_filaments_each_slicer_reads() {
        assert_eq!(most_filaments("orcaslicer", "2.5.5"), 32);
        assert_eq!(most_filaments("bambu-studio", "02.08.04.61"), 32);
        assert_eq!(most_filaments("bambu-studio", "02.09.02.62"), 96);
        assert_eq!(most_filaments("bambu-studio", ""), 32);
    }

    #[test]
    fn reads_the_mixes_that_work() {
        let got = mixes(&project());
        assert_eq!(got.len(), 2, "a mix of a mix is left out");
        assert_eq!(got[0], Mix { number: 4, components: vec![1, 3], shares: vec![0.7, 0.3], gradient: true });
        assert_eq!(got[1].shares, vec![0.5, 0.25, 0.25]);
        assert!(mixes(&m(json!({ "filament_colour": ["#FFFFFF"] }))).is_empty());
        // Shares the slicer can't read are equal, and a filament that's gone breaks the mix.
        let odd = m(json!({ "filament_is_mixed": ["0", "0", "1", "1"], "filament_mixed_components": ["", "", "1,2", "0,2"], "filament_mixed_sublayer_ratios": ["", "", "0.7", ""] }));
        assert_eq!(mixes(&odd), vec![Mix { number: 3, components: vec![1, 2], shares: vec![0.5, 0.5], gradient: false }]);
    }

    #[test]
    fn a_mix_follows_its_filaments() {
        // Filaments 1, 2, 3 go to slots 4, 2, 1 of a four-slot printer.
        let remap = [4, 2, 1, 5, 6, 1];
        let placed = place(&project(), &remap, 4, &[keep(4), keep(5)]).unwrap();
        let filament = |n: &str| Slot { preset: Preset { name: n.into(), settings: m(json!({ "filament_type": ["PLA"], "nozzle_temperature": [n] })), ..Default::default() }, color: "#000000".into() };
        let mut slots = vec![filament("a"), filament("b"), filament("c"), filament("d")];
        add_slots(&mut slots, &placed);
        let mut c = project_config(&Preset::default(), &Preset::default(), &slots);
        write(&mut c, 4, &placed);
        assert_eq!(c["filament_is_mixed"], json!(["0", "0", "0", "0", "1", "1"]));
        assert_eq!(c["filament_mixed_components"], json!(["", "", "", "", "4,1", "4,2,1"]));
        assert_eq!(c["filament_mixed_sublayer_ratios"][4], "0.7000,0.3000");
        assert_eq!((&c["filament_mixed_gradient"][4], &c["filament_mixed_gradient_range"][4], &c["filament_mixed_gradient_curve"][4]), (&json!("1"), &json!("0.9000,0.1000"), &json!("0,0.15|1,0.85")));
        // Every per-filament setting has an entry for each mix: its first filament's.
        assert_eq!(c["nozzle_temperature"], json!(["a", "b", "c", "d", "d", "d"]));
        assert_eq!(c["filament_colour"][5], "#123456");
        assert_eq!(c["filament_self_index"].as_array().unwrap().len(), 6);
        // What was written reads back the same.
        assert_eq!(mixes(&c)[0], Mix { number: 5, components: vec![4, 1], shares: vec![0.7, 0.3], gradient: true });
    }

    #[test]
    fn filaments_sharing_a_slot_share_the_mix() {
        // 1 and 3 both go to slot 1: the three-way mix becomes 75/25.
        let placed = place(&project(), &[1, 2, 1, 1, 3, 1], 2, &[keep(5)]).unwrap();
        assert_eq!((placed[0].components.clone(), placed[0].shares.clone()), (vec![1, 2], vec![0.75, 0.25]));
        // The 1 + 3 mix would be a single filament, so it can't be kept as a mix.
        assert!(place(&project(), &[1, 2, 1, 3, 1, 1], 2, &[keep(4)]).is_err());
        // Numbers that don't line up would paint with the wrong filament.
        assert!(place(&project(), &[1, 2, 3, 5, 1, 1], 3, &[keep(4)]).is_err());
        assert!(place(&project(), &[1, 2, 9, 4, 1, 1], 3, &[keep(4)]).is_err());
    }

    /// What OrcaSlicer 2.5.4 wrote for a cube in a mix of filaments 3 and 1.
    #[test]
    fn a_sliced_mix_counts_its_own_filaments() {
        let cfg = r##"<config><plate><metadata key="index" value="1"/>
    <filament id="1" tray_info_idx="OFDSrzZ8" type="PLA" color="#FFFF00" used_m="1.47" used_g="4.40" group_id="0"/>
    <filament id="3" tray_info_idx="OFDSrzZ8" type="PLA" color="#0086D6" used_m="0.79" used_g="2.36" group_id="0"/>
    <mixed_filament id="4" type="PLA" color="#7AE92B" components="3,1"/>
  </plate></config>"##;
        let z = crate::project::zip_store(&[("Metadata/slice_info.config", cfg.as_bytes()), ("Metadata/plate_1.gcode", b"G1 X0\n")]);
        let used: Vec<_> = crate::sliced::read_sliced("a.gcode.3mf", &z).unwrap().filaments.iter().map(|f| (f.index, f.grams)).collect();
        assert_eq!(used, [(0, Some(4.40)), (2, Some(2.36))], "the spools are charged, not the mix");
    }

    #[test]
    fn a_project_without_mixes_is_left_alone() {
        let mut c = m(json!({ "filament_colour": ["#FFFFFF"] }));
        write(&mut c, 1, &[]);
        assert_eq!(c.len(), 1);
    }
}
