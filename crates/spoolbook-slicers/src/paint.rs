//! Triangle-selector paint decoding and triangle splitting for `.3mf` projects
//! (`paint_color="..."` from Bambu Studio / OrcaSlicer and
//! `slic3rpe:mmu_segmentation="..."` from PrusaSlicer).
//!
//! Reference read: OrcaSlicer `OrcaSlicer/OrcaSlicer`,
//! `src/libslic3r/TriangleSelector.cpp` at commit
//! `4c3743fab7de3eacecc7e156db5b6d7fb6ffb031` (states `0..=32`), extended with
//! Bambu Studio 2.9 (`bambulab/BambuStudio` `v02.09.02.62` / `v02.09.02.65`)
//! multi-`F` continuation nibbles for mixed-color filaments past 32.
//!
//! ## Format & child-triangle ordering
//!
//! A paint string is a sequence of hexadecimal nibbles (4 bits each) representing
//! a recursive subdivision tree over one mesh triangle. Nibbles are consumed from
//! **right to left** (the last character in the string is the root node).
//!
//! - **Leaf node** (`code & 0b11 == 0`): the whole (sub-)triangle takes one color
//!   state (`0` = the part's own filament; `1..=MAX_PAINT_STATE` = 1-based filament slot):
//!   - `hi = code >> 2`: if `hi < 3`, the state is `hi` (`0`, `1`, or `2`).
//!   - If `hi == 3` (`0xC`), read zero or more `0xF` continuation nibbles
//!     followed by a terminating nibble `d < 0xF`; the state is
//!     `d + 15 * (# of 0xF nibbles) + 3` (`3..=17` for 0 `F`s, `18..=32` for 1 `F`,
//!     `33..=47` for 2 `F`s, and so on up to `MAX_PAINT_STATE`).
//!
//! - **Split node** (`sides = code & 0b11` in `1..=3`): the triangle is subdivided
//!   into `sides + 1` child triangles, using `special = if sides == 3 { 0 } else { code >> 2 }`
//!   as the starting vertex index (for 1- and 2-side splits, `code >> 2 == 3` is invalid).
//!   Rotating the triangle's vertices `[v0, v1, v2]` so that `p0 = v[special]`,
//!   `p1 = v[(special + 1) % 3]`, and `p2 = v[(special + 2) % 3]`:
//!   - **1-side split** (2 children): bisect the edge opposite `p0` at `m12 = mid(p1, p2)`.
//!     Child 0 is `[p0, p1, m12]` and child 1 is `[m12, p2, p0]`.
//!   - **2-side split** (3 children): bisect the two edges incident to `p0` at
//!     `m01 = mid(p0, p1)` and `m20 = mid(p2, p0)`. Child 0 is `[p0, m01, m20]`,
//!     child 1 is `[m01, p1, m20]`, and child 2 is `[p1, p2, m20]`.
//!   - **3-side split** (4 children, `special = 0`): bisect all three edges at
//!     `m01 = mid(p0, p1)`, `m12 = mid(p1, p2)`, `m20 = mid(p2, p0)`.
//!     Child 0 is `[p0, m01, m20]`, child 1 is `[m01, p1, m12]`,
//!     child 2 is `[m12, p2, m20]`, and child 3 is the center triangle `[m01, m12, m20]`.
//!
//!   In the serialized nibble stream, the children of a split node appear in
//!   **reverse child-index order** — child `sides` first, down to child `0` last —
//!   because the serializer emits children from highest index to lowest so the
//!   deserializer can reconstruct the tree in one right-to-left pass.

/// Maximum recursion depth allowed when subdividing a painted triangle.
/// Prevents damaged or adversarial paint strings from exhausting time or memory.
pub const MAX_PAINT_DEPTH: usize = 16;

/// Maximum valid filament color state (`u8::MAX`, 1-based filament slot).
/// Multi-`F` leaf encoding can express arbitrarily large numbers; capping at
/// `u8::MAX` matches our `u8` per-triangle color storage and bounds reading.
pub const MAX_PAINT_STATE: usize = u8::MAX as usize;

/// Maximum number of `0xF` continuation nibbles in a valid leaf state.
const MAX_EXT_F_RUN: usize = (MAX_PAINT_STATE - 3) / 15;

/// Triangle-count deltas per split depth `0..=MAX_PAINT_DEPTH`.
///
/// `deltas[0]` is the unsplit base triangle count (`1` per face). For each
/// split node at depth `d` (`d < MAX_PAINT_DEPTH`) with `sides` in `1..=3`
/// (`sides + 1` children), expanding it at level `d + 1` adds `sides` net
/// triangles (`deltas[d + 1] += sides`). The prefix sum `deltas[0..=L]` is the
/// exact triangle count when splitting stops at `max_depth = L`.
pub type LevelDeltas = [usize; MAX_PAINT_DEPTH + 1];

