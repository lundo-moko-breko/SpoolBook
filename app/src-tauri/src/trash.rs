//! Unified library Trash (Media + Vault files).
//!
//! - Media delete moves pictures or timelapses (sidecar + frames + exported video)
//!   into `<library>/.trash/media/<id>/` with a manifest so they can be restored
//!   and re-linked to their print record (30-day automatic purge).
//! - Vault trashed files live in each model's `.spoolbook/trash/` (via `spoolbook_vault::files`)
//!   and are kept until explicitly deleted or emptied.
//! - Listing, restoring, permanently deleting, and emptying Trash are **owner-only**.
//! - Deleting Media is owner-only by default, with an opt-in setting (`phone_media_delete`)
//!   for paired phones/tablets; Hub viewers, slicers, and familiars are always denied.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use spoolbook_core::library::{now_rfc3339, to_pretty, RecordKind};
use spoolbook_vault as vault;
use std::sync::Arc;

use tauri::State;

use crate::{AppState, CmdResult};

pub const KEEP_DAYS: i64 = 30;
const KEEP_SECS: i64 = KEEP_DAYS * 86_400;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ClearedPrintLink {
    print_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    picture: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    timelapse: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct MediaTrashManifest {
    id: String,
    /// `"media_picture"` or `"media_timelapse"`.
    kind: String,
    title: String,
    from: String,
    deleted_at: String,
    size: u64,
    original_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    thumbnail_rel: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    print_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cleared_print: Option<ClearedPrintLink>,
}

/// One row shown on the unified Tools › Trash page.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrashItem {
    pub id: String,
    /// `"vault_model"`, `"vault_file"`, `"media_picture"`, `"media_timelapse"`, or `"unknown"`.
    pub kind: String,
    pub title: String,
    pub from: String,
    pub deleted_at: String,
    /// Remaining days before auto-purge for Media items; `None` for Vault items and unknown entries.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub days_left: Option<i64>,
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trash_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked: Option<bool>,
}

/// Response returned by `trash_list`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrashListResponse {
    pub items: Vec<TrashItem>,
    /// Deduplicated resized cover thumbnails keyed by `artifact_id` for Vault items.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub covers: HashMap<String, String>,
    /// Non-fatal Vault store error (e.g. unreachable external drive), while Media trash is still listed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vault_error: Option<String>,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn lib_root(state: &AppState) -> CmdResult<PathBuf> {
    state
        .settings
        .lock()
        .unwrap()
        .library_path
        .clone()
        .map(PathBuf::from)
        .ok_or_else(|| "No library is open.".into())
}

fn device_name(state: &AppState) -> String {
    let name = state.settings.lock().unwrap().device_id.clone();
    if name.is_empty() {
        "desktop".into()
    } else {
        name
    }
}

fn media_trash_root(root: &Path) -> PathBuf {
    root.join(".trash").join("media")
}

fn days_left_from(deleted_at: &str, now_secs: i64) -> i64 {
    let Some(del_secs) = crate::media::parse_rfc3339_secs(deleted_at) else {
        return KEEP_DAYS;
    };
    let elapsed = (now_secs - del_secs).max(0);
    let remaining = (KEEP_SECS - elapsed).max(0);
    (remaining + 86_399) / 86_400
}

fn is_expired(deleted_at: &str, now_secs: i64) -> bool {
    let Some(del_secs) = crate::media::parse_rfc3339_secs(deleted_at) else {
        return false;
    };
    now_secs - del_secs > KEEP_SECS
}

fn now_unix_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn read_phone_media_delete(state: &AppState) -> bool {
    crate::watching::load_settings(state)
        .map(|(s, _)| s.phone_media_delete)
        .unwrap_or(false)
}

/// Checks whether the caller (`device == None` for local desktop owner, `Some` for Hub client)
/// is allowed to move Media items to Trash.
pub(crate) fn check_media_delete_allowed(state: &AppState, device: Option<&Value>) -> CmdResult<()> {
    let Some(dev) = device else {
        return Ok(());
    };
    let kind = dev.get("kind").and_then(Value::as_str);
    match kind {
        Some("viewer") | Some("slicer") | Some("familiar") => {
            Err("Only the library owner can delete media.".into())
        }
        _ => {
            if read_phone_media_delete(state) {
                Ok(())
            } else {
                Err("Deleting media from a paired phone is turned off in Settings.".into())
            }
        }
    }
}

/// Owner-only guard for Trash management (list, restore, delete now, empty).
pub(crate) fn require_owner(device: Option<&Value>) -> CmdResult<()> {
    if device.is_some() {
        return Err("Only the computer that keeps the library can manage Trash.".into());
    }
    Ok(())
}

fn safe_trash_id(id: &str) -> CmdResult<()> {
    if id.is_empty()
        || id.contains('/')
        || id.contains('\\')
        || id.contains("..")
        || id.starts_with('.')
    {
        return Err("Invalid trash item id.".into());
    }
    Ok(())
}

/// Validates a relative path under `media/` for Trash operations:
/// accepts any `.jpg`/`.m4v` accepted by `media::validate_media_path`,
/// any timelapse folder accepted by `media::validate_timelapse_folder`,
/// or a 4-segment `.json` sidecar (`media/<comp>/<yyyy>/<name>.json`).
fn validate_media_trash_path(path: &str) -> CmdResult<()> {
    if crate::media::validate_media_path(path).is_ok()
        || crate::media::validate_timelapse_folder(path).is_ok()
    {
        return Ok(());
    }
    if path.is_empty()
        || path.contains('\\')
        || path.contains('\0')
        || path.contains(':')
    {
        return Err("Invalid media path.".into());
    }
    let parts: Vec<&str> = path.split('/').collect();
    if parts.len() != 4 || parts[0] != "media" {
        return Err("Invalid media path.".into());
    }
    if parts
        .iter()
        .any(|p| p.is_empty() || *p == "." || *p == "..")
    {
        return Err("Invalid media path.".into());
    }
    let name = parts[3];
    if name.ends_with(".json") && !name.starts_with('.') && name.len() > 5 {
        return Ok(());
    }
    Err("Invalid media path.".into())
}

fn move_file_or_copy(src: &Path, dst: &Path) -> CmdResult<()> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    if fs::rename(src, dst).is_ok() {
        return Ok(());
    }
    if let Err(e) = fs::copy(src, dst) {
        let _ = fs::remove_file(dst);
        return Err(err(e));
    }
    if let Err(e) = fs::remove_file(src) {
        // A network drive can report an error after removing the file, so drop
        // the copy only when the original is certainly still there.
        if src.is_file() {
            let _ = fs::remove_file(dst);
            return Err(err(e));
        }
    }
    Ok(())
}

fn is_os_junk_name(name: &str) -> bool {
    name == ".DS_Store" || name.starts_with("._") || name == "Thumbs.db" || name == "@eaDir"
}

fn dir_size(p: &Path) -> u64 {
    let Ok(md) = fs::symlink_metadata(p) else { return 0 };
    if md.file_type().is_symlink() {
        return 0;
    }
    if md.is_file() {
        return md.len();
    }
    let Ok(rd) = fs::read_dir(p) else { return 0 };
    let mut total = 0u64;
    for entry in rd.flatten() {
        total += dir_size(&entry.path());
    }
    total
}

/// Recursively collects regular files under `base/rel_prefix`, skipping symlinks
/// and OS junk files (`.DS_Store`, `._*`, `Thumbs.db`, `@eaDir`), and propagating
/// any directory read or metadata errors.
fn collect_rel_files(base: &Path, rel_prefix: &str, out: &mut Vec<String>) -> CmdResult<()> {
    let full = base.join(rel_prefix);
    let md = fs::symlink_metadata(&full).map_err(err)?;
    if md.file_type().is_symlink() {
        return Ok(());
    }
    if md.is_file() {
        out.push(rel_prefix.to_string());
        return Ok(());
    }
    if !md.is_dir() {
        return Ok(());
    }
    let rd = fs::read_dir(&full).map_err(err)?;
    let mut entries = Vec::new();
    for entry in rd {
        entries.push(entry.map_err(err)?);
    }
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().to_string();
        if is_os_junk_name(&name) {
            continue;
        }
        let child_rel = format!("{rel_prefix}/{name}");
        collect_rel_files(base, &child_rel, out)?;
    }
    Ok(())
}

