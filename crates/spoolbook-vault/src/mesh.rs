//! Triangles out of model files, for the 3D viewer and drawn covers: STL
//! (binary or text) and 3MF, including the slicers' projects whose objects
//! sit in `3D/Objects/*.model` and are placed by components and build items.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

pub type Tri = [[f32; 3]; 3];

/// A 3MF transform: 3×4, column-major as the spec writes it
/// (`m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32`).
pub(crate) type Xf = [f32; 12];
pub(crate) const IDENT: Xf = [1., 0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0.];

/// Shared zip safety limits for `.3mf` archives.
pub(crate) const MAX_ZIP_ENTRIES: usize = 10_000;
/// Unpacked byte limit for non-`.model` entries (settings, configs, etc.).
pub(crate) const MAX_ZIP_ENTRY_BYTES: u64 = 256 << 20;
/// Unpacked byte limit for a single `.model` entry (1 GiB).
pub(crate) const MAX_MODEL_ENTRY_BYTES: u64 = 1 << 30;
/// Unpacked byte limit across all entries read from one `.3mf` (1 GiB).
pub(crate) const MAX_MODEL_TOTAL_BYTES: u64 = 1 << 30;
/// Maximum number of triangles allowed across one `.3mf` file.
pub(crate) const MAX_FILE_TRIANGLES: usize = 12_000_000;
/// Unpacked byte threshold above which `.3mf` reads are serialized so
/// concurrent viewer requests don't double peak memory.
pub(crate) const LARGE_FILE_LOCK_THRESHOLD: u64 = 100 << 20;

const DEFAULT_STREAM_CHUNK_BYTES: usize = 64 * 1024;
const MAX_APP_METADATA_BYTES: usize = 64 * 1024;
/// Longest single XML tag. A heavily painted triangle takes some 100 KB; a tag
/// that never ends must not fill the memory.
const MAX_TAG_BYTES: usize = 16 << 20;

static LARGE_FILE_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn lock_large_file() -> MutexGuard<'static, ()> {
    LARGE_FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// Configurable limits for reading `.3mf` archives (parameterized for tests).
#[derive(Clone, Copy)]
pub(crate) struct ReadLimits {
    pub max_entries: usize,
    pub max_other_entry_bytes: u64,
    pub max_model_entry_bytes: u64,
    pub max_total_bytes: u64,
    pub max_triangles: usize,
    pub stream_chunk_bytes: usize,
}

impl Default for ReadLimits {
    fn default() -> Self {
        Self {
            max_entries: MAX_ZIP_ENTRIES,
            max_other_entry_bytes: MAX_ZIP_ENTRY_BYTES,
            max_model_entry_bytes: MAX_MODEL_ENTRY_BYTES,
            max_total_bytes: MAX_MODEL_TOTAL_BYTES,
            max_triangles: MAX_FILE_TRIANGLES,
            stream_chunk_bytes: DEFAULT_STREAM_CHUNK_BYTES,
        }
    }
}

fn format_bytes(bytes: u64) -> String {
    const GB: f64 = (1u64 << 30) as f64;
    const MB: f64 = (1u64 << 20) as f64;
    if bytes >= (1u64 << 30) {
        format!("{:.1} GB", bytes as f64 / GB)
    } else if bytes >= (1u64 << 20) {
        format!("{:.0} MB", bytes as f64 / MB)
    } else {
        format!("{bytes} bytes")
    }
}

pub(crate) fn too_large_bytes_err(limit_bytes: u64) -> String {
    format!(
        "This model is too large to show in 3D here (more than {} unpacked). The file itself is fine.",
        format_bytes(limit_bytes)
    )
}

pub(crate) fn too_many_triangles_err(limit: usize) -> String {
    let label = if limit >= 1_000_000 && limit % 1_000_000 == 0 {
        format!("{} million", limit / 1_000_000)
    } else {
        limit.to_string()
    };
    format!(
        "This model has too many triangles to show in 3D here (more than {label}). The file itself is fine."
    )
}

/// Normalizes a zip entry name and rejects absolute paths or `..` traversal.
pub(crate) fn safe_zip_entry_name(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.starts_with('/') || raw.starts_with('\\') {
        return None;
    }
    if raw.as_bytes().get(1) == Some(&b':') {
        return None;
    }
    let norm = raw.replace('\\', "/");
    let mut parts = Vec::new();
    for seg in norm.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return None;
        }
        parts.push(seg);
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

struct CountingReader<'a, R: Read> {
    inner: R,
    entry_bytes: u64,
    max_entry_bytes: u64,
    total_bytes: &'a mut u64,
    max_total_bytes: u64,
    large_guard: &'a mut Option<MutexGuard<'static, ()>>,
}

impl<R: Read> Read for CountingReader<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        if n == 0 {
            return Ok(0);
        }
        self.entry_bytes = self.entry_bytes.saturating_add(n as u64);
        if self.entry_bytes > self.max_entry_bytes {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                too_large_bytes_err(self.max_entry_bytes),
            ));
        }
        *self.total_bytes = self.total_bytes.saturating_add(n as u64);
        if *self.total_bytes > self.max_total_bytes {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                too_large_bytes_err(self.max_total_bytes),
            ));
        }
        if self.large_guard.is_none() && *self.total_bytes >= LARGE_FILE_LOCK_THRESHOLD {
            *self.large_guard = Some(lock_large_file());
        }
        Ok(n)
    }
}

/// Streams selected entries from a `.3mf` archive while counting actual
/// decompressed bytes (never trusting zip header sizes) and serializing large
/// file reads. Returns any acquired large-file lock guard so the caller can
/// hold it through post-processing.
pub(crate) fn stream_zip_entries<R, F, H>(
    z: &mut zip::ZipArchive<R>,
    limits: ReadLimits,
    mut want: F,
    mut handle: H,
) -> Result<Option<MutexGuard<'static, ()>>, String>
where
    R: Read + std::io::Seek,
    F: FnMut(&str) -> bool,
    H: FnMut(&str, &mut dyn Read) -> Result<(), String>,
{
    if z.len() > limits.max_entries {
        return Err(format!(
            "That .3mf has too many entries (more than {}).",
            limits.max_entries
        ));
    }

    // Pre-scan entry headers to serialize large archives before allocating.
    let mut stated_wanted: u64 = 0;
    let mut selected: Vec<(usize, String)> = Vec::new();
    for i in 0..z.len() {
        let Ok(f) = z.by_index(i) else { continue };
        if f.is_dir() {
            continue;
        }
        let Some(clean) = f.name().ok().and_then(|n| safe_zip_entry_name(&n)) else {
            continue;
        };
        if f.enclosed_name().is_none() {
            continue;
        }
        if !want(&clean) {
            continue;
        }
        stated_wanted = stated_wanted.saturating_add(f.size());
        selected.push((i, clean));
    }

    let mut large_guard = if stated_wanted >= LARGE_FILE_LOCK_THRESHOLD {
        Some(lock_large_file())
    } else {
        None
    };

    let mut total_read: u64 = 0;
    for (i, clean) in selected {
        let f = z
            .by_index(i)
            .map_err(|_| "That .3mf couldn't be read.".to_string())?;
        let max_entry_bytes = if clean.to_ascii_lowercase().ends_with(".model") {
            limits.max_model_entry_bytes
        } else {
            limits.max_other_entry_bytes
        };
        let mut reader = CountingReader {
            inner: f,
            entry_bytes: 0,
            max_entry_bytes,
            total_bytes: &mut total_read,
            max_total_bytes: limits.max_total_bytes,
            large_guard: &mut large_guard,
        };
        handle(&clean, &mut reader)?;
    }
    Ok(large_guard)
}