/// Result of choosing the deepest paint split level that fits a triangle budget.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PaintLevelPlan {
    /// Deepest split level (`0..=MAX_PAINT_DEPTH`) to expand.
    pub max_depth: usize,
    /// Exact triangle count produced by splitting at `max_depth` (before any
    /// base-mesh drop thinning).
    pub split_tris: usize,
    /// Triangle count returned: exact, or the most there will be when the base
    /// mesh itself is simplified (`drop_thinned`).
    pub final_tris: usize,
    /// True if paint splitting was coarsened below full detail.
    pub coarsened: bool,
    /// True if the unsplit base mesh itself exceeded `budget` and must be
    /// thinned by dropping triangles.
    pub drop_thinned: bool,
}

/// Chooses the deepest split level at which the mesh fits `budget`.
///
/// - If full paint splitting fits `budget`, returns `max_depth = MAX_PAINT_DEPTH`
///   with `coarsened = false` and `drop_thinned = false`.
/// - If the unsplit base mesh (`deltas[0]`) fits `budget` but full splitting
///   exceeds it, returns the deepest level `L` whose triangle count fits
///   `budget` (`coarsened = true`, `drop_thinned = false`), preserving 100% of
///   the mesh surface with no holes.
/// - Only if the unsplit base mesh itself exceeds `budget` does it set
///   `drop_thinned = true` (at `max_depth = 0`, keeping each original triangle's
///   majority painted color by area).
pub fn choose_paint_level(deltas: &LevelDeltas, budget: usize) -> PaintLevelPlan {
    let mut counts = [0usize; MAX_PAINT_DEPTH + 1];
    let mut running = 0usize;
    for (d, &delta) in deltas.iter().enumerate() {
        running = running.saturating_add(delta);
        counts[d] = running;
    }
    let base_tris = counts[0];
    let full_tris = counts[MAX_PAINT_DEPTH];

    if budget == 0 {
        return if base_tris == 0 {
            PaintLevelPlan {
                max_depth: MAX_PAINT_DEPTH,
                split_tris: 0,
                final_tris: 0,
                coarsened: false,
                drop_thinned: false,
            }
        } else {
            PaintLevelPlan {
                max_depth: 0,
                split_tris: base_tris,
                final_tris: 0,
                coarsened: full_tris > base_tris,
                drop_thinned: true,
            }
        };
    }

    if full_tris <= budget {
        return PaintLevelPlan {
            max_depth: MAX_PAINT_DEPTH,
            split_tris: full_tris,
            final_tris: full_tris,
            coarsened: false,
            drop_thinned: false,
        };
    }

    if base_tris <= budget {
        let mut best = 0usize;
        for (d, &c) in counts.iter().enumerate() {
            if c <= budget {
                best = d;
            } else {
                break;
            }
        }
        return PaintLevelPlan {
            max_depth: best,
            split_tris: counts[best],
            final_tris: counts[best],
            coarsened: true,
            drop_thinned: false,
        };
    }

    let step = base_tris.div_ceil(budget);
    PaintLevelPlan {
        max_depth: 0,
        split_tris: base_tris,
        final_tris: base_tris.div_ceil(step),
        coarsened: full_tris > base_tris,
        drop_thinned: true,
    }
}

/// Converts an ASCII hex byte into its 4-bit nibble value (`0..=15`).
#[inline]
pub fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Validates a split-node nibble (`code & 0b11` in `1..=3`).
/// For 1- and 2-side splits, the upper 2 bits name a vertex (`0`, `1`, or `2`),
/// so `3` is invalid; for a 3-side split, the upper 2 bits are ignored.
#[inline]
pub fn split_code_valid(code: u8) -> bool {
    let sides = code & 0b11;
    sides >= 1 && (sides == 3 || (code >> 2) != 3)
}

/// Decodes a leaf node's color state (`0..=MAX_PAINT_STATE`) given its first
/// nibble `code` (with `code & 0b11 == 0`) and a closure that pulls the next
/// nibble. Returns `None` if a multi-nibble state is truncated, has an
/// unterminated or over-long `0xF` run, or exceeds [`MAX_PAINT_STATE`].
#[inline]
pub fn decode_leaf_state<F>(code: u8, mut next_nibble: F) -> Option<usize>
where
    F: FnMut() -> Option<u8>,
{
    let hi = (code >> 2) as usize;
    if hi < 3 {
        return Some(hi);
    }
    let mut f_run = 0usize;
    loop {
        let n = next_nibble()?;
        if n == 0xF {
            f_run += 1;
            if f_run > MAX_EXT_F_RUN {
                return None;
            }
        } else {
            let state = n as usize + 15 * f_run + 3;
            return (state <= MAX_PAINT_STATE).then_some(state);
        }
    }
}