/// Removes empty directories bottom-up using `fs::remove_dir` only, cleaning up
/// known OS junk entries (`.DS_Store`, `._*`, `Thumbs.db`, `@eaDir`) so they don't
/// strand an otherwise-empty timelapse folder, while preserving any real extra files.
fn remove_empty_dirs_bottom_up(dir: &Path) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if let Ok(md) = fs::symlink_metadata(&p) {
            if is_os_junk_name(&name) {
                if name == "@eaDir" && md.is_dir() {
                    let _ = fs::remove_dir_all(&p);
                } else if !md.is_dir() {
                    let _ = fs::remove_file(&p);
                }
                continue;
            }
            if md.is_dir() {
                remove_empty_dirs_bottom_up(&p);
            }
        }
    }
    let _ = fs::remove_dir(dir);
}

fn encode_thumb_data_url(path: &Path) -> Option<String> {
    let bytes = fs::read(path).ok()?;
    let png = vault::pictures::thumbnail(&bytes, 320)?;
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&png)
    ))
}

fn write_manifest_atomic(entry_dir: &Path, manifest: &MediaTrashManifest) -> CmdResult<()> {
    let bytes = to_pretty(manifest).map_err(err)?;
    let tmp = entry_dir.join("manifest.json.tmp");
    let dst = entry_dir.join("manifest.json");
    fs::write(&tmp, bytes).map_err(err)?;
    fs::rename(&tmp, &dst).map_err(err)?;
    Ok(())
}

fn prune_expired_media_trash(root: &Path, now_secs: i64) {
    let dir = media_trash_root(root);
    let Ok(rd) = fs::read_dir(&dir) else { return };
    for entry in rd.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let manifest_path = p.join("manifest.json");
        if let Ok(bytes) = fs::read(&manifest_path) {
            if let Ok(m) = serde_json::from_slice::<MediaTrashManifest>(&bytes) {
                if is_expired(&m.deleted_at, now_secs) {
                    let _ = fs::remove_dir_all(&p);
                }
            }
        }
    }
}

/// Clears direct media fields on a `RecordKind::Print` record if present, returning
/// what was cleared so Restore can put it back.
fn clear_print_links(
    state: &AppState,
    print_id: &str,
    is_timelapse: bool,
    original_paths: &[String],
) -> Option<ClearedPrintLink> {
    let rec = {
        let lib = state.library.read().unwrap();
        let lib = lib.as_ref()?;
        let (recs, _) = lib.list_records(RecordKind::Print).ok()?;
        recs.into_iter()
            .find(|r| r.record.get("id").and_then(Value::as_str) == Some(print_id))?
    };
    let mut v = rec.record.clone();
    let obj = v.as_object_mut()?;
    let mut cleared_pic = None;
    let mut cleared_tl = None;
    if !is_timelapse {
        if let Some(p) = obj.get("picture").cloned() {
            if p.as_str().is_some_and(|s| original_paths.iter().any(|o| o == s)) {
                cleared_pic = obj.remove("picture");
            }
        }
    } else if let Some(t) = obj.get("timelapse").cloned() {
        if t.as_str().is_some_and(|s| original_paths.iter().any(|o| o.starts_with(s) || s.starts_with(o))) {
            cleared_tl = obj.remove("timelapse");
        }
    }
    if cleared_pic.is_none() && cleared_tl.is_none() {
        return None;
    }
    obj.remove("updated_at");
    obj.remove("updated_by");
    let dev = device_name(state);
    let lib = state.library.read().unwrap();
    if let Some(lib) = lib.as_ref() {
        let _ = lib.save_record(RecordKind::Print, v, Some(&rec.path), Some(rec.version.clone()), &dev);
    }
    Some(ClearedPrintLink {
        print_id: print_id.to_string(),
        picture: cleared_pic,
        timelapse: cleared_tl,
    })
}

fn restore_print_links(state: &AppState, cleared: &ClearedPrintLink) {
    let rec = {
        let lib = state.library.read().unwrap();
        let Some(lib) = lib.as_ref() else { return };
        let Ok((recs, _)) = lib.list_records(RecordKind::Print) else { return };
        match recs
            .into_iter()
            .find(|r| r.record.get("id").and_then(Value::as_str) == Some(cleared.print_id.as_str()))
        {
            Some(r) => r,
            None => return,
        }
    };
    let mut v = rec.record.clone();
    if let Some(obj) = v.as_object_mut() {
        if let Some(p) = &cleared.picture {
            obj.insert("picture".into(), p.clone());
        }
        if let Some(t) = &cleared.timelapse {
            obj.insert("timelapse".into(), t.clone());
        }
        obj.remove("updated_at");
        obj.remove("updated_by");
    }
    let dev = device_name(state);
    let lib = state.library.read().unwrap();
    if let Some(lib) = lib.as_ref() {
        let _ = lib.save_record(RecordKind::Print, v, Some(&rec.path), Some(rec.version.clone()), &dev);
    }
}

/// Moves a Media item (picture + sidecar, OR timelapse sidecar + frames folder + exported `.m4v`)
/// into `<library>/.trash/media/<trash_id>/` with 30-day retention.
pub(crate) fn delete_media_now(
    state: &AppState,
    path: &str,
    device: Option<&Value>,
) -> CmdResult<TrashItem> {
    delete_media_with_mover(state, path, device, &mut move_file_or_copy)
}

