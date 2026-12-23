//! What a `.3mf` says about itself (title, designer, license, plates, its
//! pictures), and covers for models that come without one: a simple shaded
//! render of an STL.

use std::fs::File;
use std::io::Read;
use std::path::Path;

/// What a `.3mf` carries besides the model.
#[derive(Debug, Default, Clone)]
pub struct MfInfo {
    pub title: Option<String>,
    pub designer: Option<String>,
    pub license: Option<String>,
    pub description: Option<String>,
    pub url: Option<String>,
    /// The slicer's picture of plate 1 (or the file's own thumbnail).
    pub thumbnail: Option<Vec<u8>>,
    /// The designer's photos (MakerWorld puts them under
    /// `Auxiliaries/Model Pictures/`): file name and bytes.
    pub pictures: Vec<(String, Vec<u8>)>,
    pub plates: Option<u32>,
    pub objects: Vec<String>,
}

const MAX_PICTURE: u64 = 20 << 20;

fn read_entry(z: &mut zip::ZipArchive<File>, name: &str, cap: u64) -> Option<Vec<u8>> {
    let f = z.by_name(name).ok()?;
    let mut out = Vec::new();
    f.take(cap).read_to_end(&mut out).ok()?;
    Some(out)
}

/// Reads a `.3mf`'s metadata and pictures without loading its meshes.
pub fn read_3mf(path: &Path) -> Result<MfInfo, String> {
    let file = File::open(path).map_err(|e| format!("Couldn't open {}: {e}", path.display()))?;
    let mut z = zip::ZipArchive::new(file)
        .map_err(|_| format!("{} isn't a readable .3mf (not a zip).", path.display()))?;
    let names: Vec<String> = z.file_names().filter_map(|n| Some(n.ok()?.into_owned())).collect();
    let mut info = MfInfo::default();

    // Metadata sits at the top of the model file; the meshes can be huge.
    if let Some(model) = read_entry(&mut z, "3D/3dmodel.model", 512 << 10) {
        let text = String::from_utf8_lossy(&model);
        let meta = |key: &str| metadata(&text, key);
        info.title = meta("Title");
        info.designer = meta("Designer")
            .or_else(|| meta("Author"))
            .or_else(|| meta("ProfileUserName"));
        info.license = meta("License");
        info.description = meta("Description")
            .map(|d| plain_text(&d, 2000))
            .filter(|d| !d.is_empty());
        info.url = meta("DesignModelId")
            .filter(|id| id.chars().all(|c| c.is_ascii_digit()) && !id.is_empty())
            .map(|id| format!("https://makerworld.com/en/models/{id}"))
            .or_else(|| meta("Origin").filter(|o| o.starts_with("https://")));
    }

    let thumbs = [
        "Metadata/plate_1.png",
        "Metadata/thumbnail.png",
        "Auxiliaries/.thumbnails/thumbnail_middle.png",
        "Auxiliaries/.thumbnails/thumbnail_3mf.png",
        "Metadata/plate_1_small.png",
    ];
    for t in thumbs {
        if let Some(name) = names.iter().find(|n| n.eq_ignore_ascii_case(t)) {
            if let Some(b) = read_entry(&mut z, &name.clone(), MAX_PICTURE) {
                info.thumbnail = Some(b);
                break;
            }
        }
    }

    for n in names
        .iter()
        .filter(|n| {
            n.starts_with("Auxiliaries/Model Pictures/") && crate::naming::role_of(n) == "image"
        })
        .take(30)
    {
        if let Some(b) = read_entry(&mut z, n, MAX_PICTURE) {
            let file = n.rsplit('/').next().unwrap_or(n).to_string();
            info.pictures.push((file, b));
        }
    }

    // Plates: the slicer writes a picture or a JSON per plate.
    let plate = names
        .iter()
        .filter_map(|n| {
            let rest = n.strip_prefix("Metadata/plate_")?;
            let (num, ext) = rest.split_once('.')?;
            (ext == "png" || ext == "json")
                .then(|| num.parse::<u32>().ok())
                .flatten()
        })
        .max();
    info.plates = plate;

    if let Some(cfg) = read_entry(&mut z, "Metadata/model_settings.config", 4 << 20) {
        let text = String::from_utf8_lossy(&cfg);
        for obj in text.split("<object ").skip(1).take(200) {
            let body = &obj[..obj.find("</object>").unwrap_or(obj.len())];
            if let Some(i) = body.find("key=\"name\" value=\"") {
                let rest = &body[i + 18..];
                if let Some(j) = rest.find('"') {
                    let name = unescape(&rest[..j]);
                    if !name.is_empty() {
                        info.objects.push(name);
                    }
                }
            }
        }
    }
    Ok(info)
}