/// Appends the nibbles for a leaf color state (clamped to `0..=MAX_PAINT_STATE`)
/// in right-to-left stream order (the same order consumed by [`decode_leaf_state`]).
#[inline]
pub fn encode_leaf_state(state: usize, out: &mut Vec<u8>) {
    let s = state.min(MAX_PAINT_STATE);
    if s < 3 {
        out.push((s as u8) << 2);
        return;
    }
    out.push(0b1100);
    let mut rem = s - 3;
    while rem >= 15 {
        out.push(0xF);
        rem -= 15;
    }
    out.push(rem as u8);
}

struct NibbleReader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> NibbleReader<'a> {
    fn new(s: &'a str) -> Option<Self> {
        let bytes = s.as_bytes();
        if bytes.iter().all(|&b| hex_nibble(b).is_some()) {
            Some(Self {
                bytes,
                pos: bytes.len(),
            })
        } else {
            None
        }
    }

    #[inline]
    fn next(&mut self) -> Option<u8> {
        if self.pos == 0 {
            return None;
        }
        self.pos -= 1;
        hex_nibble(self.bytes[self.pos])
    }

    #[inline]
    fn is_empty(&self) -> bool {
        self.pos == 0
    }
}

#[inline]
fn mid(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        (a[0] + b[0]) * 0.5,
        (a[1] + b[1]) * 0.5,
        (a[2] + b[2]) * 0.5,
    ]
}

/// Consumes the children of a collapsed split node at `depth`, accumulating
/// each leaf's exact fractional area (`weight` starts at `1 << 32` at the
/// collapsed root, so even `MAX_PAINT_DEPTH = 16` levels of `1/4` splits stay
/// exact integers >= 1) into `area_by_color` (`0..=MAX_PAINT_STATE`, where `0`
/// counts as a color). Validates the entire subtree so damaged paint still
/// rolls back.
fn collapse_children(
    sides: u8,
    reader: &mut NibbleReader<'_>,
    depth: usize,
    weight: u64,
    area_by_color: &mut [u64; MAX_PAINT_STATE + 1],
) -> Result<(), ()> {
    match sides {
        1 => {
            // 1-side split: child 1 (area 1/2), child 0 (area 1/2).
            let half = weight >> 1;
            collapse_node(reader, depth + 1, half, area_by_color)?;
            collapse_node(reader, depth + 1, half, area_by_color)?;
        }
        2 => {
            // 2-side split serialized order: child 2 [p1, p2, m20] (area 1/2),
            // child 1 [m01, p1, m20] (area 1/4), child 0 [p0, m01, m20] (area 1/4).
            let half = weight >> 1;
            let quarter = weight >> 2;
            collapse_node(reader, depth + 1, half, area_by_color)?;
            collapse_node(reader, depth + 1, quarter, area_by_color)?;
            collapse_node(reader, depth + 1, quarter, area_by_color)?;
        }
        3 => {
            // 3-side split: all 4 children have area 1/4.
            let quarter = weight >> 2;
            for _ in 0..4 {
                collapse_node(reader, depth + 1, quarter, area_by_color)?;
            }
        }
        _ => return Err(()),
    }
    Ok(())
}

fn collapse_node(
    reader: &mut NibbleReader<'_>,
    depth: usize,
    weight: u64,
    area_by_color: &mut [u64; MAX_PAINT_STATE + 1],
) -> Result<(), ()> {
    let code = reader.next().ok_or(())?;
    let sides = code & 0b11;
    if sides == 0 {
        let state = decode_leaf_state(code, || reader.next()).ok_or(())?;
        area_by_color[state] += weight;
        return Ok(());
    }
    if !split_code_valid(code) || depth >= MAX_PAINT_DEPTH {
        return Err(());
    }
    collapse_children(sides, reader, depth, weight, area_by_color)
}