fn delete_media_with_mover(
    state: &AppState,
    path: &str,
    device: Option<&Value>,
    mover: &mut dyn FnMut(&Path, &Path) -> CmdResult<()>,
) -> CmdResult<TrashItem> {
    check_media_delete_allowed(state, device)?;
    let root = lib_root(state)?;
    let now_s = now_unix_secs();
    prune_expired_media_trash(&root, now_s);

    let clean = path.trim().trim_end_matches('/');
    validate_media_trash_path(clean)?;

    let is_timelapse = clean.ends_with("-timelapse")
        || clean.ends_with("-timelapse.json")
        || clean.ends_with("-timelapse.m4v");

    let mut rel_files: Vec<String> = Vec::new();
    let mut title = clean.rsplit('/').next().unwrap_or(clean).to_string();
    let mut from = String::new();
    let mut print_id: Option<String> = None;
    let mut thumb_orig_rel: Option<String> = None;
    let mut extra_dirs_to_remove: Vec<PathBuf> = Vec::new();

    if is_timelapse {
        let base = clean
            .trim_end_matches(".json")
            .trim_end_matches(".m4v");
        crate::media::validate_timelapse_folder(base)?;
        if crate::watching::is_timelapse_recording(state, base) {
            return Err("That timelapse is still recording. Stop it before deleting.".into());
        }
        if crate::timelapse_export::is_timelapse_exporting(base) {
            return Err("That timelapse is currently exporting. Cancel the export before deleting.".into());
        }
        let sidecar_rel = format!("{base}.json");
        let video_rel = format!("{base}.m4v");
        let sidecar_abs = root.join(&sidecar_rel);
        let folder_abs = root.join(base);
        let video_abs = root.join(&video_rel);

        if !sidecar_abs.is_file() && !folder_abs.is_dir() && !video_abs.is_file() {
            return Err("That timelapse wasn't found.".into());
        }
        if let Ok(bytes) = fs::read(&sidecar_abs) {
            if let Ok(sc) = serde_json::from_slice::<crate::media::TimelapseSidecar>(&bytes) {
                title = sc
                    .file
                    .clone()
                    .or(sc.job.clone())
                    .unwrap_or_else(|| title.clone());
                from = format!("{} · Timelapse", sc.companion);
                print_id = sc.print_id.clone();
                thumb_orig_rel = sc
                    .last_frame
                    .filter(|p| crate::media::validate_media_path(p).is_ok())
                    .or_else(|| {
                        sc.first_frame
                            .filter(|p| crate::media::validate_media_path(p).is_ok())
                    });
            }
        }
        if from.is_empty() {
            from = "Media · Timelapse".into();
        }
        if sidecar_abs.is_file() {
            rel_files.push(sidecar_rel);
        }
        if video_abs.is_file() {
            rel_files.push(video_rel);
        }
        if folder_abs.is_dir() {
            collect_rel_files(&root, base, &mut rel_files)?;
            extra_dirs_to_remove.push(folder_abs);
        }
        if thumb_orig_rel.is_none() {
            thumb_orig_rel = rel_files.iter().rev().find(|p| p.ends_with(".jpg")).cloned();
        }
    } else {
        // Picture: accept either the `.jpg` path or its `.json` sidecar path.
        let (pic_rel, sidecar_rel) = if clean.ends_with(".json") {
            let sc_abs = root.join(clean);
            let pic = fs::read(&sc_abs)
                .ok()
                .and_then(|b| serde_json::from_slice::<crate::media::MediaSidecar>(&b).ok())
                .and_then(|sc| sc.picture);
            if let Some(ref p) = pic {
                crate::media::validate_media_path(p)?;
            }
            (pic, clean.to_string())
        } else {
            let stem = clean
                .rsplit_once('.')
                .map(|(s, _)| s)
                .unwrap_or(clean);
            (Some(clean.to_string()), format!("{stem}.json"))
        };
        let sidecar_abs = root.join(&sidecar_rel);
        let pic_abs = pic_rel.as_ref().map(|p| root.join(p));
        if !sidecar_abs.is_file() && !pic_abs.as_ref().is_some_and(|p| p.is_file()) {
            return Err("That picture wasn't found.".into());
        }
        if let Ok(bytes) = fs::read(&sidecar_abs) {
            if let Ok(sc) = serde_json::from_slice::<crate::media::MediaSidecar>(&bytes) {
                title = sc
                    .file
                    .clone()
                    .or(sc.job.clone())
                    .unwrap_or_else(|| title.clone());
                from = format!("{} · Picture", sc.companion);
                print_id = sc.print_id.clone();
            }
        }
        if from.is_empty() {
            from = "Media · Picture".into();
        }
        if sidecar_abs.is_file() {
            rel_files.push(sidecar_rel);
        }
        if let Some(p) = pic_rel {
            crate::media::validate_media_path(&p)?;
            if root.join(&p).is_file() {
                thumb_orig_rel = Some(p.clone());
                rel_files.push(p);
            }
        }
    }

    if rel_files.is_empty() {
        return Err("Nothing to delete.".into());
    }

    // Verify all source files exist and compute total size before moving anything.
    let mut total_size = 0u64;
    for rel in &rel_files {
        validate_media_trash_path(rel)?;
        let src = root.join(rel);
        if !src.is_file() {
            return Err(format!("Expected file not found: {rel}"));
        }
        total_size += fs::metadata(&src).map_err(err)?.len();
    }

    let trash_id = format!(
        "m-{}-{:04x}",
        now_s,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.subsec_micros() as u32 & 0xffff)
            .unwrap_or(0)
    );
    let entry_dir = media_trash_root(&root).join(&trash_id);
    let files_dir = entry_dir.join("files");
    fs::create_dir_all(&files_dir).map_err(err)?;

    let deleted_at = now_rfc3339();
    let kind = if is_timelapse {
        "media_timelapse".to_string()
    } else {
        "media_picture".to_string()
    };
    let mut manifest = MediaTrashManifest {
        id: trash_id.clone(),
        kind: kind.clone(),
        title: title.clone(),
        from: from.clone(),
        deleted_at: deleted_at.clone(),
        size: total_size,
        original_paths: rel_files.clone(),
        thumbnail_rel: thumb_orig_rel.clone(),
        print_id: print_id.clone(),
        cleared_print: None,
    };

    // Write manifest BEFORE moving the first file so any crash leaves an inspectable trash entry.
    if let Err(e) = write_manifest_atomic(&entry_dir, &manifest) {
        let _ = fs::remove_dir_all(&entry_dir);
        return Err(e);
    }

    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::with_capacity(rel_files.len());
    for rel in &rel_files {
        let src = root.join(rel);
        if !src.is_file() {
            let mut all_rolled_back = true;
            for (orig_src, orig_dst) in moved.into_iter().rev() {
                if move_file_or_copy(&orig_dst, &orig_src).is_err() {
                    all_rolled_back = false;
                }
            }
            if all_rolled_back {
                let _ = fs::remove_dir_all(&entry_dir);
            }
            return Err(format!("Expected file not found: {rel}"));
        }
        let dst = files_dir.join(rel);
        if let Err(e) = mover(&src, &dst) {
            let mut all_rolled_back = true;
            for (orig_src, orig_dst) in moved.into_iter().rev() {
                if move_file_or_copy(&orig_dst, &orig_src).is_err() {
                    all_rolled_back = false;
                }
            }
            if all_rolled_back {
                let _ = fs::remove_dir_all(&entry_dir);
            }
            return Err(e);
        }
        moved.push((src, dst));
    }

    for d in extra_dirs_to_remove {
        remove_empty_dirs_bottom_up(&d);
    }

    let cleared_print = print_id
        .as_deref()
        .and_then(|pid| clear_print_links(state, pid, is_timelapse, &rel_files));
    if cleared_print.is_some() {
        manifest.cleared_print = cleared_print;
        let _ = write_manifest_atomic(&entry_dir, &manifest);
    }

    let thumbnail = thumb_orig_rel
        .as_deref()
        .and_then(|rel| encode_thumb_data_url(&files_dir.join(rel)));

    Ok(TrashItem {
        id: trash_id,
        kind,
        title,
        from,
        deleted_at,
        days_left: Some(KEEP_DAYS),
        size: total_size,
        thumbnail,
        artifact_id: None,
        trash_name: None,
        files_count: None,
        linked: None,
    })
}

