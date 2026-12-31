//! Spreading loose parts across build plates for a printer's bed.
//!
//! Pure layout math: no files, no slicer knowledge. Biggest parts go first
//! using deterministic shelf packing; parts can turn 90° around Z when that
//! helps; later parts reuse earlier plates that still have room; each plate's
//! group is centered on its bed. Parts too big or too tall for the bed each
//! get a plate of their own, centered, and are reported in `oversize`.

use serde::{Deserialize, Serialize};

/// Margin kept clear around the edge of the bed (mm).
pub const MARGIN: f64 = 5.0;
/// Gap kept between parts on the same plate (mm).
pub const GAP: f64 = 8.0;
/// Maximum number of plates slicers support.
pub const MAX_PLATES: usize = 36;

const EPS: f64 = 1e-6;

/// A printer's build volume in millimetres.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Bed {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

/// Where one copy lands on its build plate.
#[derive(Debug, Clone, PartialEq)]
pub struct Placement {
    /// Index in the input `sizes` slice.
    pub index: usize,
    /// 0-based plate index.
    pub plate: usize,
    /// Center of the part on its plate's bed (mm, 0..bed.x).
    pub x: f64,
    /// Center of the part on its plate's bed (mm, 0..bed.y).
    pub y: f64,
    /// True when the part was turned 90° around Z.
    pub turned_90: bool,
    /// True when the part didn't fit on the bed and got a plate of its own.
    pub oversize: bool,
}

/// The full plate layout for a set of parts.
#[derive(Debug, Clone, PartialEq)]
pub struct Arranged {
    pub plates: usize,
    /// One placement per input item, in the same order as `sizes`.
    pub placements: Vec<Placement>,
    /// Input indices of items that didn't fit on the bed.
    pub oversize: Vec<usize>,
}

struct Shelf {
    y: f64,
    h: f64,
    used_x: f64,
}

struct LocalItem {
    index: usize,
    cx: f64,
    cy: f64,
    w: f64,
    d: f64,
    turned_90: bool,
}

struct Plate {
    shelves: Vec<Shelf>,
    used_y: f64,
    items: Vec<LocalItem>,
    solo: bool,
    oversize: bool,
}

impl Plate {
    fn new() -> Self {
        Self {
            shelves: Vec::new(),
            used_y: 0.0,
            items: Vec::new(),
            solo: false,
            oversize: false,
        }
    }

    fn solo(index: usize, w: f64, d: f64, turned_90: bool, oversize: bool) -> Self {
        Self {
            shelves: Vec::new(),
            used_y: 0.0,
            items: vec![LocalItem {
                index,
                cx: 0.0,
                cy: 0.0,
                w,
                d,
                turned_90,
            }],
            solo: true,
            oversize,
        }
    }

    /// Tries to place an item on an existing shelf or a new shelf of this plate.
    fn try_place(&mut self, index: usize, w: f64, d: f64, usable_w: f64, usable_d: f64) -> bool {
        if self.solo {
            return false;
        }
        let mut orientations: Vec<(f64, f64, bool)> = Vec::with_capacity(2);
        if w <= usable_w + EPS && d <= usable_d + EPS {
            orientations.push((w, d, false));
        }
        if (w - d).abs() > EPS && d <= usable_w + EPS && w <= usable_d + EPS {
            orientations.push((d, w, true));
        }
        if orientations.is_empty() {
            return false;
        }

        // 1. Try existing shelves first (prefer unrotated if both fit on the same shelf).
        for shelf in &mut self.shelves {
            let next_x = shelf.used_x + GAP;
            for &(ow, od, turned) in &orientations {
                if next_x + ow <= usable_w + EPS && od <= shelf.h + EPS {
                    self.items.push(LocalItem {
                        index,
                        cx: next_x + ow / 2.0,
                        cy: shelf.y + od / 2.0,
                        w: ow,
                        d: od,
                        turned_90: turned,
                    });
                    shelf.used_x = next_x + ow;
                    return true;
                }
            }
        }

        // 2. Otherwise start a new shelf (pick the orientation with the smaller depth
        //    so more Y stays free for later shelves; tie-break unrotated).
        let next_y = if self.shelves.is_empty() {
            0.0
        } else {
            self.used_y + GAP
        };
        let mut best: Option<(f64, f64, bool)> = None;
        for &(ow, od, turned) in &orientations {
            if ow <= usable_w + EPS && next_y + od <= usable_d + EPS {
                match best {
                    None => best = Some((ow, od, turned)),
                    Some((_, bd, _)) if od + EPS < bd => best = Some((ow, od, turned)),
                    _ => {}
                }
            }
        }
        if let Some((ow, od, turned)) = best {
            self.shelves.push(Shelf {
                y: next_y,
                h: od,
                used_x: ow,
            });
            self.used_y = next_y + od;
            self.items.push(LocalItem {
                index,
                cx: ow / 2.0,
                cy: next_y + od / 2.0,
                w: ow,
                d: od,
                turned_90: turned,
            });
            return true;
        }

        false
    }
}