fn metadata(text: &str, key: &str) -> Option<String> {
    let open = format!("<metadata name=\"{key}\"");
    let i = text.find(&open)? + open.len();
    let rest = &text[i..];
    let gt = rest.find('>')?;
    if rest[..gt].ends_with('/') {
        return None;
    }
    let body = &rest[gt + 1..];
    let end = body.find("</metadata>")?;
    let v = unescape(body[..end].trim());
    (!v.is_empty()).then_some(v)
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#10;", "\n")
        .replace("&amp;", "&")
}

/// Decodes HTML character references: named ones that turn up in model
/// descriptions, and numeric ones (`&#34;`, `&#x27;`).
pub fn decode_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        let tail = &rest[i..];
        // Look at bytes: a cut at a fixed length can land inside an emoji.
        let semi = tail.bytes().take(12).position(|b| b == b';');
        let decoded = semi.and_then(|j| {
            let name = &tail[1..j];
            let c = match name {
                "lt" => Some('<'),
                "gt" => Some('>'),
                "amp" => Some('&'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                "ndash" => Some('–'),
                "mdash" => Some('—'),
                "hellip" => Some('…'),
                "deg" => Some('°'),
                "times" => Some('×'),
                _ => name
                    .strip_prefix("#x")
                    .or_else(|| name.strip_prefix("#X"))
                    .and_then(|h| u32::from_str_radix(h, 16).ok())
                    .or_else(|| name.strip_prefix('#').and_then(|d| d.parse().ok()))
                    .and_then(char::from_u32),
            };
            c.map(|c| (c, j))
        });
        match decoded {
            Some((c, j)) => {
                out.push(c);
                rest = &tail[j + 1..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// HTML (MakerWorld descriptions) as plain text, at most `max` characters:
/// paragraphs and headings on their own lines, list items as "• ", links as
/// "text (address)". HTML that was escaped more than once is unescaped first.
pub fn plain_text(html: &str, max: usize) -> String {
    let mut html = html.to_string();
    for _ in 0..3 {
        if !(html.contains("&lt;") || html.contains("&amp;lt;")) {
            break;
        }
        html = decode_entities(&html);
    }
    let mut out = String::new();
    let mut in_tag = false;
    let mut tag = String::new();
    let mut href: Option<String> = None;
    let mut link_start = 0;
    for c in html.chars() {
        match c {
            '<' => {
                in_tag = true;
                tag.clear();
            }
            '>' if in_tag => {
                in_tag = false;
                let closing = tag.starts_with('/');
                let t = tag.trim_start_matches('/').trim().to_ascii_lowercase();
                let name = t.split(|c: char| c.is_whitespace() || c == '/').next().unwrap_or("").to_string();
                match name.as_str() {
                    "p" | "br" | "div" | "tr" | "ul" | "ol" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                        if !out.ends_with('\n') {
                            out.push('\n');
                        }
                    }
                    "li" if !closing => {
                        if !out.ends_with('\n') {
                            out.push('\n');
                        }
                        out.push_str("• ");
                    }
                    "a" if !closing => {
                        href = attr(&tag, "href");
                        link_start = out.len();
                    }
                    "a" => {
                        if let Some(h) = href.take() {
                            let h = decode_entities(&h);
                            let text = out[link_start..].trim().to_string();
                            if h.starts_with("http") && !text.is_empty() && text != h {
                                out.push_str(&format!(" ({h})"));
                            }
                        }
                    }
                    _ => {}
                }
            }
            _ if in_tag => tag.push(c),
            _ => out.push(c),
        }
    }
    let mut out = out;
    for _ in 0..2 {
        if !out.contains('&') {
            break;
        }
        out = decode_entities(&out);
    }
    let lines: Vec<String> = out
        .lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|l| !l.is_empty() && l != "•")
        .collect();
    let joined = lines.join("\n");
    if joined.chars().count() > max {
        let cut: String = joined.chars().take(max).collect();
        format!("{}…", cut.trim_end())
    } else {
        joined
    }
}

/// An attribute's value from a tag's inside (`a href="…"`).
fn attr(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let i = lower.find(&format!("{name}="))? + name.len() + 1;
    let rest = &tag[i..];
    let q = rest.chars().next()?;
    if q == '"' || q == '\'' {
        let body = &rest[1..];
        body.find(q).map(|j| body[..j].to_string())
    } else {
        Some(rest.split_whitespace().next().unwrap_or("").to_string())
    }
}

// ---- covers ------------------------------------------------------------------

/// A picture scaled to fit `max` pixels, as PNG.
pub fn thumbnail(bytes: &[u8], max: u32) -> Option<Vec<u8>> {
    let img = image::load_from_memory(bytes).ok()?;
    let img = if img.width() > max || img.height() > max {
        img.thumbnail(max, max)
    } else {
        img
    };
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

/// Renders a JPEG from `bytes`, optionally cropped to `[x, y, w, h]` fractions in `0..=1`.
pub fn crop_jpeg(bytes: &[u8], crop: Option<[f32; 4]>) -> Option<Vec<u8>> {
    let mut img = image::load_from_memory(bytes).ok()?;
    let (iw, ih) = (img.width(), img.height());
    if iw == 0 || ih == 0 {
        return None;
    }
    if let Some(c) = crop {
        let [cx, cy, cw, ch] = crate::record::clamp_crop(c);
        let px = ((cx * iw as f32).round() as u32).min(iw.saturating_sub(1));
        let py = ((cy * ih as f32).round() as u32).min(ih.saturating_sub(1));
        let pw = ((cw * iw as f32).round() as u32).max(1).min(iw - px);
        let ph = ((ch * ih as f32).round() as u32).max(1).min(ih - py);
        img = img.crop_imm(px, py, pw, ph);
    }
    let rgb = img.to_rgb8();
    let mut out = Vec::new();
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90);
    enc.encode_image(&rgb).ok()?;
    Some(out)
}

/// The triangles of an STL file (binary or text).
pub fn read_stl(bytes: &[u8]) -> Vec<[[f32; 3]; 3]> {
    let mut tris = Vec::new();
    if bytes.len() >= 84 {
        let n = u32::from_le_bytes([bytes[80], bytes[81], bytes[82], bytes[83]]) as usize;
        if n > 0 && 84 + n * 50 == bytes.len() {
            tris.reserve(n);
            for i in 0..n {
                let b = &bytes[84 + i * 50 + 12..84 + i * 50 + 48];
                let f = |k: usize| {
                    f32::from_le_bytes([b[k * 4], b[k * 4 + 1], b[k * 4 + 2], b[k * 4 + 3]])
                };
                tris.push([[f(0), f(1), f(2)], [f(3), f(4), f(5)], [f(6), f(7), f(8)]]);
            }
            return tris;
        }
    }
    let text = String::from_utf8_lossy(bytes);
    let mut cur: Vec<[f32; 3]> = Vec::with_capacity(3);
    for line in text.lines() {
        let mut it = line.split_whitespace();
        if it.next() != Some("vertex") {
            continue;
        }
        let v: Vec<f32> = it.filter_map(|x| x.parse().ok()).collect();
        if v.len() == 3 {
            cur.push([v[0], v[1], v[2]]);
            if cur.len() == 3 {
                tris.push([cur[0], cur[1], cur[2]]);
                cur.clear();
            }
        }
    }
    tris
}

/// A shaded picture of a mesh seen from the front, a little from above and
/// to the side, on a clear background (PNG, `size` pixels square).
pub fn render(tris: &[[[f32; 3]; 3]], size: u32) -> Option<Vec<u8>> {
    if tris.is_empty() {
        return None;
    }
    let (yaw, pitch) = ((-35f32).to_radians(), 28f32.to_radians());
    let (cy, sy, cp, sp) = (yaw.cos(), yaw.sin(), pitch.cos(), pitch.sin());
    // To the view: x right, y up, d away from the viewer.
    let view = |p: [f32; 3]| -> [f32; 3] {
        let a = cy * p[0] - sy * p[1];
        let b = sy * p[0] + cy * p[1];
        [a, p[2] * cp + b * sp, b * cp - p[2] * sp]
    };
    let vt: Vec<[[f32; 3]; 3]> = tris
        .iter()
        .map(|t| [view(t[0]), view(t[1]), view(t[2])])
        .collect();
    let (mut lo, mut hi) = ([f32::MAX; 2], [f32::MIN; 2]);
    for t in &vt {
        for v in t {
            if !v[0].is_finite() || !v[1].is_finite() || !v[2].is_finite() {
                continue;
            }
            lo = [lo[0].min(v[0]), lo[1].min(v[1])];
            hi = [hi[0].max(v[0]), hi[1].max(v[1])];
        }
    }
    let span = (hi[0] - lo[0]).max(hi[1] - lo[1]);
    if !(span > 0.0) {
        return None;
    }
    let s = size as f32;
    let scale = s * 0.88 / span;
    let off = [
        (s - (hi[0] - lo[0]) * scale) / 2.0,
        (s - (hi[1] - lo[1]) * scale) / 2.0,
    ];
    let to_px = |v: [f32; 3]| {
        [
            (v[0] - lo[0]) * scale + off[0],
            s - ((v[1] - lo[1]) * scale + off[1]),
            v[2],
        ]
    };
    let n = (size * size) as usize;
    let mut depth = vec![f32::MAX; n];
    let mut shade = vec![0f32; n];
    let light = {
        let l = [-0.45f32, 0.65, -0.62];
        let m = (l[0] * l[0] + l[1] * l[1] + l[2] * l[2]).sqrt();
        [l[0] / m, l[1] / m, l[2] / m]
    };
    for t in &vt {
        let [a, b, c] = *t;
        let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let mut nrm = [
            u[1] * w[2] - u[2] * w[1],
            u[2] * w[0] - u[0] * w[2],
            u[0] * w[1] - u[1] * w[0],
        ];
        let m = (nrm[0] * nrm[0] + nrm[1] * nrm[1] + nrm[2] * nrm[2]).sqrt();
        if !(m > 0.0) {
            continue;
        }
        nrm = [nrm[0] / m, nrm[1] / m, nrm[2] / m];
        // Faces turned away still get lit (STL normals and windings are often off).
        if nrm[2] > 0.0 {
            nrm = [-nrm[0], -nrm[1], -nrm[2]];
        }
        let lit =
            0.32 + 0.68 * (nrm[0] * light[0] + nrm[1] * light[1] + nrm[2] * light[2]).max(0.0);
        let (p0, p1, p2) = (to_px(a), to_px(b), to_px(c));
        let area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]);
        if area.abs() < 1e-9 {
            continue;
        }
        let x0 = p0[0].min(p1[0]).min(p2[0]).floor().max(0.0) as i64;
        let x1 = p0[0].max(p1[0]).max(p2[0]).ceil().min(s - 1.0) as i64;
        let y0 = p0[1].min(p1[1]).min(p2[1]).floor().max(0.0) as i64;
        let y1 = p0[1].max(p1[1]).max(p2[1]).ceil().min(s - 1.0) as i64;
        for y in y0..=y1 {
            for x in x0..=x1 {
                let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
                let w0 = ((p1[0] - px) * (p2[1] - py) - (p2[0] - px) * (p1[1] - py)) / area;
                let w1 = ((p2[0] - px) * (p0[1] - py) - (p0[0] - px) * (p2[1] - py)) / area;
                let w2 = 1.0 - w0 - w1;
                if w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4 {
                    continue;
                }
                let d = w0 * p0[2] + w1 * p1[2] + w2 * p2[2];
                let i = y as usize * size as usize + x as usize;
                if d < depth[i] {
                    depth[i] = d;
                    shade[i] = lit;
                }
            }
        }
    }
    let base = [150f32, 172.0, 198.0];
    let mut img = image::RgbaImage::new(size, size);
    for (i, px) in img.pixels_mut().enumerate() {
        if depth[i] < f32::MAX {
            let l = shade[i];
            *px = image::Rgba([
                (base[0] * l) as u8,
                (base[1] * l) as u8,
                (base[2] * l) as u8,
                255,
            ]);
        }
    }
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut out, image::ImageFormat::Png)
        .ok()?;
    Some(out.into_inner())
}