/// Reads a non-`.model` entry (e.g. `.config`) to a UTF-8 string while
/// preserving size-limit errors from `CountingReader`.
pub(crate) fn read_entry_to_string(reader: &mut dyn Read) -> Result<String, String> {
    let mut buf = Vec::new();
    reader.read_to_end(&mut buf).map_err(|e| {
        if e.kind() == std::io::ErrorKind::InvalidData {
            e.to_string()
        } else {
            "That .3mf couldn't be read.".to_string()
        }
    })?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

pub(crate) fn xf_parse(s: &str) -> Xf {
    let v: Vec<f32> = s
        .split_whitespace()
        .filter_map(|x| x.parse::<f32>().ok().filter(|n| n.is_finite()))
        .collect();
    if v.len() == 12 {
        v.try_into().unwrap_or(IDENT)
    } else {
        IDENT
    }
}

pub(crate) fn apply(m: &Xf, p: [f32; 3]) -> [f32; 3] {
    [
        p[0] * m[0] + p[1] * m[3] + p[2] * m[6] + m[9],
        p[0] * m[1] + p[1] * m[4] + p[2] * m[7] + m[10],
        p[0] * m[2] + p[1] * m[5] + p[2] * m[8] + m[11],
    ]
}

/// `a` then `b` (a point goes through `a` first).
pub(crate) fn then(a: &Xf, b: &Xf) -> Xf {
    let c = |p: [f32; 3]| apply(b, p);
    let o = c(apply(a, [0., 0., 0.]));
    let x = c(apply(a, [1., 0., 0.]));
    let y = c(apply(a, [0., 1., 0.]));
    let z = c(apply(a, [0., 0., 1.]));
    [
        x[0] - o[0],
        x[1] - o[1],
        x[2] - o[2],
        y[0] - o[0],
        y[1] - o[1],
        y[2] - o[2],
        z[0] - o[0],
        z[1] - o[1],
        z[2] - o[2],
        o[0],
        o[1],
        o[2],
    ]
}

/// Zero-allocation attribute lookup on an XML tag slice (matches whitespace + `name="..."`).
pub(crate) fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let bytes = tag.as_bytes();
    let nbytes = name.as_bytes();
    let nlen = nbytes.len();
    let mut i = 0;
    while i + nlen + 3 <= bytes.len() {
        if bytes[i].is_ascii_whitespace()
            && &bytes[i + 1..i + 1 + nlen] == nbytes
            && bytes[i + 1 + nlen] == b'='
            && bytes[i + 2 + nlen] == b'"'
        {
            let start = i + 3 + nlen;
            let end = tag[start..].find('"')? + start;
            return Some(&tag[start..end]);
        }
        i += 1;
    }
    None
}

/// Shared byte buffer storing paint strings for painted triangles without one
/// heap `String` allocation per triangle.
#[derive(Default, Debug, PartialEq, Eq)]
pub(crate) struct PaintStore {
    buf: Vec<u8>,
    /// `(tri_idx, byte_offset, byte_len)` in ascending `tri_idx` order.
    entries: Vec<(u32, u32, u32)>,
}

impl PaintStore {
    pub(crate) fn push(&mut self, tri_idx: usize, paint: &str) {
        let Ok(tri_idx) = u32::try_from(tri_idx) else {
            return;
        };
        let Ok(offset) = u32::try_from(self.buf.len()) else {
            return;
        };
        let bytes = paint.as_bytes();
        let Ok(len) = u32::try_from(bytes.len()) else {
            return;
        };
        self.buf.extend_from_slice(bytes);
        self.entries.push((tri_idx, offset, len));
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }

    pub(crate) fn get(&self, idx: usize) -> Option<(usize, &str)> {
        let &(tri_idx, offset, len) = self.entries.get(idx)?;
        let start = offset as usize;
        let end = start + len as usize;
        let s = std::str::from_utf8(&self.buf[start..end]).ok()?;
        Some((tri_idx as usize, s))
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = (usize, &str)> + '_ {
        self.entries.iter().filter_map(|&(tri_idx, offset, len)| {
            let start = offset as usize;
            let end = start + len as usize;
            let s = std::str::from_utf8(&self.buf[start..end]).ok()?;
            Some((tri_idx as usize, s))
        })
    }
}

pub(crate) struct MeshSummary {
    pub(crate) tri_count: usize,
    pub(crate) level_deltas: spoolbook_slicers::paint::LevelDeltas,
    pub(crate) painted_colors: Vec<u8>,
}

pub(crate) enum Obj {
    Mesh {
        verts: Vec<[f32; 3]>,
        tris: Vec<[u32; 3]>,
        tri_paint: PaintStore,
        /// Populated in `ModelParseMode::Summary` where `tris` and `tri_paint`
        /// are not retained in memory.
        summary: Option<MeshSummary>,
        name: Option<String>,
        pid: Option<String>,
        pindex: Option<u32>,
        tri_mat: Option<(String, u32)>,
    },
    /// (file, object id, transform)
    Parts {
        parts: Vec<(String, String, Xf)>,
        name: Option<String>,
    },
}

/// Controls what geometry data `parse_model_stream` retains in memory.
#[derive(Clone, Copy)]
pub(crate) enum ModelParseMode<'a> {
    /// Retain vertices and triangles (and optionally paint strings), optionally
    /// restricted to one `<object id="...">`.
    Full {
        only_object_id: Option<&'a str>,
        keep_paint: bool,
    },
    /// Retain only vertices (for bounding-box bed fallback) and streaming paint
    /// summaries (`level_deltas` + `painted_colors`) without storing `tris` or
    /// paint strings.
    Summary,
}

/// Optional metadata collected during a streaming `.model` parse (used by
/// `project_view` so it never holds the XML text in memory).
#[derive(Default)]
pub(crate) struct ModelStreamMeta {
    pub capture_slicer: bool,
    pub slicer: Option<String>,
    pub capture_basematerials: bool,
    /// `(mat_id, base_idx, displaycolor_raw, name_raw)`
    pub basematerials: Vec<(String, u32, String, Option<String>)>,
}

struct ObjectBuilder {
    id: String,
    name: Option<String>,
    pid: Option<String>,
    pindex: Option<u32>,
    collect_geometry: bool,
    saw_mesh: bool,
    saw_component: bool,
    vert_count: usize,
    verts: Vec<[f32; 3]>,
    tris: Vec<[u32; 3]>,
    tri_paint: PaintStore,
    tri_count: usize,
    level_deltas: spoolbook_slicers::paint::LevelDeltas,
    painted_colors: Vec<u8>,
    tri_mat: Option<(String, u32)>,
    parts: Vec<(String, String, Xf)>,
}

impl ObjectBuilder {
    fn new(
        id: String,
        name: Option<String>,
        pid: Option<String>,
        pindex: Option<u32>,
        collect_geometry: bool,
    ) -> Self {
        Self {
            id,
            name,
            pid,
            pindex,
            collect_geometry,
            saw_mesh: false,
            saw_component: false,
            vert_count: 0,
            verts: Vec::new(),
            tris: Vec::new(),
            tri_paint: PaintStore::default(),
            tri_count: 0,
            level_deltas: [0; spoolbook_slicers::paint::MAX_PAINT_DEPTH + 1],
            painted_colors: Vec::new(),
            tri_mat: None,
            parts: Vec::new(),
        }
    }