pub(crate) fn trash_list_now(state: &AppState, device: Option<&Value>) -> CmdResult<TrashListResponse> {
    require_owner(device)?;
    let root = lib_root(state)?;
    let now_s = now_unix_secs();
    prune_expired_media_trash(&root, now_s);

    let mut items: Vec<TrashItem> = Vec::new();
    let mut covers: HashMap<String, String> = HashMap::new();
    let mut vault_error: Option<String> = None;

    // 1. Media trash entries.
    let mdir = media_trash_root(&root);
    if let Ok(rd) = fs::read_dir(&mdir) {
        for entry in rd.flatten() {
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            let dir_name = entry.file_name().to_string_lossy().to_string();
            let parsed = fs::read(p.join("manifest.json"))
                .ok()
                .and_then(|bytes| serde_json::from_slice::<MediaTrashManifest>(&bytes).ok());
            match parsed {
                Some(m) => {
                    let thumbnail = m
                        .thumbnail_rel
                        .as_deref()
                        .and_then(|rel| encode_thumb_data_url(&p.join("files").join(rel)));
                    let size = if m.size > 0 { m.size } else { dir_size(&p.join("files")) };
                    items.push(TrashItem {
                        id: m.id,
                        kind: m.kind,
                        title: m.title,
                        from: m.from,
                        days_left: Some(days_left_from(&m.deleted_at, now_s)),
                        deleted_at: m.deleted_at,
                        size,
                        thumbnail,
                        artifact_id: None,
                        trash_name: None,
                        files_count: None,
                        linked: None,
                    });
                }
                None => {
                    items.push(TrashItem {
                        id: dir_name.clone(),
                        kind: "unknown".into(),
                        title: dir_name,
                        from: "Media trash (corrupt or incomplete)".into(),
                        deleted_at: String::new(),
                        days_left: None,
                        size: dir_size(&p),
                        thumbnail: None,
                        artifact_id: None,
                        trash_name: None,
                        files_count: None,
                        linked: None,
                    });
                }
            }
        }
    }

    // 2. Vault trashed files across all models, plus whole trashed models.
    match crate::vault::store_root_checked(state) {
        Ok(store_root) => {
            if let Ok(arts) = crate::vault::artifacts(state) {
                for rec in arts {
                    let Ok(art) = serde_json::from_value::<vault::Artifact>(rec.record) else {
                        continue;
                    };
                    let trashed = vault::files::trash(&store_root, &art);
                    if trashed.is_empty() {
                        continue;
                    }
                    if let Some(c) = art.cover.as_deref() {
                        if let Some(thumb) = encode_thumb_data_url(&store_root.join(&art.folder).join(c)) {
                            covers.insert(art.id.clone(), thumb);
                        }
                    }
                    for t in trashed {
                        items.push(TrashItem {
                            id: format!("vault:{}:{}", art.id, t.file),
                            kind: "vault_file".into(),
                            title: t.from.clone(),
                            from: format!("Vault · {}", art.title),
                            deleted_at: t.at,
                            days_left: None,
                            size: t.size,
                            thumbnail: None,
                            artifact_id: Some(art.id.clone()),
                            trash_name: Some(t.file),
                            files_count: None,
                            linked: None,
                        });
                    }
                }
            }
            for m in vault::model_trash::list(&store_root) {
                let thumbnail = vault::model_trash::entry_files_dir(&store_root, &m.id)
                    .ok()
                    .and_then(|files_dir| {
                        encode_thumb_data_url(&files_dir.join(vault::THUMB)).or_else(|| {
                            if m.linked {
                                None
                            } else {
                                m.record
                                    .cover
                                    .as_deref()
                                    .and_then(|c| encode_thumb_data_url(&files_dir.join(c)))
                            }
                        })
                    });
                items.push(TrashItem {
                    id: m.id,
                    kind: "vault_model".into(),
                    title: m.record.title,
                    from: format!("Vault · deleted by {}", m.by),
                    deleted_at: m.at,
                    days_left: None,
                    size: m.size,
                    thumbnail,
                    artifact_id: Some(m.record.id),
                    trash_name: None,
                    files_count: Some(m.file_count),
                    linked: if m.linked { Some(true) } else { None },
                });
            }
        }
        Err(e) => {
            vault_error = Some(e);
        }
    }

    items.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
    Ok(TrashListResponse {
        items,
        covers,
        vault_error,
    })
}

pub(crate) fn trash_restore_now(
    state: &AppState,
    kind: &str,
    id: &str,
    artifact_id: Option<&str>,
    trash_name: Option<&str>,
    device: Option<&Value>,
) -> CmdResult<Value> {
    require_owner(device)?;
    if kind == "vault_model" {
        let store_root = crate::vault::store_root_checked(state)?;
        let manifest = vault::model_trash::read_manifest(&store_root, id)?;
        let exists = {
            let lib = state.library.read().unwrap();
            let lib = lib.as_ref().ok_or("No library is open.")?;
            lib.find_record(RecordKind::Artifact, &manifest.record.id)
                .map_err(err)?
                .is_some()
        };
        if exists {
            return Err(format!(
                "A model with id {} is already in the Vault, so {} wasn't restored.",
                manifest.record.id, manifest.record.title
            ));
        }
        // Record back first with the same id, folder second, rolled back on failure.
        let saved = crate::vault::keep(state, &manifest.record, None)?;
        match vault::model_trash::restore(&store_root, id) {
            Ok(restored_art) => {
                if restored_art.folder != manifest.record.folder {
                    crate::vault::keep(state, &restored_art, Some(&saved))?;
                }
                return Ok(json!({
                    "restored": true,
                    "kind": "vault_model",
                    "artifact_id": restored_art.id,
                    "folder": restored_art.folder,
                }));
            }
            Err(e) => {
                let lib = state.library.read().unwrap();
                if let Some(lib) = lib.as_ref() {
                    let _ = lib.delete_record(&saved.path, saved.version.clone());
                }
                return Err(e);
            }
        }
    }
    if kind == "vault_file" {
        let art_id = artifact_id.ok_or("Missing model id.")?;
        let name = trash_name.ok_or("Missing trash filename.")?;
        let store_root = crate::vault::store_root_checked(state)?;
        let rec = crate::vault::artifacts(state)?
            .into_iter()
            .find(|r| r.record.get("id").and_then(Value::as_str) == Some(art_id))
            .ok_or("Model not found.")?;
        let art: vault::Artifact = serde_json::from_value(rec.record.clone()).map_err(err)?;
        let dev = device_name(state);
        let next = vault::files::restore(&store_root, &art, &dev, name)?;
        crate::vault::keep(state, &next, Some(&rec))?;
        return Ok(json!({ "restored": true, "kind": "vault_file" }));
    }

    safe_trash_id(id)?;
    let root = lib_root(state)?;
    let entry_dir = media_trash_root(&root).join(id);
    let manifest_bytes = fs::read(entry_dir.join("manifest.json"))
        .map_err(|_| "That trash item wasn't found.".to_string())?;
    let manifest: MediaTrashManifest = serde_json::from_slice(&manifest_bytes).map_err(err)?;
    let files_dir = entry_dir.join("files");

    // Validate all paths, verify all trashed files exist, and ensure nothing exists at destination.
    for rel in &manifest.original_paths {
        validate_media_trash_path(rel)?;
        if !files_dir.join(rel).is_file() {
            return Err("A trashed file is missing and cannot be restored.".into());
        }
        if root.join(rel).exists() {
            return Err("A file already exists at the original location.".into());
        }
    }

    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::with_capacity(manifest.original_paths.len());
    for rel in &manifest.original_paths {
        let src = files_dir.join(rel);
        let dst = root.join(rel);
        if let Err(e) = move_file_or_copy(&src, &dst) {
            for (orig_src, orig_dst) in moved.into_iter().rev() {
                let _ = move_file_or_copy(&orig_dst, &orig_src);
            }
            return Err(e);
        }
        moved.push((src, dst));
    }

    if let Some(cleared) = &manifest.cleared_print {
        restore_print_links(state, cleared);
    }
    let _ = fs::remove_dir_all(&entry_dir);
    Ok(json!({ "restored": true, "kind": manifest.kind }))
}

pub(crate) fn trash_delete_now(
    state: &AppState,
    kind: &str,
    id: &str,
    artifact_id: Option<&str>,
    trash_name: Option<&str>,
    device: Option<&Value>,
) -> CmdResult<Value> {
    require_owner(device)?;
    if kind == "vault_model" {
        let store_root = crate::vault::store_root_checked(state)?;
        vault::model_trash::purge(&store_root, id)?;
        return Ok(json!({ "deleted": true }));
    }
    if kind == "vault_file" {
        let art_id = artifact_id.ok_or("Missing model id.")?;
        let name = trash_name.ok_or("Missing trash filename.")?;
        let store_root = crate::vault::store_root_checked(state)?;
        let rec = crate::vault::artifacts(state)?
            .into_iter()
            .find(|r| r.record.get("id").and_then(Value::as_str) == Some(art_id))
            .ok_or("Model not found.")?;
        let art: vault::Artifact = serde_json::from_value(rec.record).map_err(err)?;
        vault::files::purge(&store_root, &art, name)?;
        return Ok(json!({ "deleted": true }));
    }

    safe_trash_id(id)?;
    let root = lib_root(state)?;
    let entry_dir = media_trash_root(&root).join(id);
    if !entry_dir.is_dir() {
        return Err("That trash item wasn't found.".into());
    }
    fs::remove_dir_all(&entry_dir).map_err(err)?;
    Ok(json!({ "deleted": true }))
}