/// Whether a part fits the whole bed by itself, and if it has to be turned 90° for that.
fn fits_alone(w: f64, d: f64, bed: Bed, round: bool) -> Option<bool> {
    if round {
        return (w.hypot(d) <= bed.x.min(bed.y) + EPS).then_some(false);
    }
    let fits = |w: f64, d: f64| w <= bed.x + EPS && d <= bed.y + EPS;
    if fits(w, d) {
        Some(false)
    } else {
        fits(d, w).then_some(true)
    }
}

/// Arranges copies with bounding-box sizes `[x, y, z]` across build plates.
///
/// When `round` is true (delta printer), multiple parts are packed inside the
/// inscribed square of the usable circle, while a single part alone only needs
/// its diagonal to fit inside the usable circle.
pub fn arrange(sizes: &[[f64; 3]], bed: Bed, round: bool) -> Result<Arranged, String> {
    if sizes.is_empty() {
        return Ok(Arranged {
            plates: 0,
            placements: Vec::new(),
            oversize: Vec::new(),
        });
    }
    if !(bed.x > 0.0 && bed.y > 0.0 && bed.z > 0.0) {
        return Err("Bed size must be positive.".into());
    }

    let usable_diam = (bed.x.min(bed.y) - 2.0 * MARGIN).max(0.0);
    let (usable_w, usable_d) = if round {
        let side = usable_diam / std::f64::consts::SQRT_2;
        (side, side)
    } else {
        (
            (bed.x - 2.0 * MARGIN).max(0.0),
            (bed.y - 2.0 * MARGIN).max(0.0),
        )
    };

    // Biggest first, deterministic tie-breakers.
    let mut order: Vec<usize> = (0..sizes.len()).collect();
    order.sort_by(|&a, &b| {
        let (sa, sb) = (sizes[a], sizes[b]);
        let area_a = sa[0] * sa[1];
        let area_b = sb[0] * sb[1];
        area_b
            .total_cmp(&area_a)
            .then_with(|| sb[0].max(sb[1]).total_cmp(&sa[0].max(sa[1])))
            .then_with(|| sb[2].total_cmp(&sa[2]))
            .then_with(|| a.cmp(&b))
    });

    let mut plates: Vec<Plate> = Vec::new();
    let mut oversize_indices: Vec<usize> = Vec::new();

    for idx in order {
        let [w, d, h] = sizes[idx];
        let fits_z = h <= bed.z + EPS;
        let fits_pack = fits_z
            && ((w <= usable_w + EPS && d <= usable_d + EPS)
                || (d <= usable_w + EPS && w <= usable_d + EPS));

        if fits_pack {
            let mut placed = false;
            for plate in &mut plates {
                if plate.try_place(idx, w, d, usable_w, usable_d) {
                    placed = true;
                    break;
                }
            }
            if !placed {
                let mut plate = Plate::new();
                let ok = plate.try_place(idx, w, d, usable_w, usable_d);
                debug_assert!(ok);
                plates.push(plate);
            }
        } else if let Some(turned) = fits_alone(w, d, bed, round).filter(|_| fits_z) {
            // Fits when it has the bed to itself: the margin (or, on a round
            // bed, the square) only matters for parts that share a plate.
            let (ow, od) = if turned { (d, w) } else { (w, d) };
            plates.push(Plate::solo(idx, ow, od, turned, false));
        } else {
            // Too big or too tall: gets a plate of its own, centered.
            oversize_indices.push(idx);
            plates.push(Plate::solo(idx, w, d, false, true));
        }
    }

    if plates.len() > MAX_PLATES {
        return Err(format!(
            "These {} copies need {} plates, which is more than the {} plates a slicer can hold. Pick fewer parts or lower their counts.",
            sizes.len(),
            plates.len(),
            MAX_PLATES
        ));
    }

    // Center each plate's group on its bed.
    let mut placements: Vec<Option<Placement>> = vec![None; sizes.len()];
    for (pi, plate) in plates.iter().enumerate() {
        let (mut min_x, mut max_x) = (f64::MAX, f64::MIN);
        let (mut min_y, mut max_y) = (f64::MAX, f64::MIN);
        for it in &plate.items {
            min_x = min_x.min(it.cx - it.w / 2.0);
            max_x = max_x.max(it.cx + it.w / 2.0);
            min_y = min_y.min(it.cy - it.d / 2.0);
            max_y = max_y.max(it.cy + it.d / 2.0);
        }
        let shift_x = bed.x / 2.0 - (min_x + max_x) / 2.0;
        let shift_y = bed.y / 2.0 - (min_y + max_y) / 2.0;
        for it in &plate.items {
            placements[it.index] = Some(Placement {
                index: it.index,
                plate: pi,
                x: it.cx + shift_x,
                y: it.cy + shift_y,
                turned_90: it.turned_90,
                oversize: plate.oversize,
            });
        }
    }

    oversize_indices.sort_unstable();
    Ok(Arranged {
        plates: plates.len(),
        placements: placements.into_iter().map(|p| p.unwrap()).collect(),
        oversize: oversize_indices,
    })
}