/// A rendered cover for a model file SpoolBook can read (STL, OBJ, 3MF),
/// when it's under `max_bytes`.
pub fn render_file(path: &Path, size: u32, max_bytes: u64) -> Option<Vec<u8>> {
    if std::fs::metadata(path).ok()?.len() > max_bytes {
        return None;
    }
    let (tris, _) = crate::mesh::read_any(path, 400_000).ok()?;
    render(&tris, size)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_text_stl_and_renders() {
        let stl = "solid t\n facet normal 0 0 1\n outer loop\n vertex 0 0 0\n vertex 10 0 0\n vertex 0 10 5\n endloop\n endfacet\nendsolid t\n";
        let tris = read_stl(stl.as_bytes());
        assert_eq!(tris.len(), 1);
        let png = render(&tris, 64).unwrap();
        let img = image::load_from_memory(&png).unwrap().to_rgba8();
        assert!(img.pixels().any(|p| p[3] == 255), "something is drawn");
        assert!(
            img.pixels().any(|p| p[3] == 0),
            "the background stays clear"
        );
    }

    #[test]
    fn descriptions_become_plain_text() {
        assert_eq!(
            plain_text("<p>Hello &nbsp;<b>there</b></p><p>Line 2</p>", 100),
            "Hello there\nLine 2"
        );
        // MakerWorld: HTML escaped twice, with lists, headings and links.
        let twice = "&amp;lt;p&amp;gt;&amp;lt;strong&amp;gt;A 7&amp;amp;#34; scale.&amp;lt;/strong&amp;gt;&amp;lt;/p&amp;gt;&amp;lt;h3&amp;gt;Parts list&amp;lt;/h3&amp;gt;&amp;lt;ul&amp;gt;&amp;lt;li&amp;gt;&amp;lt;a href=&amp;#34;https://w.com/x&amp;#34;&amp;gt;Board&amp;lt;/a&amp;gt; one&amp;lt;/li&amp;gt;&amp;lt;li&amp;gt;Reader&amp;lt;/li&amp;gt;&amp;lt;/ul&amp;gt;&amp;lt;p&amp;gt;&amp;amp;nbsp;&amp;lt;/p&amp;gt;";
        assert_eq!(plain_text(&unescape(twice), 1000), "A 7\" scale.\nParts list\n• Board (https://w.com/x) one\n• Reader");
        assert_eq!(decode_entities("a &#34;b&#x27; &bogus; &"), "a \"b' &bogus; &");
        assert_eq!(plain_text("abcdef", 3), "abc…");
        // An emoji 12 bytes after a bare "&" (a MakerWorld model that couldn't be imported).
        assert_eq!(decode_entities("& links: 🌐 site &amp; more"), "& links: 🌐 site & more");
        let t = r#"<model><metadata name="Title">Swing &amp; Bin</metadata><metadata name="Designer">Lundo</metadata><metadata name="License"/></model>"#;
        assert_eq!(metadata(t, "Title").as_deref(), Some("Swing & Bin"));
        assert_eq!(metadata(t, "License"), None);
    }

    #[test]
    fn thumbnail_reads_webp_and_gif() {
        let img = image::DynamicImage::new_rgb8(4, 4);
        for f in [image::ImageFormat::WebP, image::ImageFormat::Gif] {
            let mut b = std::io::Cursor::new(Vec::new());
            img.write_to(&mut b, f).expect("encode");
            assert!(thumbnail(&b.into_inner(), 480).is_some(), "{f:?} cover pictures must make a grid picture");
        }
    }
}