pub(crate) fn trash_empty_now(state: &AppState, device: Option<&Value>) -> CmdResult<Value> {
    require_owner(device)?;
    let root = lib_root(state)?;
    let mut removed = 0usize;
    let mut vault_error: Option<String> = None;

    // 1. Remove all Media trash entries.
    let mdir = media_trash_root(&root);
    if let Ok(rd) = fs::read_dir(&mdir) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir() && fs::remove_dir_all(&p).is_ok() {
                removed += 1;
            }
        }
    }

    // 2. Remove all Vault trashed files and trashed models.
    match crate::vault::store_root_checked(state) {
        Ok(store_root) => {
            if let Ok(arts) = crate::vault::artifacts(state) {
                for rec in arts {
                    let Ok(art) = serde_json::from_value::<vault::Artifact>(rec.record) else {
                        continue;
                    };
                    for t in vault::files::trash(&store_root, &art) {
                        if vault::files::purge(&store_root, &art, &t.file).is_ok() {
                            removed += 1;
                        }
                    }
                }
            }
            for m in vault::model_trash::list(&store_root) {
                if vault::model_trash::purge(&store_root, &m.id).is_ok() {
                    removed += 1;
                }
            }
        }
        Err(e) => {
            vault_error = Some(e);
        }
    }

    Ok(json!({ "removed": removed, "vault_error": vault_error }))
}

#[tauri::command]
pub fn trash_list(state: State<'_, Arc<AppState>>) -> CmdResult<TrashListResponse> {
    trash_list_now(&state, None)
}

#[tauri::command]
pub fn trash_restore(
    state: State<'_, Arc<AppState>>,
    kind: String,
    id: String,
    artifact_id: Option<String>,
    trash_name: Option<String>,
) -> CmdResult<Value> {
    trash_restore_now(
        &state,
        &kind,
        &id,
        artifact_id.as_deref(),
        trash_name.as_deref(),
        None,
    )
}

#[tauri::command]
pub fn trash_delete(
    state: State<'_, Arc<AppState>>,
    kind: String,
    id: String,
    artifact_id: Option<String>,
    trash_name: Option<String>,
) -> CmdResult<Value> {
    trash_delete_now(
        &state,
        &kind,
        &id,
        artifact_id.as_deref(),
        trash_name.as_deref(),
        None,
    )
}

#[tauri::command]
pub fn trash_empty(state: State<'_, Arc<AppState>>) -> CmdResult<Value> {
    trash_empty_now(&state, None)
}