/// Human-readable note for a part that doesn't fit on the target bed.
pub fn oversize_note(name: &str, size: [f64; 3], bed: Bed, printer: Option<&str>) -> String {
    let target = match printer.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => p.to_string(),
        None => format!(
            "a {} × {} × {} mm bed",
            bed.x.round() as i64,
            bed.y.round() as i64,
            bed.z.round() as i64
        ),
    };
    format!(
        "{} is {} × {} × {} mm and doesn't fit on {} as it is. Turn it, make it smaller or cut it in your slicer.",
        name,
        size[0].round() as i64,
        size[1].round() as i64,
        size[2].round() as i64,
        target
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const BED_256: Bed = Bed {
        x: 256.0,
        y: 256.0,
        z: 256.0,
    };

    #[test]
    fn three_large_parts_get_three_plates() {
        let sizes = [[200.0, 200.0, 40.0]; 3];
        let r = arrange(&sizes, BED_256, false).unwrap();
        assert_eq!(r.plates, 3);
        assert!(r.oversize.is_empty());
        let plates: std::collections::BTreeSet<usize> =
            r.placements.iter().map(|p| p.plate).collect();
        assert_eq!(plates.len(), 3);
        for p in &r.placements {
            assert!((p.x - 128.0).abs() < 1e-6);
            assert!((p.y - 128.0).abs() < 1e-6);
        }
    }

    #[test]
    fn three_medium_parts_fit_on_one_plate() {
        let sizes = [[100.0, 100.0, 20.0]; 3];
        let r = arrange(&sizes, BED_256, false).unwrap();
        assert_eq!(r.plates, 1);
        assert!(r.oversize.is_empty());
        assert_no_overlap_and_in_bounds(&sizes, &r, BED_256, false);
    }

    #[test]
    fn four_copies_of_one_part() {
        let sizes = [[110.0, 110.0, 30.0]; 4];
        let r = arrange(&sizes, BED_256, false).unwrap();
        // 110 + 8 + 110 = 228 <= 246 (256 - 10), so all 4 fit in a 2x2 on 1 plate.
        assert_eq!(r.plates, 1);
        assert_no_overlap_and_in_bounds(&sizes, &r, BED_256, false);
    }

    #[test]
    fn turns_ninety_degrees_when_that_makes_it_fit() {
        let bed = Bed {
            x: 220.0,
            y: 330.0,
            z: 250.0,
        };
        let sizes = [[300.0, 100.0, 40.0]];
        let r = arrange(&sizes, bed, false).unwrap();
        assert_eq!(r.plates, 1);
        assert!(r.oversize.is_empty());
        assert!(r.placements[0].turned_90);
        assert_no_overlap_and_in_bounds(&sizes, &r, bed, false);
    }

    #[test]
    fn a_part_nearly_as_big_as_the_bed_fits_alone() {
        let r = arrange(&[[250.0, 254.0, 20.0], [20.0, 20.0, 20.0]], BED_256, false).unwrap();
        assert_eq!((r.plates, r.oversize.len()), (2, 0));
        assert!((r.placements[0].x - 128.0).abs() < 1e-6);
        // 325 x 215 on a 220 x 330 bed has to be turned.
        let bed = Bed { x: 220.0, y: 330.0, z: 250.0 };
        let r = arrange(&[[325.0, 215.0, 20.0]], bed, false).unwrap();
        assert!(r.placements[0].turned_90 && !r.placements[0].oversize);
        assert_eq!(arrange(&[[257.0, 100.0, 20.0]], BED_256, false).unwrap().oversize, vec![0]);
    }

    #[test]
    fn too_big_gets_own_plate_and_note() {
        let sizes = [[320.0, 210.0, 90.0], [50.0, 50.0, 20.0]];
        let r = arrange(&sizes, BED_256, false).unwrap();
        assert_eq!(r.plates, 2);
        assert_eq!(r.oversize, vec![0]);
        assert!(r.placements[0].oversize);
        assert!(!r.placements[1].oversize);
        assert_ne!(r.placements[0].plate, r.placements[1].plate);
        assert!((r.placements[0].x - 128.0).abs() < 1e-6);
        assert!((r.placements[0].y - 128.0).abs() < 1e-6);
        let note = oversize_note("Body", sizes[0], BED_256, Some("Desk A1"));
        assert_eq!(
            note,
            "Body is 320 × 210 × 90 mm and doesn't fit on Desk A1 as it is. Turn it, make it smaller or cut it in your slicer."
        );
    }

    #[test]
    fn too_tall_gets_own_plate_and_is_oversize() {
        let sizes = [[80.0, 80.0, 280.0], [80.0, 80.0, 40.0]];
        let r = arrange(&sizes, BED_256, false).unwrap();
        assert_eq!(r.plates, 2);
        assert_eq!(r.oversize, vec![0]);
        assert!(r.placements[0].oversize);
        assert_ne!(r.placements[0].plate, r.placements[1].plate);
    }

    #[test]
    fn more_than_thirty_six_plates_errors_with_copy_count() {
        let sizes = [[200.0, 200.0, 20.0]; 37];
        let err = arrange(&sizes, BED_256, false).unwrap_err();
        assert!(err.contains("37"), "{err}");
        assert!(err.contains("36"), "{err}");
    }

    #[test]
    fn later_smaller_part_reuses_earlier_plate() {
        // Plate 0 gets 200x120; Plate 1 gets 200x120; a 40x40 part should fit on Plate 0.
        let sizes = [[200.0, 120.0, 20.0], [200.0, 120.0, 20.0], [40.0, 40.0, 20.0]];
        let r = arrange(&sizes, BED_256, false).unwrap();
        assert_eq!(r.plates, 2);
        assert_eq!(r.placements[2].plate, r.placements[0].plate);
        assert_no_overlap_and_in_bounds(&sizes, &r, BED_256, false);
    }

    #[test]
    fn delta_round_bed_inscribed_square_and_single_part_diagonal() {
        // Delta bed: diameter 260, usable diameter 250, inscribed square ~176.78.
        let bed = Bed {
            x: 260.0,
            y: 260.0,
            z: 300.0,
        };
        // Two 80x80 parts fit together inside the ~176.78 inscribed square (80+8+80 = 168).
        let multi = [[80.0, 80.0, 30.0]; 2];
        let r = arrange(&multi, bed, true).unwrap();
        assert_eq!(r.plates, 1);
        assert!(r.oversize.is_empty());
        assert_no_overlap_and_in_bounds(&multi, &r, bed, true);

        // A single 220x100 part has diagonal hypot(220, 100) = 241.66 <= 250,
        // so it fits alone on a round bed even though 220 > 176.78.
        let solo = [[220.0, 100.0, 30.0]];
        let r = arrange(&solo, bed, true).unwrap();
        assert_eq!(r.plates, 1);
        assert!(r.oversize.is_empty());
        assert!(!r.placements[0].oversize);
        assert_no_overlap_and_in_bounds(&solo, &r, bed, true);

        // A 220x140 part has diagonal hypot(220, 140) = 260.77 > 250, so it is oversize.
        let too_big = [[220.0, 140.0, 30.0]];
        let r = arrange(&too_big, bed, true).unwrap();
        assert_eq!(r.plates, 1);
        assert_eq!(r.oversize, vec![0]);
    }

    #[test]
    fn random_parts_never_overlap_and_stay_within_margin() {
        // Fixed-seed xorshift64 so the test is completely deterministic.
        let mut seed: u64 = 0x5EED_C0DE_1234_5678;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        let mut sizes = Vec::new();
        for _ in 0..40 {
            let w = 15.0 + (next() % 110) as f64;
            let d = 15.0 + (next() % 110) as f64;
            let h = 5.0 + (next() % 100) as f64;
            sizes.push([w, d, h]);
        }
        let r = arrange(&sizes, BED_256, false).unwrap();
        assert!(r.oversize.is_empty());
        assert!(r.plates >= 1 && r.plates <= MAX_PLATES);
        assert_no_overlap_and_in_bounds(&sizes, &r, BED_256, false);

        // Same random set on a delta bed.
        let delta = Bed {
            x: 260.0,
            y: 260.0,
            z: 300.0,
        };
        let r_delta = arrange(&sizes, delta, true).unwrap();
        assert!(r_delta.oversize.is_empty());
        assert_no_overlap_and_in_bounds(&sizes, &r_delta, delta, true);
    }

    fn assert_no_overlap_and_in_bounds(
        sizes: &[[f64; 3]],
        arranged: &Arranged,
        bed: Bed,
        round: bool,
    ) {
        let mut by_plate: std::collections::BTreeMap<usize, Vec<(f64, f64, f64, f64)>> =
            std::collections::BTreeMap::new();
        let radius = bed.x.min(bed.y) / 2.0 - MARGIN + 1e-4;
        let cx_bed = bed.x / 2.0;
        let cy_bed = bed.y / 2.0;

        for p in &arranged.placements {
            if p.oversize {
                continue;
            }
            let s = sizes[p.index];
            let (w, d) = if p.turned_90 { (s[1], s[0]) } else { (s[0], s[1]) };
            let x0 = p.x - w / 2.0;
            let x1 = p.x + w / 2.0;
            let y0 = p.y - d / 2.0;
            let y1 = p.y + d / 2.0;
            if round {
                for (cx, cy) in [(x0, y0), (x1, y0), (x0, y1), (x1, y1)] {
                    let dist = (cx - cx_bed).hypot(cy - cy_bed);
                    assert!(
                        dist <= radius,
                        "corner ({cx}, {cy}) outside round bed radius {radius} (dist {dist})"
                    );
                }
            } else {
                assert!(x0 >= MARGIN - 1e-4, "x0={x0} < MARGIN");
                assert!(x1 <= bed.x - MARGIN + 1e-4, "x1={x1} > bed.x-MARGIN");
                assert!(y0 >= MARGIN - 1e-4, "y0={y0} < MARGIN");
                assert!(y1 <= bed.y - MARGIN + 1e-4, "y1={y1} > bed.y-MARGIN");
            }
            by_plate.entry(p.plate).or_default().push((x0, y0, x1, y1));
        }

        for (plate, rects) in by_plate {
            for i in 0..rects.len() {
                for j in (i + 1)..rects.len() {
                    let (ax0, ay0, ax1, ay1) = rects[i];
                    let (bx0, by0, bx1, by1) = rects[j];
                    let separated_x = ax1 + GAP - 1e-4 <= bx0 || bx1 + GAP - 1e-4 <= ax0;
                    let separated_y = ay1 + GAP - 1e-4 <= by0 || by1 + GAP - 1e-4 <= ay0;
                    assert!(
                        separated_x || separated_y,
                        "plate {plate}: rects {i} {:?} and {j} {:?} overlap or violate GAP",
                        rects[i],
                        rects[j]
                    );
                }
            }
        }
    }
}
