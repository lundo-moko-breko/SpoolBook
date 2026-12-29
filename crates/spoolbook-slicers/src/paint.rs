//! Triangle-selector paint decoding and triangle splitting for `.3mf` projects
//! (`paint_color="..."` from Bambu Studio / OrcaSlicer and
//! `slic3rpe:mmu_segmentation="..."` from PrusaSlicer).
//!
//! Reference read: OrcaSlicer `OrcaSlicer/OrcaSlicer`,
//! `src/libslic3r/TriangleSelector.cpp` at commit
//! `4c3743fab7de3eacecc7e156db5b6d7fb6ffb031`.
//!
//! ## Format & child-triangle ordering
//!
//! A paint string is a sequence of hexadecimal nibbles (4 bits each) representing
//! a recursive subdivision tree over one mesh triangle. Nibbles are consumed from
//! **right to left** (the last character in the string is the root node).
//!
//! - **Leaf node** (`code & 0b11 == 0`): the whole (sub-)triangle takes one color
//!   state (`0` = the part's own filament; `1..=32` = 1-based filament slot):
//!   - `hi = code >> 2`: if `hi < 3`, the state is `hi` (`0`, `1`, or `2`).
//!   - If `hi == 3` (`0xC`), read the next nibble `n1`:
//!     - If `n1 != 0xF`, the state is `n1 + 3` (`3..=17`).
//!     - If `n1 == 0xF`, read one more nibble `n2`; the state is `n2 + 18` (`18..=32`).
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

/// Maximum number of sub-triangles emitted for a single base mesh triangle.
pub const MAX_SPLIT_TRIS_PER_FACE: usize = 16_384;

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

/// Decodes a leaf node's color state (`0..=32`) given its first nibble `code`
/// (with `code & 0b11 == 0`) and a closure that pulls the next nibble.
/// Returns `None` if a multi-nibble state is truncated.
#[inline]
pub fn decode_leaf_state<F>(code: u8, mut next_nibble: F) -> Option<usize>
where
    F: FnMut() -> Option<u8>,
{
    let hi = (code >> 2) as usize;
    if hi < 3 {
        return Some(hi);
    }
    let n1 = next_nibble()?;
    if n1 == 0xF {
        let n2 = next_nibble()?;
        Some(n2 as usize + 18)
    } else {
        Some(n1 as usize + 3)
    }
}

/// Appends the nibbles for a leaf color state (clamped to `0..=32`) in
/// right-to-left stream order (the same order consumed by [`decode_leaf_state`]).
#[inline]
pub fn encode_leaf_state(state: usize, out: &mut Vec<u8>) {
    let s = state.min(32);
    if s < 3 {
        out.push((s as u8) << 2);
    } else if s <= 17 {
        out.push(0b1100);
        out.push((s - 3) as u8);
    } else {
        out.push(0b1100);
        out.push(0xF);
        out.push((s - 18) as u8);
    }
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

fn split_rec(
    verts: [[f32; 3]; 3],
    reader: &mut NibbleReader<'_>,
    depth: usize,
    start_len: usize,
    out_tris: &mut Vec<[[f32; 3]; 3]>,
    out_colors: &mut Vec<u8>,
) -> Result<(), ()> {
    let code = reader.next().ok_or(())?;
    let sides = code & 0b11;
    if sides == 0 {
        let state = decode_leaf_state(code, || reader.next()).ok_or(())?;
        if out_tris.len() - start_len >= MAX_SPLIT_TRIS_PER_FACE {
            return Err(());
        }
        out_tris.push(verts);
        out_colors.push(state.min(u8::MAX as usize) as u8);
        return Ok(());
    }
    if !split_code_valid(code) || depth >= MAX_PAINT_DEPTH {
        return Err(());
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
                split_rec(child, reader, depth + 1, start_len, out_tris, out_colors)?;
            }
        }
        2 => {
            let m01 = mid(p0, p1);
            let m20 = mid(p2, p0);
            let children = [[p0, m01, m20], [m01, p1, m20], [p1, p2, m20]];
            for child in children.into_iter().rev() {
                split_rec(child, reader, depth + 1, start_len, out_tris, out_colors)?;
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
                split_rec(child, reader, depth + 1, start_len, out_tris, out_colors)?;
            }
        }
        _ => return Err(()),
    }
    Ok(())
}

/// Splits one triangle according to its `paint_color` / `slic3rpe:mmu_segmentation`
/// string, appending the resulting triangles to `out_tris` and each triangle's
/// 1-based color slot (`0` = part's own filament) to `out_colors`.
///
/// On empty, damaged, truncated, over-deep, or oversized paint text, rolls back
/// any partial output for this face and emits the original triangle with color `0`.
pub fn split_triangle(
    verts: [[f32; 3]; 3],
    paint: &str,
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
    let start_len = out_tris.len();
    if split_rec(verts, &mut reader, 0, start_len, out_tris, out_colors).is_ok()
        && reader.is_empty()
    {
        return;
    }
    out_tris.truncate(start_len);
    out_colors.truncate(start_len);
    out_tris.push(verts);
    out_colors.push(0);
}

fn inspect_rec(
    reader: &mut NibbleReader<'_>,
    depth: usize,
    count: &mut usize,
    colors: &mut Vec<u8>,
) -> Result<(), ()> {
    let code = reader.next().ok_or(())?;
    let sides = code & 0b11;
    if sides == 0 {
        let state = decode_leaf_state(code, || reader.next()).ok_or(())?;
        if *count >= MAX_SPLIT_TRIS_PER_FACE {
            return Err(());
        }
        *count += 1;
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
    for _ in 0..=(sides as usize) {
        inspect_rec(reader, depth + 1, count, colors)?;
    }
    Ok(())
}

/// Counts the post-split triangles for one painted face without computing
/// geometry, and appends any valid non-zero leaf color indices to `used_colors`.
/// Returns `1` (without modifying `used_colors`) on empty or damaged paint text,
/// matching [`split_triangle`].
pub fn inspect_paint(paint: &str, used_colors: &mut Vec<u8>) -> usize {
    let trimmed = paint.trim();
    if trimmed.is_empty() {
        return 1;
    }
    let Some(mut reader) = NibbleReader::new(trimmed) else {
        return 1;
    };
    let start_colors = used_colors.len();
    let mut count = 0usize;
    if inspect_rec(&mut reader, 0, &mut count, used_colors).is_ok() && reader.is_empty() {
        count.max(1)
    } else {
        used_colors.truncate(start_colors);
        1
    }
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
}