/// Hub dispatch entry point — all Trash management commands are strictly owner-only.
pub(crate) fn dispatch(state: &AppState, cmd: &str, args: Value) -> CmdResult<Value> {
    let device = args.get("_device").cloned();
    require_owner(device.as_ref())?;
    match cmd {
        "trash_list" => serde_json::to_value(trash_list_now(state, None)?).map_err(err),
        "trash_restore" => {
            #[derive(Deserialize)]
            struct Args {
                kind: String,
                id: String,
                artifact_id: Option<String>,
                trash_name: Option<String>,
            }
            let a: Args = serde_json::from_value(args).map_err(err)?;
            trash_restore_now(
                state,
                &a.kind,
                &a.id,
                a.artifact_id.as_deref(),
                a.trash_name.as_deref(),
                None,
            )
        }
        "trash_delete" => {
            #[derive(Deserialize)]
            struct Args {
                kind: String,
                id: String,
                artifact_id: Option<String>,
                trash_name: Option<String>,
            }
            let a: Args = serde_json::from_value(args).map_err(err)?;
            trash_delete_now(
                state,
                &a.kind,
                &a.id,
                a.artifact_id.as_deref(),
                a.trash_name.as_deref(),
                None,
            )
        }
        "trash_empty" => trash_empty_now(state, None),
        _ => Err(format!("Unknown command: {cmd}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use spoolbook_core::library::Library;
    use spoolbook_core::store::FolderStore;

    /// Valid 1x1 red PNG for testing thumbnail generation.
    const TINY_PNG: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
        0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41,
        0x54, 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00,
        0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D,
        0xB0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E,
        0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    fn test_app() -> (tempfile::TempDir, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let lib = Library::open_or_create(Box::new(FolderStore::new(dir.path())), "Test").unwrap();
        let state = AppState::for_test(lib, dir.path().to_path_buf());
        state.settings.lock().unwrap().library_path = Some(dir.path().display().to_string());
        (dir, state)
    }

    fn set_phone_media_delete(state: &AppState, on: bool) {
        let lib = state.library.read().unwrap();
        let lib = lib.as_ref().unwrap();
        let existing = lib
            .list_records(RecordKind::Setting)
            .unwrap()
            .0
            .into_iter()
            .find(|r| r.record.get("id").and_then(Value::as_str) == Some("camera-watch"));
        lib.save_record(
            RecordKind::Setting,
            json!({ "id": "camera-watch", "phone_media_delete": on }),
            existing.as_ref().map(|r| r.path.as_str()),
            existing.as_ref().map(|r| r.version.clone()),
            "test-device",
        )
        .unwrap();
    }

    fn seed_timelapse(root: &Path, base: &str) -> (PathBuf, PathBuf, PathBuf, Vec<u8>, Vec<u8>, Vec<u8>) {
        let folder = root.join(base);
        fs::create_dir_all(&folder).unwrap();
        let f1 = folder.join("0001.jpg");
        let f2 = folder.join("0002.jpg");
        fs::write(&f1, TINY_PNG).unwrap();
        fs::write(&f2, TINY_PNG).unwrap();
        let video_bytes = b"fake-m4v-video-payload".to_vec();
        let video_path = root.join(format!("{base}.m4v"));
        fs::write(&video_path, &video_bytes).unwrap();
        let sidecar_bytes = serde_json::to_vec(&json!({
            "schema": 1,
            "kind": "timelapse",
            "companion": "kobra",
            "file": "benchy.3mf",
            "status": "complete",
            "started_at": "2026-12-23T09:00:00Z",
            "ended_at": "2026-12-23T10:00:00Z",
            "folder": base,
            "frame_count": 2,
            "first_frame": format!("{base}/0001.jpg"),
            "last_frame": format!("{base}/0002.jpg")
        }))
        .unwrap();
        let sidecar_path = root.join(format!("{base}.json"));
        fs::write(&sidecar_path, &sidecar_bytes).unwrap();
        (folder, sidecar_path, video_path, TINY_PNG.to_vec(), video_bytes, sidecar_bytes)
    }

    #[test]
    fn media_delete_and_trash_permissions_matrix() {
        let (_dir, state) = test_app();
        let phone = json!({ "id": "p1", "name": "iPhone", "kind": null });
        let viewer = json!({ "id": "v1", "name": "Wall", "kind": "viewer" });
        let slicer = json!({ "id": "s1", "name": "Orca", "kind": "slicer" });
        let familiar = json!({ "id": "f1", "name": "Mini", "kind": "familiar" });

        // Owner allowed; paired phone denied by default; viewer/slicer/familiar denied.
        assert!(check_media_delete_allowed(&state, None).is_ok());
        assert!(check_media_delete_allowed(&state, Some(&phone)).is_err());
        assert!(check_media_delete_allowed(&state, Some(&viewer)).is_err());
        assert!(check_media_delete_allowed(&state, Some(&slicer)).is_err());
        assert!(check_media_delete_allowed(&state, Some(&familiar)).is_err());

        // Turn on paired-phone delete setting: paired phone now allowed; viewer/slicer/familiar still denied.
        set_phone_media_delete(&state, true);
        assert!(check_media_delete_allowed(&state, Some(&phone)).is_ok());
        assert!(check_media_delete_allowed(&state, Some(&viewer)).is_err());
        assert!(check_media_delete_allowed(&state, Some(&slicer)).is_err());
        assert!(check_media_delete_allowed(&state, Some(&familiar)).is_err());

        // Trash list / restore / delete / empty are ALWAYS owner-only, even with phone_media_delete on.
        assert!(trash_list_now(&state, None).is_ok());
        assert!(trash_list_now(&state, Some(&phone)).is_err());
        assert!(trash_list_now(&state, Some(&viewer)).is_err());
        assert!(trash_list_now(&state, Some(&slicer)).is_err());
        assert!(trash_empty_now(&state, Some(&phone)).is_err());
        assert!(trash_restore_now(&state, "media_picture", "m-1", None, None, Some(&phone)).is_err());
        assert!(trash_delete_now(&state, "media_picture", "m-1", None, None, Some(&phone)).is_err());
    }

    #[test]
    fn media_delete_moves_to_trash_and_restore_relinks() {
        let (dir, state) = test_app();
        // Seed a print record + finished picture sidecar & image.
        {
            let lib = state.library.read().unwrap();
            lib.as_ref()
                .unwrap()
                .save_record(
                    RecordKind::Print,
                    json!({
                        "id": "pr-1",
                        "companion": "kobra",
                        "file": "benchy.3mf",
                        "status": "completed",
                        "start": "2026-12-23T09:00:00Z",
                        "end": "2026-12-23T10:00:00Z",
                        "picture": "media/kobra/2026/20261223-100000-finished.jpg"
                    }),
                    None,
                    None,
                    "test-device",
                )
                .unwrap();
        }
        let pic_dir = dir.path().join("media/kobra/2026");
        fs::create_dir_all(&pic_dir).unwrap();
        fs::write(pic_dir.join("20261223-100000-finished.jpg"), TINY_PNG).unwrap();
        fs::write(
            pic_dir.join("20261223-100000-finished.json"),
            serde_json::to_vec(&json!({
                "schema": 1,
                "kind": "picture",
                "role": "finished",
                "companion": "kobra",
                "file": "benchy.3mf",
                "status": "complete",
                "taken_at": "2026-12-23T10:00:30Z",
                "print_id": "pr-1",
                "picture": "media/kobra/2026/20261223-100000-finished.jpg"
            }))
            .unwrap(),
        )
        .unwrap();

        let trashed = delete_media_now(&state, "media/kobra/2026/20261223-100000-finished.jpg", None).unwrap();
        assert_eq!(trashed.kind, "media_picture");
        assert_eq!(trashed.days_left, Some(KEEP_DAYS));
        assert!(trashed.thumbnail.as_deref().is_some_and(|t| t.starts_with("data:image/png;base64,")));
        assert!(!pic_dir.join("20261223-100000-finished.jpg").exists());
        assert!(!pic_dir.join("20261223-100000-finished.json").exists());

        // Print record's direct picture link was cleared.
        {
            let lib = state.library.read().unwrap();
            let recs = lib.as_ref().unwrap().list_records(RecordKind::Print).unwrap().0;
            assert!(recs[0].record.get("picture").is_none());
        }

        // Trash list shows it.
        let listed = trash_list_now(&state, None).unwrap();
        assert_eq!(listed.items.len(), 1);
        assert_eq!(listed.items[0].id, trashed.id);
        assert_eq!(listed.items[0].days_left, Some(KEEP_DAYS));

        // Restore brings both files back and re-links the print record.
        trash_restore_now(&state, "media_picture", &trashed.id, None, None, None).unwrap();
        assert!(pic_dir.join("20261223-100000-finished.jpg").is_file());
        assert!(pic_dir.join("20261223-100000-finished.json").is_file());
        {
            let lib = state.library.read().unwrap();
            let recs = lib.as_ref().unwrap().list_records(RecordKind::Print).unwrap().0;
            assert_eq!(
                recs[0].record.get("picture").and_then(Value::as_str),
                Some("media/kobra/2026/20261223-100000-finished.jpg")
            );
        }

        // Delete again and permanently empty trash.
        let trashed2 = delete_media_now(&state, "media/kobra/2026/20261223-100000-finished.jpg", None).unwrap();
        assert_eq!(trash_list_now(&state, None).unwrap().items.len(), 1);
        let res = trash_empty_now(&state, None).unwrap();
        assert_eq!(res["removed"], 1);
        assert!(trash_list_now(&state, None).unwrap().items.is_empty());
        assert!(!media_trash_root(dir.path()).join(&trashed2.id).exists());
    }

    #[test]
    fn timelapse_delete_and_restore_roundtrip_byte_for_byte() {
        let (dir, state) = test_app();
        let base = "media/kobra/2026/20261223-100000-timelapse";
        let (folder, sidecar_path, video_path, img_bytes, video_bytes, sidecar_bytes) =
            seed_timelapse(dir.path(), base);

        let trashed = delete_media_now(&state, base, None).unwrap();
        assert_eq!(trashed.kind, "media_timelapse");
        assert_eq!(trashed.days_left, Some(KEEP_DAYS));
        assert!(!folder.exists());
        assert!(!sidecar_path.exists());
        assert!(!video_path.exists());

        trash_restore_now(&state, "media_timelapse", &trashed.id, None, None, None).unwrap();
        assert_eq!(fs::read(folder.join("0001.jpg")).unwrap(), img_bytes);
        assert_eq!(fs::read(folder.join("0002.jpg")).unwrap(), img_bytes);
        assert_eq!(fs::read(&video_path).unwrap(), video_bytes);
        assert_eq!(fs::read(&sidecar_path).unwrap(), sidecar_bytes);
        assert!(!media_trash_root(dir.path()).join(&trashed.id).exists());
    }

    #[test]
    fn mid_move_failure_rolls_back_all_moved_files() {
        let (dir, state) = test_app();
        let base = "media/kobra/2026/20261223-101500-timelapse";
        let (folder, sidecar_path, video_path, img_bytes, video_bytes, sidecar_bytes) =
            seed_timelapse(dir.path(), base);

        // Fail on the 3rd file move (after sidecar and video have already moved).
        let mut count = 0usize;
        let err = delete_media_with_mover(&state, base, None, &mut |src, dst| {
            count += 1;
            if count == 3 {
                return Err("simulated disk error".into());
            }
            move_file_or_copy(src, dst)
        })
        .unwrap_err();
        assert!(err.contains("simulated disk error"), "{err}");

        // Every original file is back intact, and no orphan trash entry remains.
        assert_eq!(fs::read(&sidecar_path).unwrap(), sidecar_bytes);
        assert_eq!(fs::read(&video_path).unwrap(), video_bytes);
        assert_eq!(fs::read(folder.join("0001.jpg")).unwrap(), img_bytes);
        assert_eq!(fs::read(folder.join("0002.jpg")).unwrap(), img_bytes);
        assert!(trash_list_now(&state, None).unwrap().items.is_empty());
    }

    #[test]
    fn remove_empty_dirs_bottom_up_preserves_extra_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("tl");
        let empty_sub = root.join("empty/nested");
        let keep_sub = root.join("keep");
        fs::create_dir_all(&empty_sub).unwrap();
        fs::create_dir_all(&keep_sub).unwrap();
        let extra = keep_sub.join("notes.txt");
        fs::write(&extra, b"do not delete").unwrap();

        remove_empty_dirs_bottom_up(&root);

        assert!(!empty_sub.exists());
        assert!(!root.join("empty").exists());
        assert!(extra.is_file());
        assert_eq!(fs::read(&extra).unwrap(), b"do not delete");
    }

    #[test]
    fn restore_onto_existing_file_refuses_and_leaves_both_intact() {
        let (dir, state) = test_app();
        let pic_dir = dir.path().join("media/kobra/2026");
        fs::create_dir_all(&pic_dir).unwrap();
        let pic_rel = "media/kobra/2026/20261223-110000-finished.jpg";
        let pic_abs = dir.path().join(pic_rel);
        fs::write(&pic_abs, TINY_PNG).unwrap();

        let trashed = delete_media_now(&state, pic_rel, None).unwrap();
        assert!(!pic_abs.exists());

        // Write a different file at the original path.
        let replacement = b"brand-new-picture-bytes";
        fs::write(&pic_abs, replacement).unwrap();

        let err = trash_restore_now(&state, "media_picture", &trashed.id, None, None, None).unwrap_err();
        assert!(err.contains("already exists"), "{err}");

        // Both the new file and the trashed copy remain intact.
        assert_eq!(fs::read(&pic_abs).unwrap(), replacement);
        assert_eq!(
            fs::read(media_trash_root(dir.path()).join(&trashed.id).join("files").join(pic_rel)).unwrap(),
            TINY_PNG
        );
    }

    #[test]
    fn delete_timelapse_refused_while_recording_or_exporting() {
        let (dir, state) = test_app();
        let base = "media/kobra/2026/20261223-120000-timelapse";
        seed_timelapse(dir.path(), base);

        // 1. Refuse while a fresh live recording snapshot exists in library.
        let snap_path = dir.path().join("watching/timelapse/kobra.json");
        fs::create_dir_all(snap_path.parent().unwrap()).unwrap();
        fs::write(
            &snap_path,
            serde_json::to_vec(&json!({
                "printer": "kobra",
                "state": "recording",
                "frame_count": 2,
                "folder": base,
                "sidecar_path": format!("{base}.json"),
                "updated_at": now_rfc3339()
            }))
            .unwrap(),
        )
        .unwrap();

        let rec_err = delete_media_now(&state, base, None).unwrap_err();
        assert!(rec_err.to_lowercase().contains("recording"), "{rec_err}");
        fs::remove_file(&snap_path).unwrap();

        // 2. Refuse while an export job is running for this timelapse.
        crate::timelapse_export::set_test_running_export("test-exp-1", base);
        let exp_err = delete_media_now(&state, base, None).unwrap_err();
        crate::timelapse_export::clear_test_export("test-exp-1");
        assert!(exp_err.to_lowercase().contains("exporting"), "{exp_err}");

        // 3. A stale recording snapshot (> 300s old, no active recorder in memory) does NOT block deletion.
        fs::write(
            &snap_path,
            serde_json::to_vec(&json!({
                "printer": "kobra",
                "state": "recording",
                "frame_count": 2,
                "folder": base,
                "sidecar_path": format!("{base}.json"),
                "updated_at": "2020-01-01T00:00:00Z"
            }))
            .unwrap(),
        )
        .unwrap();
        let trashed = delete_media_now(&state, base, None).unwrap();
        assert_eq!(trashed.kind, "media_timelapse");
    }

    #[test]
    fn delete_timelapse_ignores_os_junk_files_and_cleans_folder() {
        let (dir, state) = test_app();
        let base = "media/kobra/2026/20261223-123000-timelapse";
        let (folder, _sidecar, _video, _img, _vid, _sc) = seed_timelapse(dir.path(), base);

        // Add OS junk files inside the timelapse folder.
        fs::write(folder.join(".DS_Store"), b"finder-junk").unwrap();
        fs::write(folder.join("._0001.jpg"), b"appledouble").unwrap();
        fs::write(folder.join("Thumbs.db"), b"windows-thumb").unwrap();
        let ea_dir = folder.join("@eaDir");
        fs::create_dir_all(&ea_dir).unwrap();
        fs::write(ea_dir.join("0001.jpg@SynoEAStream"), b"synology").unwrap();

        let trashed = delete_media_now(&state, base, None).unwrap();
        assert_eq!(trashed.kind, "media_timelapse");
        assert!(!folder.exists(), "timelapse folder should be removed after OS junk cleanup");

        // Verify junk files were NOT included in the trash manifest.
        let manifest_path = media_trash_root(dir.path()).join(&trashed.id).join("manifest.json");
        let manifest: MediaTrashManifest =
            serde_json::from_slice(&fs::read(&manifest_path).unwrap()).unwrap();
        assert!(manifest.original_paths.iter().all(|p| !p.contains(".DS_Store") && !p.contains("._") && !p.contains("Thumbs.db") && !p.contains("@eaDir")));
    }

    #[test]
    fn vault_trash_roundtrip_and_unreachable_elsewhere_store_reports_vault_error() {
        let (dir, state) = test_app();
        let store_root = dir.path().join("models");
        let folder = "personal/other/widget";
        let model_dir = store_root.join(folder);
        fs::create_dir_all(&model_dir).unwrap();
        fs::write(model_dir.join("widget.stl"), b"stl-content").unwrap();
        fs::write(model_dir.join("cover.png"), TINY_PNG).unwrap();
        let (size, sha) = vault::sha_file(&model_dir.join("widget.stl")).unwrap();
        let (csize, csha) = vault::sha_file(&model_dir.join("cover.png")).unwrap();

        let art = vault::Artifact {
            id: "art-v1".into(),
            title: "Widget".into(),
            ownership: "personal".into(),
            category: "other".into(),
            store: "store-1".into(),
            folder: folder.into(),
            cover: Some("cover.png".into()),
            files: vec![
                vault::FileEntry {
                    path: "widget.stl".into(),
                    size,
                    sha256: sha,
                    role: "part".into(),
                    ..Default::default()
                },
                vault::FileEntry {
                    path: "cover.png".into(),
                    size: csize,
                    sha256: csha,
                    role: "image".into(),
                    ..Default::default()
                },
            ],
            created_at: "2026-12-23T09:00:00Z".into(),
            ..Default::default()
        };
        let rec = crate::vault::keep(&state, &art, None).unwrap();

        // Trash the Vault file via spoolbook_vault::files::delete.
        let updated = vault::files::delete(&store_root, &art, "test-device", "widget.stl").unwrap();
        crate::vault::keep(&state, &updated, Some(&rec)).unwrap();

        // List shows the Vault item with days_left == None and deduplicated cover in covers map.
        let listed = trash_list_now(&state, None).unwrap();
        assert!(listed.vault_error.is_none());
        assert_eq!(listed.items.len(), 1);
        let item = &listed.items[0];
        assert_eq!(item.kind, "vault_file");
        assert_eq!(item.days_left, None);
        assert!(item.thumbnail.is_none());
        assert!(listed.covers.get("art-v1").is_some_and(|c| c.starts_with("data:image/png;base64,")));

        // Restore brings widget.stl back.
        trash_restore_now(
            &state,
            "vault_file",
            &item.id,
            item.artifact_id.as_deref(),
            item.trash_name.as_deref(),
            None,
        )
        .unwrap();
        assert!(model_dir.join("widget.stl").is_file());
        assert!(trash_list_now(&state, None).unwrap().items.is_empty());

        // Trash again and purge permanently.
        let rec2 = crate::vault::artifacts(&state).unwrap().into_iter().next().unwrap();
        let art2: vault::Artifact = serde_json::from_value(rec2.record.clone()).unwrap();
        let updated2 = vault::files::delete(&store_root, &art2, "test-device", "widget.stl").unwrap();
        crate::vault::keep(&state, &updated2, Some(&rec2)).unwrap();
        let listed2 = trash_list_now(&state, None).unwrap();
        let item2 = &listed2.items[0];
        trash_delete_now(
            &state,
            "vault_file",
            &item2.id,
            item2.artifact_id.as_deref(),
            item2.trash_name.as_deref(),
            None,
        )
        .unwrap();
        assert!(trash_list_now(&state, None).unwrap().items.is_empty());

        // Seed a Media trash item, then point Vault to an unreachable "elsewhere" path.
        let pic_dir = dir.path().join("media/kobra/2026");
        fs::create_dir_all(&pic_dir).unwrap();
        fs::write(pic_dir.join("20261223-130000-finished.jpg"), TINY_PNG).unwrap();
        delete_media_now(&state, "media/kobra/2026/20261223-130000-finished.jpg", None).unwrap();

        {
            let lib = state.library.read().unwrap();
            lib.as_ref()
                .unwrap()
                .save_record(
                    RecordKind::Setting,
                    json!({
                        "id": "models",
                        "store_id": "store-ext",
                        "location": "elsewhere"
                    }),
                    None,
                    None,
                    "test-device",
                )
                .unwrap();
        }
        state
            .settings
            .lock()
            .unwrap()
            .model_stores
            .insert("store-ext".into(), dir.path().join("missing-drive").display().to_string());

        let resp = trash_list_now(&state, None).unwrap();
        assert!(resp.vault_error.is_some(), "expected vault_error for unreachable external store");
        assert_eq!(resp.items.len(), 1, "Media trash must still be listed when Vault is unreachable");
        assert_eq!(resp.items[0].kind, "media_picture");

        // Emptying trash when Vault is unreachable still empties Media trash and reports vault_error.
        let empty_res = trash_empty_now(&state, None).unwrap();
        assert_eq!(empty_res["removed"], 1);
        assert!(empty_res["vault_error"].is_string(), "expected vault_error from trash_empty_now");
    }

    #[test]
    fn vault_model_trash_roundtrip_permissions_collision_linked_and_disconnected_store() {
        let (dir, state) = test_app();
        let store_root = dir.path().join("models");
        let src = dir.path().join("src-model");
        fs::create_dir_all(&store_root).unwrap();
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("body.stl"), b"solid b\nendsolid b\n").unwrap();
        fs::write(src.join("extra.stl"), b"solid e\nendsolid e\n").unwrap();
        fs::write(src.join("cover.png"), TINY_PNG).unwrap();

        let plan = vault::Plan {
            title: "Gadget".into(),
            category: "tools".into(),
            ..Default::default()
        };
        let art = vault::ingest(&src, &store_root, "st1", &plan, &|_| false, "mac").unwrap();
        // Add a revision, a working copy, and a file in the model's own trash.
        let proj = dir.path().join("gadget.3mf");
        fs::write(&proj, b"PK\x05\x06\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00").unwrap();
        let art = vault::add_revision(&store_root, &art, &proj, "main", None, "v1", "mac").unwrap();
        let _wc = vault::work::open_copy(&store_root, &art, "mac", &art.revisions[0].file).unwrap();
        let art = vault::files::delete(&store_root, &art, "mac", "source/extra.stl").unwrap();
        crate::vault::keep(&state, &art, None).unwrap();

        // Phone / joined computer may trash a model, recording its device name,
        // while viewers/slicers/familiars are refused.
        let phone = json!({ "id": "p1", "name": "Kitchen Phone", "kind": null });
        let computer = json!({ "id": "c1", "name": "Shop Laptop", "kind": "computer" });
        let viewer = json!({ "id": "v1", "name": "Wall", "kind": "viewer" });
        assert!(crate::vault::model_trash_now(&state, &art.id, Some(&viewer)).is_err());

        let m = crate::vault::model_trash_now(&state, &art.id, Some(&phone)).unwrap();
        assert_eq!(m.by, "Kitchen Phone");
        assert!(crate::vault::artifacts(&state).unwrap().is_empty());

        // Phone and joined computer may NOT restore or purge.
        assert!(trash_restore_now(&state, "vault_model", &m.id, None, None, Some(&phone)).is_err());
        assert!(trash_delete_now(&state, "vault_model", &m.id, None, None, Some(&computer)).is_err());
        assert!(trash_empty_now(&state, Some(&computer)).is_err());

        // Owner sees it in Trash list with thumbnail, file count, days_left == None, and "Vault · deleted by ...".
        let listed = trash_list_now(&state, None).unwrap();
        assert_eq!(listed.items.len(), 1);
        let item = &listed.items[0];
        assert_eq!(item.kind, "vault_model");
        assert_eq!(item.title, "Gadget");
        assert_eq!(item.from, "Vault · deleted by Kitchen Phone");
        assert_eq!(item.days_left, None);
        assert!(item.files_count.unwrap_or(0) >= 2);
        assert!(item.thumbnail.as_deref().is_some_and(|t| t.starts_with("data:image/png;base64,")));

        // If an artifact with the same id exists again, restore refuses cleanly and leaves Trash intact.
        let mut dupe = art.clone();
        dupe.title = "Replacement".into();
        let dupe_rec = crate::vault::keep(&state, &dupe, None).unwrap();
        let dupe_err = trash_restore_now(&state, "vault_model", &m.id, None, None, None).unwrap_err();
        assert!(dupe_err.contains("already in the Vault"), "{dupe_err}");
        assert_eq!(trash_list_now(&state, None).unwrap().items.len(), 1);
        {
            let lib = state.library.read().unwrap();
            lib.as_ref().unwrap().delete_record(&dupe_rec.path, dupe_rec.version).unwrap();
        }

        // Original folder taken on disk -> restore picks free sibling and updates record.folder.
        fs::create_dir_all(store_root.join(&art.folder)).unwrap();
        let res = trash_restore_now(&state, "vault_model", &m.id, None, None, None).unwrap();
        assert_eq!(res["restored"], true);
        let restored_folder = res["folder"].as_str().unwrap().to_string();
        assert_ne!(restored_folder, art.folder);
        let arts_after = crate::vault::artifacts(&state).unwrap();
        assert_eq!(arts_after.len(), 1);
        let restored_art: vault::Artifact = serde_json::from_value(arts_after[0].record.clone()).unwrap();
        assert_eq!(restored_art.folder, restored_folder);
        assert!(!vault::files::trash(&store_root, &restored_art).is_empty());
        assert!(!vault::work::list(&store_root, &restored_art).is_empty());

        // Joined computer can trash it again, then owner empties Trash.
        let m2 = crate::vault::model_trash_now(&state, &restored_art.id, Some(&computer)).unwrap();
        assert_eq!(m2.by, "Shop Laptop");
        let emptied = trash_empty_now(&state, None).unwrap();
        assert_eq!(emptied["removed"], 1);
        assert!(trash_list_now(&state, None).unwrap().items.is_empty());

        // Linked model: trash + purge never touches external original file.
        let linked_dir = dir.path().join("external-linked");
        fs::create_dir_all(&linked_dir).unwrap();
        let precious = linked_dir.join("keep-me.stl");
        fs::write(&precious, b"solid keep\nendsolid keep\n").unwrap();
        let linked_plan = vault::Plan {
            title: "Linked Model".into(),
            category: "tools".into(),
            link: true,
            ..Default::default()
        };
        let linked_art = vault::ingest(&linked_dir, &store_root, "st1", &linked_plan, &|_| false, "mac").unwrap();
        crate::vault::keep(&state, &linked_art, None).unwrap();
        let lm = crate::vault::model_trash_now(&state, &linked_art.id, None).unwrap();
        let listed_linked = trash_list_now(&state, None).unwrap();
        assert_eq!(listed_linked.items[0].linked, Some(true));
        trash_delete_now(&state, "vault_model", &lm.id, None, None, None).unwrap();
        assert_eq!(fs::read(&precious).unwrap(), b"solid keep\nendsolid keep\n");

        // Store drive disconnected: clear error, record stays in Library.
        let stay_art = vault::Artifact {
            id: "stay-1".into(),
            title: "Stay Put".into(),
            ownership: "personal".into(),
            category: "other".into(),
            store: "store-ext2".into(),
            folder: "personal/other/stay-put".into(),
            created_at: "2026-12-31T00:00:00Z".into(),
            ..Default::default()
        };
        crate::vault::keep(&state, &stay_art, None).unwrap();
        {
            let lib = state.library.read().unwrap();
            lib.as_ref()
                .unwrap()
                .save_record(
                    RecordKind::Setting,
                    json!({ "id": "models", "store_id": "store-ext2", "location": "elsewhere" }),
                    None,
                    None,
                    "test-device",
                )
                .unwrap();
        }
        state
            .settings
            .lock()
            .unwrap()
            .model_stores
            .insert("store-ext2".into(), dir.path().join("disconnected-drive").display().to_string());
        let disc_err = crate::vault::model_trash_now(&state, "stay-1", None).unwrap_err();
        assert!(disc_err.to_lowercase().contains("reachable"), "{disc_err}");
        assert_eq!(crate::vault::artifacts(&state).unwrap().len(), 1);
    }
}