fn split_rec(
    verts: [[f32; 3]; 3],
    reader: &mut NibbleReader<'_>,
    depth: usize,
    max_depth: usize,
    out_tris: &mut Vec<[[f32; 3]; 3]>,
    out_colors: &mut Vec<u8>,
) -> Result<(), ()> {
    let code = reader.next().ok_or(())?;
    let sides = code & 0b11;
    if sides == 0 {
        let state = decode_leaf_state(code, || reader.next()).ok_or(())?;
        out_tris.push(verts);
        out_colors.push(state as u8);
        return Ok(());
    }
    if !split_code_valid(code) || depth >= MAX_PAINT_DEPTH {
        return Err(());
    }
    if depth >= max_depth {
        let mut area_by_color = [0u64; MAX_PAINT_STATE + 1];
        collapse_children(sides, reader, depth, 1u64 << 32, &mut area_by_color)?;
        let mut best_color = 0u8;
        let mut best_area = 0u64;
        for (c, &area) in area_by_color.iter().enumerate() {
            if area > best_area {
                best_area = area;
                best_color = c as u8;
            }
        }
        out_tris.push(verts);
        out_colors.push(best_color);
        return Ok(());
    }
    let special = if sides == 3 { 0 } else { (code >> 2) as usize };
    let p0 = verts[special];
    let p1 = verts[(special + 1) % 3];
    let p2 = verts[(special + 2) % 3];

    match sides {
        1 => {
            let m12 = mid(p1, p2);
            let children = [[p0, p1, m12], [m12, p2, p0]];
            // Children are serialized from highest index down to 0.
            for child in children.into_iter().rev() {
                split_rec(child, reader, depth + 1, max_depth, out_tris, out_colors)?;
            }
        }
        2 => {
            let m01 = mid(p0, p1);
            let m20 = mid(p2, p0);
            let children = [[p0, m01, m20], [m01, p1, m20], [p1, p2, m20]];
            for child in children.into_iter().rev() {
                split_rec(child, reader, depth + 1, max_depth, out_tris, out_colors)?;
            }
        }
        3 => {
            let m01 = mid(p0, p1);
            let m12 = mid(p1, p2);
            let m20 = mid(p2, p0);
            let children = [
                [p0, m01, m20],
                [m01, p1, m12],
                [m12, p2, m20],
                [m01, m12, m20],
            ];
            for child in children.into_iter().rev() {
                split_rec(child, reader, depth + 1, max_depth, out_tris, out_colors)?;
            }
        }
        _ => return Err(()),
    }
    Ok(())
}

/// Splits one triangle according to its `paint_color` / `slic3rpe:mmu_segmentation`
/// string up to `max_depth` (`0..=MAX_PAINT_DEPTH`), appending the resulting
/// triangles to `out_tris` and each triangle's 1-based color slot (`0` = part's
/// own filament) to `out_colors`.
///
/// Any split node at `depth >= max_depth` stays whole and takes the color
/// covering most of its area (`0` counts as a color). On empty, damaged,
/// truncated, or over-deep paint text, rolls back any partial output for this
/// face and emits the original triangle with color `0`.
pub fn split_triangle_max_depth(
    verts: [[f32; 3]; 3],
    paint: &str,
    max_depth: usize,
    out_tris: &mut Vec<[[f32; 3]; 3]>,
    out_colors: &mut Vec<u8>,
) {
    let trimmed = paint.trim();
    if trimmed.is_empty() {
        out_tris.push(verts);
        out_colors.push(0);
        return;
    }
    let Some(mut reader) = NibbleReader::new(trimmed) else {
        out_tris.push(verts);
        out_colors.push(0);
        return;
    };
    let cap = max_depth.min(MAX_PAINT_DEPTH);
    let start_len = out_tris.len();
    if split_rec(verts, &mut reader, 0, cap, out_tris, out_colors).is_ok() && reader.is_empty() {
        return;
    }
    out_tris.truncate(start_len);
    out_colors.truncate(start_len);
    out_tris.push(verts);
    out_colors.push(0);
}

/// Splits one triangle to full paint depth (`MAX_PAINT_DEPTH`).
pub fn split_triangle(
    verts: [[f32; 3]; 3],
    paint: &str,
    out_tris: &mut Vec<[[f32; 3]; 3]>,
    out_colors: &mut Vec<u8>,
) {
    split_triangle_max_depth(verts, paint, MAX_PAINT_DEPTH, out_tris, out_colors);
}

fn inspect_levels_rec(
    reader: &mut NibbleReader<'_>,
    depth: usize,
    face_deltas: &mut LevelDeltas,
    colors: &mut Vec<u8>,
) -> Result<(), ()> {
    let code = reader.next().ok_or(())?;
    let sides = code & 0b11;
    if sides == 0 {
        let state = decode_leaf_state(code, || reader.next()).ok_or(())?;
        if state > 0 {
            let c = state.min(u8::MAX as usize) as u8;
            if !colors.contains(&c) {
                colors.push(c);
            }
        }
        return Ok(());
    }
    if !split_code_valid(code) || depth >= MAX_PAINT_DEPTH {
        return Err(());
    }
    face_deltas[depth + 1] = face_deltas[depth + 1].saturating_add(sides as usize);
    for _ in 0..=(sides as usize) {
        inspect_levels_rec(reader, depth + 1, face_deltas, colors)?;
    }
    Ok(())
}