    fn finish(
        mut self,
        file: &str,
        mode: ModelParseMode<'_>,
        out: &mut HashMap<(String, String), Obj>,
    ) {
        if !self.collect_geometry {
            return;
        }
        if self.saw_mesh {
            let summary = match mode {
                ModelParseMode::Summary => {
                    self.painted_colors.sort_unstable();
                    Some(MeshSummary {
                        tri_count: self.tri_count,
                        level_deltas: self.level_deltas,
                        painted_colors: self.painted_colors,
                    })
                }
                ModelParseMode::Full { .. } => None,
            };
            out.insert(
                (file.to_string(), self.id),
                Obj::Mesh {
                    verts: self.verts,
                    tris: self.tris,
                    tri_paint: self.tri_paint,
                    summary,
                    name: self.name,
                    pid: self.pid,
                    pindex: self.pindex,
                    tri_mat: self.tri_mat,
                },
            );
        } else if self.saw_component {
            out.insert(
                (file.to_string(), self.id),
                Obj::Parts {
                    parts: self.parts,
                    name: self.name,
                },
            );
        }
    }
}

/// Streams a `.model` XML entry chunk by chunk without holding the full XML in
/// memory. Handles tags and multi-byte UTF-8 split across any buffer boundary.
pub(crate) fn parse_model_stream(
    file: &str,
    reader: &mut dyn Read,
    mode: ModelParseMode<'_>,
    limits: ReadLimits,
    file_triangles: &mut usize,
    out: &mut HashMap<(String, String), Obj>,
    mut meta: Option<&mut ModelStreamMeta>,
) -> Result<Vec<(String, String, Xf)>, String> {
    let chunk_size = limits.stream_chunk_bytes.max(1);
    let mut read_buf = vec![0u8; chunk_size];
    let mut raw: Vec<u8> = Vec::with_capacity(chunk_size.min(64 * 1024));
    let mut pos: usize = 0;
    let mut eof = false;

    let mut in_object: Option<ObjectBuilder> = None;
    let mut in_build = false;
    let mut items: Vec<(String, String, Xf)> = Vec::new();
    let mut cur_basemat_id: Option<String> = None;
    let mut cur_basemat_idx: u32 = 0;
    let mut in_app_metadata = false;
    let mut saw_app_metadata = false;
    let mut app_text = String::new();

    let fill = |reader: &mut dyn Read,
                read_buf: &mut [u8],
                raw: &mut Vec<u8>,
                pos: &mut usize,
                eof: &mut bool|
     -> Result<usize, String> {
        if *pos > 0 {
            raw.drain(..*pos);
            *pos = 0;
        }
        let n = reader.read(read_buf).map_err(|e| {
            if e.kind() == std::io::ErrorKind::InvalidData {
                e.to_string()
            } else {
                "That .3mf couldn't be read.".to_string()
            }
        })?;
        if n == 0 {
            *eof = true;
        } else {
            raw.extend_from_slice(&read_buf[..n]);
        }
        Ok(n)
    };

    loop {
        if pos >= raw.len() {
            raw.clear();
            pos = 0;
            if eof || fill(reader, &mut read_buf, &mut raw, &mut pos, &mut eof)? == 0 {
                break;
            }
        }

        if raw[pos] != b'<' {
            // Scan forward to the next `<` (ASCII 0x3C cannot occur inside UTF-8 multibyte chars).
            loop {
                if let Some(rel) = raw[pos..].iter().position(|&b| b == b'<') {
                    let lt = pos + rel;
                    if in_app_metadata && app_text.len() < MAX_APP_METADATA_BYTES {
                        app_text.push_str(&String::from_utf8_lossy(&raw[pos..lt]));
                    }
                    pos = lt;
                    break;
                }
                if eof {
                    if in_app_metadata && app_text.len() < MAX_APP_METADATA_BYTES {
                        app_text.push_str(&String::from_utf8_lossy(&raw[pos..]));
                    }
                    pos = raw.len();
                    break;
                }
                if !in_app_metadata {
                    // Discard non-tag text immediately so giant whitespace blocks use 0 buffer.
                    raw.clear();
                    pos = 0;
                }
                if fill(reader, &mut read_buf, &mut raw, &mut pos, &mut eof)? == 0 {
                    break;
                }
            }
            continue;
        }

        // Comments, CDATA and `<?...?>` end at their own mark, and quotes inside
        // them mean nothing ("<!-- Bob's part -->").
        while raw.len() - pos < 9
            && !eof
            && fill(reader, &mut read_buf, &mut raw, &mut pos, &mut eof)? > 0
        {}
        let skip_to: Option<&[u8]> = if raw[pos..].starts_with(b"<!--") {
            Some(b"-->")
        } else if raw[pos..].starts_with(b"<![CDATA[") {
            Some(b"]]>")
        } else if raw[pos..].starts_with(b"<?") {
            Some(b"?>")
        } else {
            None
        };
        if let Some(end) = skip_to {
            pos += if end == b"-->" { 4 } else { 2 };
            loop {
                if let Some(i) = raw[pos..].windows(end.len()).position(|w| w == end) {
                    pos += i + end.len();
                    break;
                }
                // Keep only what could be the start of the end mark.
                pos = pos.max(raw.len().saturating_sub(end.len() - 1));
                if eof || fill(reader, &mut read_buf, &mut raw, &mut pos, &mut eof)? == 0 {
                    pos = raw.len();
                    break;
                }
            }
            continue;
        }

        // Start of a tag at `raw[pos] == b'<'`. Find matching `b'>'` outside quotes.
        let mut scan = pos + 1;
        let mut in_quote: Option<u8> = None;
        let tag_end = loop {
            let mut found = None;
            while scan < raw.len() {
                let b = raw[scan];
                if let Some(q) = in_quote {
                    if b == q {
                        in_quote = None;
                    }
                } else if b == b'"' || b == b'\'' {
                    in_quote = Some(b);
                } else if b == b'>' {
                    found = Some(scan);
                    break;
                }
                scan += 1;
            }
            if let Some(gt) = found {
                break Some(gt);
            }
            if eof {
                break None;
            }
            if raw.len() - pos > MAX_TAG_BYTES {
                return Err("That .3mf couldn't be read.".to_string());
            }
            let delta = pos;
            if fill(reader, &mut read_buf, &mut raw, &mut pos, &mut eof)? == 0 {
                break None;
            }
            scan -= delta;
        };

        let Some(gt) = tag_end else {
            break;
        };

        let tag_cow = String::from_utf8_lossy(&raw[pos..=gt]);
        let tag = tag_cow.as_ref();
        pos = gt + 1;

        let inner = tag
            .strip_prefix('<')
            .unwrap_or(tag)
            .strip_suffix('>')
            .unwrap_or(tag);
        if inner.starts_with('!') || inner.starts_with('?') {
            continue;
        }
        let is_close = inner.starts_with('/');
        let rest = if is_close { &inner[1..] } else { inner };
        let name_end = rest
            .find(|c: char| c.is_ascii_whitespace() || c == '/')
            .unwrap_or(rest.len());
        let tag_name = &rest[..name_end];
        let attrs = &rest[name_end..];
        let self_closing = inner.ends_with('/');

        if is_close {
            match tag_name {
                "object" => {
                    if let Some(obj) = in_object.take() {
                        obj.finish(file, mode, out);
                    }
                }
                "build" => {
                    in_build = false;
                }
                "basematerials" => {
                    cur_basemat_id = None;
                }
                "metadata" if in_app_metadata => {
                    in_app_metadata = false;
                    saw_app_metadata = true;
                    if let Some(m) = meta.as_deref_mut() {
                        let val = app_text.trim().to_ascii_lowercase();
                        if val.contains("orcaslicer") || val.contains("orca slicer") {
                            m.slicer = Some("orcaslicer".into());
                        } else if val.contains("bambustudio") || val.contains("bambu studio") {
                            m.slicer = Some("bambu-studio".into());
                        }
                    }
                    app_text.clear();
                }
                _ => {}
            }
            continue;
        }

        match tag_name {
            "object" => {
                if let Some(prev) = in_object.take() {
                    prev.finish(file, mode, out);
                }
                if !self_closing {
                    if let Some(id) = attr(attrs, "id") {
                        let collect = match mode {
                            ModelParseMode::Full {
                                only_object_id: Some(want),
                                ..
                            } => id == want,
                            _ => true,
                        };
                        in_object = Some(ObjectBuilder::new(
                            id.to_string(),
                            attr(attrs, "name").map(str::to_string),
                            attr(attrs, "pid").map(str::to_string),
                            attr(attrs, "pindex").and_then(|s| s.parse::<u32>().ok()),
                            collect,
                        ));
                    }
                }
            }
            "mesh" => {
                if let Some(obj) = in_object.as_mut() {
                    obj.saw_mesh = true;
                }
            }
            "vertex" => {
                if let Some(obj) = in_object.as_mut() {
                    if obj.saw_mesh {
                        let n = |k| {
                            attr(attrs, k)
                                .and_then(|x| x.parse::<f32>().ok())
                                .filter(|x| x.is_finite())
                        };
                        if let (Some(x), Some(y), Some(z)) = (n("x"), n("y"), n("z")) {
                            obj.vert_count += 1;
                            if obj.collect_geometry {
                                obj.verts.push([x, y, z]);
                            }
                        }
                    }
                }
            }
            "triangle" => {
                if let Some(obj) = in_object.as_mut() {
                    if obj.saw_mesh {
                        let n = |k| attr(attrs, k).and_then(|x| x.parse::<u32>().ok());
                        if let (Some(a), Some(b), Some(c)) = (n("v1"), n("v2"), n("v3")) {
                            if (a.max(b).max(c) as usize) < obj.vert_count {
                                *file_triangles += 1;
                                if *file_triangles > limits.max_triangles {
                                    return Err(too_many_triangles_err(limits.max_triangles));
                                }
                                if obj.collect_geometry {
                                    if obj.tri_mat.is_none() {
                                        if let (Some(tp), Some(p1)) = (attr(attrs, "pid"), n("p1"))
                                        {
                                            obj.tri_mat = Some((tp.to_string(), p1));
                                        }
                                    }
                                    let paint = attr(attrs, "paint_color")
                                        .or_else(|| attr(attrs, "slic3rpe:mmu_segmentation"))
                                        .filter(|s| !s.trim().is_empty());
                                    match mode {
                                        ModelParseMode::Summary => {
                                            obj.tri_count += 1;
                                            if let Some(p) = paint {
                                                spoolbook_slicers::paint::inspect_paint_levels(
                                                    p,
                                                    &mut obj.level_deltas,
                                                    &mut obj.painted_colors,
                                                );
                                            } else {
                                                obj.level_deltas[0] =
                                                    obj.level_deltas[0].saturating_add(1);
                                            }
                                        }
                                        ModelParseMode::Full { keep_paint, .. } => {
                                            if keep_paint {
                                                if let Some(p) = paint {
                                                    obj.tri_paint.push(obj.tris.len(), p);
                                                }
                                            }
                                            obj.tris.push([a, b, c]);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            "component" => {
                if let Some(obj) = in_object.as_mut() {
                    if !obj.saw_mesh {
                        obj.saw_component = true;
                        if obj.collect_geometry {
                            if let Some(oid) = attr(attrs, "objectid") {
                                let raw_path =
                                    attr(attrs, "p:path").map(|p| p.trim_start_matches('/'));
                                let path = match raw_path {
                                    Some(p) => match safe_zip_entry_name(p) {
                                        Some(clean) => clean,
                                        None => continue,
                                    },
                                    None => file.to_string(),
                                };
                                obj.parts.push((
                                    path,
                                    oid.to_string(),
                                    attr(attrs, "transform").map(xf_parse).unwrap_or(IDENT),
                                ));
                            }
                        }
                    }
                }
            }
            "build" => {
                if !self_closing {
                    in_build = true;
                }
            }
            "item" if in_build => {
                if attr(attrs, "printable") == Some("0") {
                    continue;
                }
                if let Some(oid) = attr(attrs, "objectid") {
                    let raw_path = attr(attrs, "p:path").map(|p| p.trim_start_matches('/'));
                    let path = match raw_path {
                        Some(p) => match safe_zip_entry_name(p) {
                            Some(clean) => clean,
                            None => continue,
                        },
                        None => file.to_string(),
                    };
                    items.push((
                        path,
                        oid.to_string(),
                        attr(attrs, "transform").map(xf_parse).unwrap_or(IDENT),
                    ));
                }
            }
            "basematerials" => {
                if !self_closing
                    && meta.as_deref().is_some_and(|m| m.capture_basematerials)
                {
                    cur_basemat_id = attr(attrs, "id").map(str::to_string);
                    cur_basemat_idx = 0;
                }
            }
            "base" => {
                if let (Some(mid), Some(m)) = (&cur_basemat_id, meta.as_deref_mut()) {
                    let idx = cur_basemat_idx;
                    cur_basemat_idx += 1;
                    if let Some(color) = attr(attrs, "displaycolor") {
                        m.basematerials.push((
                            mid.clone(),
                            idx,
                            color.to_string(),
                            attr(attrs, "name").map(str::to_string),
                        ));
                    }
                }
            }
            "metadata" => {
                if !self_closing
                    && !saw_app_metadata
                    && meta.as_deref().is_some_and(|m| m.capture_slicer)
                    && attr(attrs, "name") == Some("Application")
                {
                    in_app_metadata = true;
                    app_text.clear();
                }
            }
            _ => {}
        }

        if pos >= 32 * 1024 {
            raw.drain(..pos);
            pos = 0;
        }
    }

    if let Some(obj) = in_object.take() {
        obj.finish(file, mode, out);
    }

    Ok(items)
}

#[cfg(test)]
pub(crate) fn parse_model(
    file: &str,
    text: &str,
    out: &mut HashMap<(String, String), Obj>,
) -> Vec<(String, String, Xf)> {
    for chunk in text.split("<object ").skip(1) {
        let head_end = chunk.find('>').unwrap_or(0);
        let head = format!(" {}", &chunk[..head_end]);
        let Some(id) = attr(&head, "id") else {
            continue;
        };
        let name = attr(&head, "name").map(str::to_string);
        let pid = attr(&head, "pid").map(str::to_string);
        let pindex = attr(&head, "pindex").and_then(|s| s.parse::<u32>().ok());
        let body = &chunk[..chunk.find("</object>").unwrap_or(chunk.len())];
        if body.contains("<mesh") {
            let mut verts = Vec::new();
            for v in body.split("<vertex ").skip(1) {
                let t = format!(" {}", &v[..v.find("/>").unwrap_or(v.len())]);
                let n = |k| {
                    attr(&t, k)
                        .and_then(|x| x.parse::<f32>().ok())
                        .filter(|x| x.is_finite())
                };
                if let (Some(x), Some(y), Some(z)) = (n("x"), n("y"), n("z")) {
                    verts.push([x, y, z]);
                }
            }
            let mut tris = Vec::new();
            let mut tri_paint = PaintStore::default();
            let mut tri_mat: Option<(String, u32)> = None;
            for v in body.split("<triangle ").skip(1) {
                let t = format!(" {}", &v[..v.find("/>").unwrap_or(v.len())]);
                let n = |k| attr(&t, k).and_then(|x| x.parse::<u32>().ok());
                if let (Some(a), Some(b), Some(c)) = (n("v1"), n("v2"), n("v3")) {
                    if (a.max(b).max(c) as usize) < verts.len() {
                        if tri_mat.is_none() {
                            if let (Some(tp), Some(p1)) = (attr(&t, "pid"), n("p1")) {
                                tri_mat = Some((tp.to_string(), p1));
                            }
                        }
                        if let Some(paint) = attr(&t, "paint_color")
                            .or_else(|| attr(&t, "slic3rpe:mmu_segmentation"))
                            .filter(|s| !s.trim().is_empty())
                        {
                            tri_paint.push(tris.len(), paint);
                        }
                        tris.push([a, b, c]);
                    }
                }
            }
            out.insert(
                (file.to_string(), id.to_string()),
                Obj::Mesh {
                    verts,
                    tris,
                    tri_paint,
                    summary: None,
                    name,
                    pid,
                    pindex,
                    tri_mat,
                },
            );
        } else if body.contains("<component ") {
            let mut parts = Vec::new();
            for c in body.split("<component ").skip(1) {
                let t = format!(" {}", &c[..c.find("/>").unwrap_or(c.len())]);
                let Some(oid) = attr(&t, "objectid") else {
                    continue;
                };
                let raw_path = attr(&t, "p:path").map(|p| p.trim_start_matches('/'));
                let path = match raw_path {
                    Some(p) => match safe_zip_entry_name(p) {
                        Some(clean) => clean,
                        None => continue,
                    },
                    None => file.to_string(),
                };
                parts.push((
                    path,
                    oid.to_string(),
                    attr(&t, "transform").map(xf_parse).unwrap_or(IDENT),
                ));
            }
            out.insert(
                (file.to_string(), id.to_string()),
                Obj::Parts { parts, name },
            );
        }
    }
    let mut items = Vec::new();
    if let Some(b) = text.find("<build") {
        for it in text[b..].split("<item ").skip(1) {
            let t = format!(
                " {}",
                &it[..it.find("/>").or_else(|| it.find('>')).unwrap_or(it.len())]
            );
            if attr(&t, "printable") == Some("0") {
                continue;
            }
            if let Some(oid) = attr(&t, "objectid") {
                let raw_path = attr(&t, "p:path").map(|p| p.trim_start_matches('/'));
                let path = match raw_path {
                    Some(p) => match safe_zip_entry_name(p) {
                        Some(clean) => clean,
                        None => continue,
                    },
                    None => file.to_string(),
                };
                items.push((
                    path,
                    oid.to_string(),
                    attr(&t, "transform").map(xf_parse).unwrap_or(IDENT),
                ));
            }
        }
    }
    items
}

/// Fewest and most cells along the longest side when a mesh is simplified.
const GRID_MIN: u32 = 2;
const GRID_MAX: u32 = 8192;

/// Merges corners that share a cell of a grid until the mesh fits `cap`, so the
/// surface stays closed instead of losing triangles all over. Returns the new
/// triangles and, for each, the index of the triangle it came from (its color).
/// `None` when a grid can't help: the caller then leaves triangles out.
pub(crate) fn merge_corners(tris: &[Tri], cap: usize) -> Option<(Vec<Tri>, Vec<u32>)> {
    let (mut lo, mut hi) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
    for p in tris.iter().flatten() {
        for k in 0..3 {
            if !p[k].is_finite() {
                return None;
            }
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    let side = (0..3).map(|k| hi[k] - lo[k]).fold(0.0f32, f32::max);
    if !side.is_finite() || side <= 0.0 {
        return None;
    }
    let cell = |p: &[f32; 3], grid: u32| -> u64 {
        let f = grid as f32 / side;
        (0..3).fold(0u64, |key, k| {
            (key << 16) | u64::from((((p[k] - lo[k]) * f) as u32).min(grid))
        })
    };
    let corners = |t: &Tri, grid: u32| {
        let c = [cell(&t[0], grid), cell(&t[1], grid), cell(&t[2], grid)];
        (c[0] != c[1] && c[1] != c[2] && c[2] != c[0]).then_some(c)
    };
    // The finest grid that fits. Stops counting as soon as one is too fine.
    let fits = |grid: u32| {
        let mut n = 0usize;
        tris.iter().all(|t| {
            n += usize::from(corners(t, grid).is_some());
            n <= cap
        })
    };
    let (mut good, mut bad) = (GRID_MIN, GRID_MAX + 1);
    if !fits(good) {
        return None;
    }
    while bad - good > 1 {
        let mid = good + (bad - good) / 2;
        if fits(mid) {
            good = mid;
        } else {
            bad = mid;
        }
    }

    // Each cell's corner goes to the middle of the corners that fell in it.
    let mut middle: HashMap<u64, ([f64; 3], u32)> = HashMap::new();
    let mut kept: Vec<([u64; 3], u32)> = Vec::new();
    let mut seen: HashSet<[u64; 3]> = HashSet::new();
    for (i, t) in tris.iter().enumerate() {
        let Some(mut c) = corners(t, good) else {
            continue;
        };
        for (p, key) in t.iter().zip(c) {
            let m = middle.entry(key).or_default();
            for k in 0..3 {
                m.0[k] += f64::from(p[k]);
            }
            m.1 += 1;
        }
        // Same corners in the same direction: one triangle is enough.
        let first = (0..3).min_by_key(|&k| c[k]).unwrap_or(0);
        c.rotate_left(first);
        if seen.insert(c) {
            kept.push((c, i as u32));
        }
    }
    let at = |key: &u64| {
        let (sum, n) = middle[key];
        [0, 1, 2].map(|k| (sum[k] / f64::from(n)) as f32)
    };
    let out: Vec<Tri> = kept
        .iter()
        .map(|(c, _)| [at(&c[0]), at(&c[1]), at(&c[2])])
        .collect();
    // Hardly anything left: a mesh of loose or identical triangles.
    if out.len() < cap / 10 || out.is_empty() {
        return None;
    }
    Some((out, kept.into_iter().map(|(_, i)| i).collect()))
}

/// Brings a mesh down to at most `cap` triangles.
pub(crate) fn thin_tris(tris: Vec<Tri>, cap: usize) -> (Vec<Tri>, bool) {
    let (tris, _, thinned) = thin_tris_with_colors(tris, None, cap);
    (tris, thinned)
}

/// Brings a mesh down to at most `cap` triangles, each with its own color.
/// Corners are merged so the surface stays whole; only where that can't work
/// is every n-th triangle kept instead.
pub(crate) fn thin_tris_with_colors(
    tris: Vec<Tri>,
    colors: Option<Vec<u8>>,
    cap: usize,
) -> (Vec<Tri>, Option<Vec<u8>>, bool) {
    if cap == 0 || tris.len() <= cap {
        return (tris, colors, false);
    }
    if let Some((merged, from)) = merge_corners(&tris, cap) {
        let colors = colors.map(|c| from.iter().map(|&i| c[i as usize]).collect());
        return (merged, colors, true);
    }
    let step = tris.len().div_ceil(cap);
    let colors = colors.map(|c| c.into_iter().step_by(step).collect());
    (tris.into_iter().step_by(step).collect(), colors, true)
}

fn emit(
    objs: &HashMap<(String, String), Obj>,
    key: &(String, String),
    m: &Xf,
    out: &mut Vec<Tri>,
    depth: u32,
    cap: usize,
    max_triangles: usize,
) -> Result<(), String> {
    if depth > 8 || out.len() >= cap {
        return Ok(());
    }
    match objs.get(key) {
        Some(Obj::Mesh {
            verts: v, tris: t, ..
        }) => {
            for tri in t {
                if out.len() >= cap {
                    return Ok(());
                }
                if out.len() >= max_triangles {
                    return Err(too_many_triangles_err(max_triangles));
                }
                out.push([
                    apply(m, v[tri[0] as usize]),
                    apply(m, v[tri[1] as usize]),
                    apply(m, v[tri[2] as usize]),
                ]);
            }
        }
        Some(Obj::Parts { parts, .. }) => {
            for (f, id, x) in parts {
                emit(
                    objs,
                    &(f.clone(), id.clone()),
                    &then(x, m),
                    out,
                    depth + 1,
                    cap,
                    max_triangles,
                )?;
            }
        }
        None => {}
    }
    Ok(())
}

fn read_3mf_from_archive<R: Read + std::io::Seek>(
    z: &mut zip::ZipArchive<R>,
    cap: usize,
    limits: ReadLimits,
) -> Result<Vec<Tri>, String> {
    let mut objs = HashMap::new();
    let mut items = Vec::new();
    let mut file_triangles = 0usize;
    let _guard = stream_zip_entries(
        z,
        limits,
        |n| n.to_ascii_lowercase().ends_with(".model"),
        |name, reader| {
            let its = parse_model_stream(
                name,
                reader,
                ModelParseMode::Full {
                    only_object_id: None,
                    keep_paint: false,
                },
                limits,
                &mut file_triangles,
                &mut objs,
                None,
            )?;
            if name.eq_ignore_ascii_case("3D/3dmodel.model") {
                items = its;
            }
            Ok(())
        },
    )?;

    let mut out = Vec::new();
    for (f, id, x) in &items {
        emit(
            &objs,
            &(f.clone(), id.clone()),
            x,
            &mut out,
            0,
            cap,
            limits.max_triangles,
        )?;
    }
    if out.is_empty() {
        return Err("No printable objects found in that .3mf.".into());
    }
    Ok(out)
}

/// The printable triangles of a `.3mf` from bytes, as placed on the plate(s).
pub fn read_3mf_bytes(bytes: &[u8], cap: usize) -> Result<Vec<Tri>, String> {
    read_3mf_bytes_with_limits(bytes, cap, ReadLimits::default())
}

pub(crate) fn read_3mf_bytes_with_limits(
    bytes: &[u8],
    cap: usize,
    limits: ReadLimits,
) -> Result<Vec<Tri>, String> {
    let cursor = std::io::Cursor::new(bytes);
    let mut z =
        zip::ZipArchive::new(cursor).map_err(|_| "That .3mf couldn't be read.".to_string())?;
    read_3mf_from_archive(&mut z, cap, limits)
}

/// The printable triangles of a `.3mf` as placed on the plate(s).
pub fn read_3mf(path: &Path, cap: usize) -> Result<Vec<Tri>, String> {
    read_3mf_with_limits(path, cap, ReadLimits::default())
}

pub(crate) fn read_3mf_with_limits(
    path: &Path,
    cap: usize,
    limits: ReadLimits,
) -> Result<Vec<Tri>, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut z =
        zip::ZipArchive::new(file).map_err(|_| "That .3mf couldn't be read.".to_string())?;
    read_3mf_from_archive(&mut z, cap, limits)
}

/// Triangles of an STL or 3MF file, at most `cap` (big models are
/// simplified, enough to look at).
pub fn read_any(path: &Path, cap: usize) -> Result<(Vec<Tri>, bool), String> {
    read_any_with_limits(path, cap, ReadLimits::default())
}

pub(crate) fn read_any_with_limits(
    path: &Path,
    cap: usize,
    limits: ReadLimits,
) -> Result<(Vec<Tri>, bool), String> {
    let lower = path.to_string_lossy().to_ascii_lowercase();
    let tris = if lower.ends_with(".stl") {
        crate::pictures::read_stl(&std::fs::read(path).map_err(|e| e.to_string())?)
    } else if lower.ends_with(".3mf") {
        read_3mf_with_limits(path, usize::MAX, limits)?
    } else if lower.ends_with(".obj") {
        read_obj(&std::fs::read_to_string(path).map_err(|e| e.to_string())?)
    } else {
        return Err(
            "SpoolBook can show STL, OBJ and 3MF files. STEP needs a CAD program for now.".into(),
        );
    };
    if tris.is_empty() {
        return Err("No triangles found in that file.".into());
    }
    Ok(thin_tris(tris, cap))
}

/// A Wavefront OBJ's faces (fans for polygons).
pub fn read_obj(text: &str) -> Vec<Tri> {
    let mut v: Vec<[f32; 3]> = Vec::new();
    let mut out = Vec::new();
    for line in text.lines() {
        let mut it = line.split_whitespace();
        match it.next() {
            Some("v") => {
                let p: Vec<f32> = it.take(3).filter_map(|x| x.parse().ok()).collect();
                if p.len() == 3 {
                    v.push([p[0], p[1], p[2]]);
                }
            }
            Some("f") => {
                let idx: Vec<usize> = it
                    .filter_map(|x| x.split('/').next()?.parse::<i64>().ok())
                    .filter_map(|i| {
                        if i > 0 {
                            Some(i as usize - 1)
                        } else if i < 0 {
                            v.len().checked_sub((-i) as usize)
                        } else {
                            None
                        }
                    })
                    .collect();
                for k in 1..idx.len().saturating_sub(1) {
                    if let (Some(a), Some(b), Some(c)) =
                        (v.get(idx[0]), v.get(idx[k]), v.get(idx[k + 1]))
                    {
                        out.push([*a, *b, *c]);
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// Flat little-endian f32s, nine per triangle, for the viewer.
pub fn to_bytes(tris: &[Tri]) -> Vec<u8> {
    let mut b = Vec::with_capacity(tris.len() * 36);
    for t in tris {
        for p in t {
            for c in p {
                b.extend_from_slice(&c.to_le_bytes());
            }
        }
    }
    b
}

/// Size of the model in mm (x, y, z).
pub fn size_of(tris: &[Tri]) -> [f32; 3] {
    let (mut lo, mut hi) = ([f32::MAX; 3], [f32::MIN; 3]);
    for t in tris {
        for p in t {
            for k in 0..3 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
    }
    [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comments_and_endless_tags() {
        let mesh = |inside: &str| {
            format!(
                "<?xml version=\"1.0\" note='it's'?><model><resources><object id=\"1\">{inside}<mesh><vertices>\
                 <vertex x=\"0\" y=\"0\" z=\"0\"/><vertex x=\"9\" y=\"0\" z=\"0\"/><vertex x=\"0\" y=\"9\" z=\"0\"/>\
                 </vertices><triangles><triangle v1=\"0\" v2=\"1\" v3=\"2\"/></triangles></mesh></object></resources>\
                 <build><item objectid=\"1\"/></build></model>"
            )
        };
        let read = |text: &str, chunk: usize| {
            let limits = ReadLimits { stream_chunk_bytes: chunk, ..ReadLimits::default() };
            let (mut out, mut n) = (HashMap::new(), 0);
            let mode = ModelParseMode::Full { only_object_id: None, keep_paint: true };
            parse_model_stream("m", &mut text.as_bytes(), mode, limits, &mut n, &mut out, None)
                .map(|items| (items.len(), n, out.len()))
        };
        for inside in [
            "",
            "<!-- Bob's part -->",
            "<!-- 5\" > 4 <object id=\"9\"> -- -->",
            "<!---->",
            "<![CDATA[ it's <mesh> ]] > ]]>",
        ] {
            for chunk in [1, 2, 3, 7, 65536] {
                assert_eq!(read(&mesh(inside), chunk), Ok((1, 1, 1)), "{inside} in pieces of {chunk}");
            }
        }
        // A comment that never ends hides the rest, without holding it in memory.
        assert_eq!(read(&mesh("<!-- open"), 5), Ok((0, 0, 0)));
        let endless = format!("<model><x a=\"{}", "x".repeat(MAX_TAG_BYTES + 200_000));
        assert!(read(&endless, 65536).unwrap_err().contains("couldn't be read"));
    }

    #[test]
    fn components_and_build_items_place_objects() {
        let obj = r#"<model><resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources></model>"#;
        let main = r#"<model><resources><object id="2" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 10 0 0"/></components></object></resources><build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 100 100 0" printable="1"/></build></model>"#;
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("a.3mf");
        std::fs::write(
            &p,
            spoolbook_slicers::project::zip_deflated(&[
                ("3D/3dmodel.model", main.as_bytes()),
                ("3D/Objects/object_1.model", obj.as_bytes()),
            ]),
        )
        .unwrap();
        let t = read_3mf(&p, 100).unwrap();
        assert_eq!(t.len(), 1);
        assert_eq!(t[0][1], [111.0, 100.0, 0.0]);
        assert_eq!(
            read_obj("v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n").len(),
            2
        );
        assert_eq!(size_of(&t), [1.0, 1.0, 0.0]);
    }

    #[test]
    fn stream_parser_matches_parse_model_on_all_fixtures() {
        let fixtures_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures");
        let mut checked = 0usize;
        for entry in std::fs::read_dir(&fixtures_dir).unwrap() {
            let p = entry.unwrap().path();
            if p.extension().and_then(|e| e.to_str()) != Some("3mf") {
                continue;
            }
            let file = std::fs::File::open(&p).unwrap();
            let mut z = zip::ZipArchive::new(file).unwrap();
            for i in 0..z.len() {
                let mut f = z.by_index(i).unwrap();
                let Ok(raw_name) = f.name() else { continue };
                let Some(clean) = safe_zip_entry_name(&raw_name) else {
                    continue;
                };
                if f.enclosed_name().is_none() || !clean.to_ascii_lowercase().ends_with(".model") {
                    continue;
                }
                // Skip the 257 MB all-spaces entry in zip_safety.3mf for the in-memory legacy parse.
                if f.size() > 10 << 20 {
                    continue;
                }
                let mut bytes = Vec::new();
                f.read_to_end(&mut bytes).unwrap();
                let text = std::str::from_utf8(&bytes).unwrap();

                let mut ref_objs = HashMap::new();
                let ref_items = parse_model(&clean, text, &mut ref_objs);

                let mut stream_objs = HashMap::new();
                let mut file_tris = 0usize;
                let mut cursor = std::io::Cursor::new(&bytes);
                let stream_items = parse_model_stream(
                    &clean,
                    &mut cursor,
                    ModelParseMode::Full {
                        only_object_id: None,
                        keep_paint: true,
                    },
                    ReadLimits::default(),
                    &mut file_tris,
                    &mut stream_objs,
                    None,
                )
                .unwrap();

                assert_eq!(stream_items, ref_items, "{:?} {}", p.file_name(), clean);
                assert_eq!(stream_objs.len(), ref_objs.len());
                for (k, ref_obj) in &ref_objs {
                    let s_obj = stream_objs.get(k).expect("missing object in stream");
                    match (ref_obj, s_obj) {
                        (
                            Obj::Mesh {
                                verts: rv,
                                tris: rt,
                                tri_paint: rp,
                                name: rn,
                                pid: rpid,
                                pindex: rpi,
                                tri_mat: rm,
                                ..
                            },
                            Obj::Mesh {
                                verts: sv,
                                tris: st,
                                tri_paint: sp,
                                name: sn,
                                pid: spid,
                                pindex: spi,
                                tri_mat: sm,
                                ..
                            },
                        ) => {
                            assert_eq!(sv, rv);
                            assert_eq!(st, rt);
                            assert_eq!(sp, rp);
                            assert_eq!(sn, rn);
                            assert_eq!(spid, rpid);
                            assert_eq!(spi, rpi);
                            assert_eq!(sm, rm);
                        }
                        (
                            Obj::Parts {
                                parts: rp,
                                name: rn,
                            },
                            Obj::Parts {
                                parts: sp,
                                name: sn,
                            },
                        ) => {
                            assert_eq!(sp, rp);
                            assert_eq!(sn, rn);
                        }
                        _ => panic!("mismatched Obj variant for {k:?}"),
                    }
                }
                checked += 1;
            }
        }
        assert!(checked >= 4, "expected at least 4 fixture .model entries, got {checked}");
    }

    #[test]
    fn stream_parser_handles_tag_and_utf8_emoji_cut_at_every_byte_boundary() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<model><metadata name="Application">BambuStudio 🦊</metadata>
<resources><object id="1" name="Cat 🐱 café" type="model"><mesh>
<vertices><vertex x="0" y="0" z="0"/><vertex x="10.5" y="0" z="0"/><vertex x="0" y="10.5" z="2.5"/></vertices>
<triangles><triangle v1="0" v2="1" v3="2" paint_color="0FFC"/></triangles>
</mesh></object></resources>
<build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 5 6 7" printable="1"/></build></model>"#;
        let bytes = xml.as_bytes();

        // Test splitting the stream at EVERY single byte offset (two-chunk reader)
        // as well as tiny uniform chunk sizes (1, 2, 3, 4, 7 bytes).
        struct SplitReader<'a> {
            data: &'a [u8],
            pos: usize,
            cut: usize,
        }
        impl Read for SplitReader<'_> {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                if self.pos >= self.data.len() {
                    return Ok(0);
                }
                let end = if self.pos < self.cut {
                    self.cut.min(self.data.len())
                } else {
                    self.data.len()
                };
                let n = (end - self.pos).min(buf.len());
                buf[..n].copy_from_slice(&self.data[self.pos..self.pos + n]);
                self.pos += n;
                Ok(n)
            }
        }

        let check = |reader: &mut dyn Read, chunk_bytes: usize, label: &str| {
            let mut objs = HashMap::new();
            let mut tris = 0usize;
            let mut meta = ModelStreamMeta {
                capture_slicer: true,
                ..Default::default()
            };
            let limits = ReadLimits {
                stream_chunk_bytes: chunk_bytes,
                ..Default::default()
            };
            let items = parse_model_stream(
                "3D/3dmodel.model",
                reader,
                ModelParseMode::Full {
                    only_object_id: None,
                    keep_paint: true,
                },
                limits,
                &mut tris,
                &mut objs,
                Some(&mut meta),
            )
            .unwrap_or_else(|e| panic!("{label}: {e}"));
            assert_eq!(meta.slicer.as_deref(), Some("bambu-studio"), "{label}");
            assert_eq!(items.len(), 1, "{label}");
            assert_eq!(items[0].2[9..12], [5.0, 6.0, 7.0], "{label}");
            let Some(Obj::Mesh {
                verts,
                tris: t,
                tri_paint,
                name,
                ..
            }) = objs.get(&("3D/3dmodel.model".to_string(), "1".to_string()))
            else {
                panic!("{label}: missing mesh");
            };
            assert_eq!(name.as_deref(), Some("Cat 🐱 café"), "{label}");
            assert_eq!(verts.len(), 3, "{label}");
            assert_eq!(t, &vec![[0, 1, 2]], "{label}");
            assert_eq!(tri_paint.get(0), Some((0, "0FFC")), "{label}");
        };

        for cut in 1..bytes.len() {
            let mut r = SplitReader {
                data: bytes,
                pos: 0,
                cut,
            };
            check(&mut r, 64 * 1024, &format!("cut={cut}"));
        }
        for chunk in [1, 2, 3, 4, 7] {
            let mut r = std::io::Cursor::new(bytes);
            check(&mut r, chunk, &format!("chunk={chunk}"));
        }
    }

    #[test]
    fn enforces_actual_unpacked_size_even_when_zip_header_lies_and_triangle_limit() {
        let model = r#"<model><resources><object id="1" type="model"><mesh>
<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>
<triangles>
<triangle v1="0" v2="1" v3="2"/>
<triangle v1="0" v2="1" v3="2"/>
<triangle v1="0" v2="1" v3="2"/>
</triangles></mesh></object></resources><build><item objectid="1" printable="1"/></build></model>"#;
        let zip_bytes = spoolbook_slicers::project::zip_deflated(&[(
            "3D/3dmodel.model",
            model.as_bytes(),
        )]);

        let patch_uncompressed = |src: &[u8], fake_size: u32| -> Vec<u8> {
            let mut out = src.to_vec();
            let real_len = (model.len() as u32).to_le_bytes();
            let fake_len = fake_size.to_le_bytes();
            let mut patched = 0usize;
            for i in 0..out.len().saturating_sub(4) {
                if out[i..i + 4] == real_len {
                    out[i..i + 4].copy_from_slice(&fake_len);
                    patched += 1;
                }
            }
            assert!(patched >= 2, "expected to patch local & central uncompressed sizes");
            out
        };

        // 1) Entry over limit (parameterized small limit).
        let small_entry = ReadLimits {
            max_model_entry_bytes: 100,
            stream_chunk_bytes: 32,
            ..Default::default()
        };
        let err = read_3mf_bytes_with_limits(&zip_bytes, usize::MAX, small_entry).unwrap_err();
        assert!(err.contains("too large"), "{err}");

        // 2a) Zip header claims a tiny size (150 < real ~310), limit is 100 -> CountingReader catches it.
        let lying_small = patch_uncompressed(&zip_bytes, 150);
        let err_lying = read_3mf_bytes_with_limits(&lying_small, usize::MAX, small_entry).unwrap_err();
        assert!(err_lying.contains("too large"), "{err_lying}");

        // 2b) Zip header claims a huge size (2 GB) when actual unpacked size is ~310 bytes ->
        // NOT rejected by header size when actual size is under limit (counted while reading).
        let lying_huge = patch_uncompressed(&zip_bytes, 2_000_000_000);
        let ok_limits = ReadLimits {
            max_model_entry_bytes: 1024,
            max_total_bytes: 1024,
            ..Default::default()
        };
        let tris = read_3mf_bytes_with_limits(&lying_huge, usize::MAX, ok_limits).unwrap();
        assert_eq!(tris.len(), 3);

        // 3) Total unpacked bytes across two entries exceeds max_total_bytes even though each entry fits.
        let two_entries = spoolbook_slicers::project::zip_deflated(&[
            ("3D/3dmodel.model", model.as_bytes()),
            ("3D/Objects/extra.model", model.as_bytes()),
        ]);
        let tight_total = ReadLimits {
            max_model_entry_bytes: 500,
            max_total_bytes: 500,
            ..Default::default()
        };
        let err_total = read_3mf_bytes_with_limits(&two_entries, usize::MAX, tight_total).unwrap_err();
        assert!(err_total.contains("too large"), "{err_total}");

        // 4) Too many triangles (limit = 2, file has 3).
        let small_tris = ReadLimits {
            max_triangles: 2,
            ..Default::default()
        };
        let err_tris = read_3mf_bytes_with_limits(&zip_bytes, usize::MAX, small_tris).unwrap_err();
        assert!(err_tris.contains("too many triangles"), "{err_tris}");
    }
}

#[cfg(test)]
mod simplify_tests {
    use super::*;

    /// A ball of `2 * n * n` triangles, radius 10.
    fn ball(n: usize) -> Vec<Tri> {
        let at = |i: usize, j: usize| {
            let (u, v) = (
                i as f32 / n as f32 * std::f32::consts::TAU,
                j as f32 / n as f32 * std::f32::consts::PI,
            );
            [
                10.0 * u.cos() * v.sin(),
                10.0 * u.sin() * v.sin(),
                10.0 * v.cos(),
            ]
        };
        (0..n * n)
            .flat_map(|k| {
                let (i, j) = (k / n, k % n);
                let q = [
                    at(i, j),
                    at(i, j + 1),
                    at((i + 1) % n, j + 1),
                    at((i + 1) % n, j),
                ];
                [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]
            })
            .collect()
    }

    fn area(tris: &[Tri]) -> f64 {
        tris.iter()
            .map(|t| {
                let e = |a: usize| [0, 1, 2].map(|k| f64::from(t[a][k] - t[0][k]));
                let (u, v) = (e(1), e(2));
                let c = [
                    u[1] * v[2] - u[2] * v[1],
                    u[2] * v[0] - u[0] * v[2],
                    u[0] * v[1] - u[1] * v[0],
                ];
                (c[0] * c[0] + c[1] * c[1] + c[2] * c[2]).sqrt() / 2.0
            })
            .sum()
    }

    #[test]
    fn a_big_mesh_keeps_its_surface_and_colors() {
        let full = ball(300);
        // The upper half has color 2, the lower half color 1.
        let colors: Vec<u8> = full
            .iter()
            .map(|t| if t[0][2] > 0.0 { 2 } else { 1 })
            .collect();
        let (tris, colors, thinned) = thin_tris_with_colors(full.clone(), Some(colors), 9_000);
        let colors = colors.unwrap();
        assert!(thinned);
        assert!(tris.len() <= 9_000 && tris.len() > 4_500, "{}", tris.len());
        assert_eq!(tris.len(), colors.len());
        // Every 20th triangle would have kept 5%.
        assert!(
            area(&tris) > 0.97 * area(&full),
            "{} of {}",
            area(&tris),
            area(&full)
        );
        for (t, c) in tris.iter().zip(&colors) {
            let z = (t[0][2] + t[1][2] + t[2][2]) / 3.0;
            assert!(
                z.abs() < 1.0 || (z > 0.0) == (*c == 2),
                "color {c} at height {z}"
            );
        }
    }

    #[test]
    fn meshes_that_cannot_be_merged_still_fit() {
        let same = vec![[[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]; 100];
        assert_eq!(thin_tris(same, 30).0.len(), 25);
        let mut broken = ball(20);
        broken[3][1][0] = f32::NAN;
        assert!(thin_tris(broken, 100).0.len() <= 100);
        let point = vec![[[1.0f32; 3]; 3]; 50];
        assert!(thin_tris(point, 10).0.len() <= 10);
        assert_eq!(thin_tris(ball(10), 200), (ball(10), false));
    }
}