/// Counts per-depth triangle-count deltas for one painted face without building
/// geometry, adding them into `deltas`, and appends every valid non-zero leaf
/// color index to `used_colors` (even colors that may be coarsened out at
/// shallower depths). On empty or damaged paint text, records only the base
/// triangle (`deltas[0] += 1`) without modifying `used_colors`.
pub fn inspect_paint_levels(paint: &str, deltas: &mut LevelDeltas, used_colors: &mut Vec<u8>) {
    deltas[0] = deltas[0].saturating_add(1);
    let trimmed = paint.trim();
    if trimmed.is_empty() {
        return;
    }
    let Some(mut reader) = NibbleReader::new(trimmed) else {
        return;
    };
    let start_colors = used_colors.len();
    let mut face_deltas: LevelDeltas = [0; MAX_PAINT_DEPTH + 1];
    if inspect_levels_rec(&mut reader, 0, &mut face_deltas, used_colors).is_ok()
        && reader.is_empty()
    {
        for d in 1..=MAX_PAINT_DEPTH {
            deltas[d] = deltas[d].saturating_add(face_deltas[d]);
        }
    } else {
        used_colors.truncate(start_colors);
    }
}

/// Counts the full-depth post-split triangles for one painted face without
/// computing geometry, and appends any valid non-zero leaf color indices to
/// `used_colors`. Returns `1` (without modifying `used_colors`) on empty or
/// damaged paint text, matching [`split_triangle`].
pub fn inspect_paint(paint: &str, used_colors: &mut Vec<u8>) -> usize {
    let mut deltas: LevelDeltas = [0; MAX_PAINT_DEPTH + 1];
    inspect_paint_levels(paint, &mut deltas, used_colors);
    deltas.iter().fold(0usize, |acc, &d| acc.saturating_add(d))
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: [[f32; 3]; 3] = [[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [0.0, 10.0, 0.0]];

    fn run(paint: &str) -> (Vec<[[f32; 3]; 3]>, Vec<u8>) {
        let mut tris = Vec::new();
        let mut colors = Vec::new();
        split_triangle(BASE, paint, &mut tris, &mut colors);
        (tris, colors)
    }

    #[test]
    fn whole_triangle_painted_and_extended_states() {
        let (t, c) = run("4");
        assert_eq!(t, vec![BASE]);
        assert_eq!(c, vec![1]);

        let (t, c) = run("8");
        assert_eq!(t, vec![BASE]);
        assert_eq!(c, vec![2]);

        // State 3 ("0C"), state 4 ("1C"), state 17 ("EC"), state 18 ("0FC"), state 32 ("EFC").
        for (hex, want) in [("0C", 3), ("1C", 4), ("EC", 17), ("0FC", 18), ("EFC", 32)] {
            let (t, c) = run(hex);
            assert_eq!(t.len(), 1, "{hex}");
            assert_eq!(c, vec![want], "{hex}");
            let mut used = Vec::new();
            assert_eq!(inspect_paint(hex, &mut used), 1);
            assert_eq!(used, vec![want]);
        }
    }

    #[test]
    fn one_side_split_children_and_reverse_order() {
        // 1-side split with special_side = 0 -> code = 0b00_01 = '1'.
        // Stream (right to left): root='1', child 1 = state 2 ('8'), child 0 = state 1 ('4') -> "481".
        let (t, c) = run("481");
        assert_eq!(t.len(), 2);
        assert_eq!(c, vec![2, 1]);
        // First emitted is child 1 = [mid(p1,p2), p2, p0] = [[5,5,0], [0,10,0], [0,0,0]].
        assert_eq!(t[0], [[5.0, 5.0, 0.0], [0.0, 10.0, 0.0], [0.0, 0.0, 0.0]]);
        // Second emitted is child 0 = [p0, p1, mid(p1,p2)] = [[0,0,0], [10,0,0], [5,5,0]].
        assert_eq!(t[1], [[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [5.0, 5.0, 0.0]]);

        // special_side = 1 -> code = (1 << 2) | 1 = 0x5.
        let (t2, c2) = run("485");
        assert_eq!(t2.len(), 2);
        assert_eq!(c2, vec![2, 1]);
        // Rotated: p0 = v1 = [10,0,0], p1 = v2 = [0,10,0], p2 = v0 = [0,0,0], m12 = [0,5,0].
        assert_eq!(t2[0], [[0.0, 5.0, 0.0], [0.0, 0.0, 0.0], [10.0, 0.0, 0.0]]);
        assert_eq!(t2[1], [[10.0, 0.0, 0.0], [0.0, 10.0, 0.0], [0.0, 5.0, 0.0]]);
    }

    #[test]
    fn two_side_split_children() {
        // 2-side split with special_side = 0 -> code = 0b00_10 = '2'.
        // Stream (right to left): root='2', child 2 = state 3 ("0C"), child 1 = state 2 ('8'), child 0 = state 1 ('4')
        // -> string: "480C2".
        let (t, c) = run("480C2");
        assert_eq!(t.len(), 3);
        assert_eq!(c, vec![3, 2, 1]);
        // m01 = [5,0,0], m20 = [0,5,0].
        // child 2 = [p1, p2, m20], child 1 = [m01, p1, m20], child 0 = [p0, m01, m20].
        assert_eq!(t[0], [[10.0, 0.0, 0.0], [0.0, 10.0, 0.0], [0.0, 5.0, 0.0]]);
        assert_eq!(t[1], [[5.0, 0.0, 0.0], [10.0, 0.0, 0.0], [0.0, 5.0, 0.0]]);
        assert_eq!(t[2], [[0.0, 0.0, 0.0], [5.0, 0.0, 0.0], [0.0, 5.0, 0.0]]);
    }

    #[test]
    fn three_side_split_and_nested_splits() {
        // 3-side split (4 children): root='3', child 3=0 ('0'), child 2=1 ('4'), child 1=2 ('8'), child 0=4 ("1C")
        // right-to-left: '3', '0', '4', '8', 'C', '1' -> "1C8403".
        let (t, c) = run("1C8403");
        assert_eq!(t.len(), 4);
        assert_eq!(c, vec![0, 1, 2, 4]);
        // child 3 (center) = [m01, m12, m20] = [[5,0,0], [5,5,0], [0,5,0]].
        assert_eq!(t[0], [[5.0, 0.0, 0.0], [5.0, 5.0, 0.0], [0.0, 5.0, 0.0]]);

        // Nested split: 1-side split where child 1 is itself a 3-side split (4 leaves) and child 0 is a leaf (state 5 = "2C").
        // right-to-left: '1', '3', '4', '8', '4', '8', 'C', '2' -> "2C848431".
        let (tn, cn) = run("2C848431");
        assert_eq!(tn.len(), 5);
        assert_eq!(cn, vec![1, 2, 1, 2, 5]);
        let mut used = Vec::new();
        assert_eq!(inspect_paint("2C848431", &mut used), 5);
        assert_eq!(used, vec![1, 2, 5]);
    }

    #[test]
    fn damaged_text_falls_back_to_unpainted_without_error() {
        for bad in [
            "ZZZZ",     // non-hex
            "C",        // truncated extended leaf
            "FC",       // truncated 18..=32 leaf
            "D",        // invalid split code (sides=1, special=3)
            "E",        // invalid split code (sides=2, special=3)
            "41",       // truncated 1-side split (missing second child)
            "4441",     // trailing unconsumed nibble
        ] {
            let (t, c) = run(bad);
            assert_eq!(t, vec![BASE], "bad={bad}");
            assert_eq!(c, vec![0], "bad={bad}");
            let mut used = Vec::new();
            assert_eq!(inspect_paint(bad, &mut used), 1, "bad={bad}");
            assert!(used.is_empty(), "bad={bad} should not pollute used colors");
        }
    }

    #[test]
    fn depth_limit_protects_against_deep_chains() {
        // Chain of MAX_PAINT_DEPTH + 1 nested 1-side splits (exceeds limit).
        let mut deep = String::new();
        for _ in 0..=MAX_PAINT_DEPTH {
            deep.push('4');
        }
        deep.push('8');
        for _ in 0..=MAX_PAINT_DEPTH {
            deep.push('1');
        }
        let (t, c) = run(&deep);
        assert_eq!(t, vec![BASE]);
        assert_eq!(c, vec![0]);
        let mut used = Vec::new();
        assert_eq!(inspect_paint(&deep, &mut used), 1);
        assert!(used.is_empty());

        // Exactly MAX_PAINT_DEPTH nested 1-side splits succeeds (MAX_PAINT_DEPTH + 1 leaves).
        let mut ok_deep = String::new();
        for _ in 0..MAX_PAINT_DEPTH {
            ok_deep.push('4');
        }
        ok_deep.push('8');
        for _ in 0..MAX_PAINT_DEPTH {
            ok_deep.push('1');
        }
        let (t_ok, c_ok) = run(&ok_deep);
        assert_eq!(t_ok.len(), MAX_PAINT_DEPTH + 1);
        assert_eq!(c_ok.len(), MAX_PAINT_DEPTH + 1);
    }

    fn tri_area(t: [[f32; 3]; 3]) -> f64 {
        let ax = (t[1][0] - t[0][0]) as f64;
        let ay = (t[1][1] - t[0][1]) as f64;
        let az = (t[1][2] - t[0][2]) as f64;
        let bx = (t[2][0] - t[0][0]) as f64;
        let by = (t[2][1] - t[0][1]) as f64;
        let bz = (t[2][2] - t[0][2]) as f64;
        let cx = ay * bz - az * by;
        let cy = az * bx - ax * bz;
        let cz = ax * by - ay * bx;
        0.5 * (cx * cx + cy * cy + cz * cz).sqrt()
    }

    fn encode_full_3side(depth: usize, leaf_fn: &mut impl FnMut(usize) -> u8) -> String {
        fn build(
            depth: usize,
            idx: &mut usize,
            out: &mut Vec<u8>,
            leaf_fn: &mut impl FnMut(usize) -> u8,
        ) {
            if depth == 0 {
                let c = leaf_fn(*idx);
                *idx += 1;
                encode_leaf_state(c as usize, out);
                return;
            }
            out.push(3);
            for _ in 0..4 {
                build(depth - 1, idx, out, leaf_fn);
            }
        }
        let mut nibbles = Vec::new();
        let mut idx = 0usize;
        build(depth, &mut idx, &mut nibbles, leaf_fn);
        nibbles.reverse();
        nibbles
            .into_iter()
            .map(|n| char::from_digit(n as u32, 16).unwrap().to_ascii_uppercase())
            .collect()
    }

    #[test]
    fn coarsening_picks_majority_color_by_area_not_triangle_count_and_counts_zero() {
        // 2-side split (code '2'):
        // - child 2 (area 1/2): single leaf of color 3 ("0C")
        // - child 1 (area 1/4): 3-side split into 4 leaves of color 1 ("44443")
        // - child 0 (area 1/4): 3-side split into 4 leaves of color 2 ("88883")
        // By triangle count: color 1 has 4 tris, color 2 has 4 tris, color 3 has only 1 tri.
        // By area: color 3 has 1/2 > 1/4 = color 1 = color 2, so collapsing to depth 0 MUST pick color 3.
        let paint = "88883444430C2";
        let mut full_t = Vec::new();
        let mut full_c = Vec::new();
        split_triangle_max_depth(BASE, paint, MAX_PAINT_DEPTH, &mut full_t, &mut full_c);
        assert_eq!(full_t.len(), 9);
        assert_eq!(full_c, vec![3, 1, 1, 1, 1, 2, 2, 2, 2]);

        let mut coarse_t = Vec::new();
        let mut coarse_c = Vec::new();
        split_triangle_max_depth(BASE, paint, 0, &mut coarse_t, &mut coarse_c);
        assert_eq!(coarse_t, vec![BASE]);
        assert_eq!(coarse_c, vec![3]);

        // Same geometry, but child 2 (area 1/2) is unpainted (color 0):
        // 0 MUST count as a color and win over 4 tris of color 1 and 4 tris of color 2.
        let paint_zero = "888834444302";
        let mut z_t = Vec::new();
        let mut z_c = Vec::new();
        split_triangle_max_depth(BASE, paint_zero, 0, &mut z_t, &mut z_c);
        assert_eq!(z_t, vec![BASE]);
        assert_eq!(z_c, vec![0]);

        // Depth 1 expands the 2-side split into 3 children and collapses child 1 -> 1, child 0 -> 2.
        let mut d1_t = Vec::new();
        let mut d1_c = Vec::new();
        split_triangle_max_depth(BASE, paint, 1, &mut d1_t, &mut d1_c);
        assert_eq!(d1_t.len(), 3);
        assert_eq!(d1_c, vec![3, 1, 2]);

        // Total area is identical across depth 0, depth 1, and full depth.
        let a_base = tri_area(BASE);
        let a_d1: f64 = d1_t.iter().map(|&t| tri_area(t)).sum();
        let a_full: f64 = full_t.iter().map(|&t| tri_area(t)).sum();
        assert!((a_d1 - a_base).abs() < 1e-4);
        assert!((a_full - a_base).abs() < 1e-4);
    }

    #[test]
    fn single_face_over_16384_pieces_keeps_colors_and_matches_level_counts() {
        // Full 8-level 3-side split on a single face = 4^8 = 65,536 pieces (> 16,384).
        // First half get color 2, second half get color 1 (with 1 leaf color 5 so
        // color 2 has strictly more area: 32,768 vs 32,767 vs 1).
        let paint = encode_full_3side(8, &mut |i| {
            if i == 65_535 {
                5
            } else if i < 32_768 {
                2
            } else {
                1
            }
        });

        let mut deltas: LevelDeltas = [0; MAX_PAINT_DEPTH + 1];
        let mut used = Vec::new();
        inspect_paint_levels(&paint, &mut deltas, &mut used);
        used.sort_unstable();
        assert_eq!(used, vec![1, 2, 5]);

        // Prefix sum at every level d in 0..=8 equals 4^d and matches split_triangle_max_depth.
        for d in 0..=8 {
            let expected = 1usize << (2 * d);
            let plan = choose_paint_level(&deltas, expected);
            assert_eq!(plan.max_depth, if d == 8 { MAX_PAINT_DEPTH } else { d });
            assert_eq!(plan.final_tris, expected);
            assert_eq!(plan.coarsened, d < 8);
            assert!(!plan.drop_thinned);

            if d <= 5 {
                let mut t = Vec::new();
                let mut c = Vec::new();
                split_triangle_max_depth(BASE, &paint, plan.max_depth, &mut t, &mut c);
                assert_eq!(t.len(), expected);
                assert!(c.iter().any(|&x| x != 0), "face must never be unpainted at depth {d}");
            }
        }

        // Full depth (65,536 pieces) keeps all colors instead of failing at 16,384.
        let mut full_t = Vec::new();
        let mut full_c = Vec::new();
        split_triangle_max_depth(BASE, &paint, MAX_PAINT_DEPTH, &mut full_t, &mut full_c);
        assert_eq!(full_t.len(), 65_536);
        assert!(full_c.contains(&1));
        assert!(full_c.contains(&2));
        assert!(full_c.contains(&5));

        // Coarsening to depth 0 picks color 2 (area 32,768 / 65,536 > 32,767 / 65,536).
        let mut d0_t = Vec::new();
        let mut d0_c = Vec::new();
        split_triangle_max_depth(BASE, &paint, 0, &mut d0_t, &mut d0_c);
        assert_eq!(d0_t.len(), 1);
        assert_eq!(d0_c, vec![2]);
    }

    fn leaf_hex(state: usize) -> String {
        let mut nibs = Vec::new();
        encode_leaf_state(state, &mut nibs);
        nibs.reverse();
        nibs.into_iter()
            .map(|n| char::from_digit(n as u32, 16).unwrap().to_ascii_uppercase())
            .collect()
    }

    #[test]
    fn leaf_encode_decode_round_trip_and_exact_hex() {
        // Exact hex text at boundaries and past 32.
        for (state, want) in [
            (2, "8"),
            (3, "0C"),
            (17, "EC"),
            (18, "0FC"),
            (32, "EFC"),
            (33, "0FFC"),
            (37, "4FFC"),
            (47, "EFFC"),
            (48, "0FFFC"),
        ] {
            assert_eq!(leaf_hex(state), want, "encode state {state}");
            let (t, c) = run(want);
            assert_eq!(t.len(), 1, "state {state}");
            assert_eq!(c, vec![state as u8], "decode {want}");
        }

        // Every valid state 0..=MAX_PAINT_STATE round-trips cleanly.
        for state in 0..=MAX_PAINT_STATE {
            let hex = leaf_hex(state);
            let (t, c) = run(&hex);
            assert_eq!(t.len(), 1, "state {state} ({hex})");
            assert_eq!(c, vec![state as u8], "state {state} ({hex})");
            let mut used = Vec::new();
            assert_eq!(inspect_paint(&hex, &mut used), 1);
            if state == 0 {
                assert!(used.is_empty());
            } else {
                assert_eq!(used, vec![state as u8]);
            }
        }
    }

    #[test]
    fn coarsening_keeps_states_past_32_apart() {
        // 2-side split (code '2'):
        // child 2 (area 1/2) wins over child 1 (1/4) and child 0 (1/4).
        // If states > 32 were clamped to 32, both would return 32 instead of 40 and 33.
        let paint_40 = format!("0{}{}2", leaf_hex(33), leaf_hex(40));
        let mut t = Vec::new();
        let mut c = Vec::new();
        split_triangle_max_depth(BASE, &paint_40, 0, &mut t, &mut c);
        assert_eq!(t, vec![BASE]);
        assert_eq!(c, vec![40]);

        let paint_33 = format!("0{}{}2", leaf_hex(40), leaf_hex(33));
        let mut t2 = Vec::new();
        let mut c2 = Vec::new();
        split_triangle_max_depth(BASE, &paint_33, 0, &mut t2, &mut c2);
        assert_eq!(t2, vec![BASE]);
        assert_eq!(c2, vec![33]);
    }

    #[test]
    fn truncated_and_over_max_f_runs_roll_back() {
        // Truncated F-runs (no terminating digit < 0xF).
        let trunc_2 = "FFC";
        let trunc_5 = "FFFFFC";
        // Exactly MAX_PAINT_STATE + 1 = 256: 16 Fs + 0xD -> 13 + 15*16 + 3 = 256.
        let over_max = format!("D{}C", "F".repeat(MAX_EXT_F_RUN));
        // Too-long F-run: MAX_EXT_F_RUN + 1 Fs followed by 0.
        let too_many_fs = format!("0{}C", "F".repeat(MAX_EXT_F_RUN + 1));
        // Huge F-run without terminator.
        let huge_fs = format!("{}C", "F".repeat(100));

        for bad in [trunc_2, trunc_5, &over_max, &too_many_fs, &huge_fs] {
            let (t, c) = run(bad);
            assert_eq!(t, vec![BASE], "bad={bad}");
            assert_eq!(c, vec![0], "bad={bad}");
            let mut used = Vec::new();
            assert_eq!(inspect_paint(bad, &mut used), 1, "bad={bad}");
            assert!(used.is_empty(), "bad={bad}");
        }
    }
}
