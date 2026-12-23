//! Unified library Trash (Media + Vault files) with 30-day retention.
//!
//! - Media delete moves pictures or timelapses (sidecar + frames + exported video)
//!   into `<library>/.trash/media/<id>/` with a manifest so they can be restored
//!   and re-linked to their print record.
//! - Vault trashed files live in each model's `.spoolbook/trash/` (via `spoolbook_vault::files`).
//! - Listing, restoring, permanently deleting, and emptying Trash are **owner-only**.
//! - Deleting Media is owner-only by default, with an opt-in setting (`phone_media_delete`)
//!   for paired phones/tablets; Hub viewers, slicers, and familiars are always denied.

use std::fs;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use spoolbook_core::library::{now_rfc3339, to_pretty, RecordKind};
use spoolbook_vault as vault;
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
    /// `"vault_file"`, `"media_picture"`, or `"media_timelapse"`.
    pub kind: String,
    pub title: String,
    pub from: String,
    pub deleted_at: String,
    pub days_left: i64,
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trash_name: Option<String>,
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

fn move_file_or_copy(src: &Path, dst: &Path) -> CmdResult<()> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    if fs::rename(src, dst).is_ok() {
        return Ok(());
    }
    fs::copy(src, dst).map_err(err)?;
    let _ = fs::remove_file(src);
    Ok(())
}

fn dir_size(p: &Path) -> u64 {
    let Ok(md) = fs::metadata(p) else { return 0 };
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

fn collect_rel_files(base: &Path, rel_prefix: &str, out: &mut Vec<String>) {
    let full = base.join(rel_prefix);
    if full.is_file() {
        out.push(rel_prefix.to_string());
        return;
    }
    let Ok(rd) = fs::read_dir(&full) else { return };
    let mut entries: Vec<_> = rd.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().to_string();
        let child_rel = format!("{rel_prefix}/{name}");
        collect_rel_files(base, &child_rel, out);
    }
}

fn encode_thumb_data_url(path: &Path) -> Option<String> {
    let bytes = fs::read(path).ok()?;
    let mime = match path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        _ => "image/jpeg",
    };
    Some(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    ))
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
    check_media_delete_allowed(state, device)?;
    let root = lib_root(state)?;
    let now_s = now_unix_secs();
    prune_expired_media_trash(&root, now_s);

    let clean = path.trim().trim_end_matches('/');
    if !clean.starts_with("media/")
        || clean.contains("..")
        || clean.contains('\\')
        || clean.starts_with('/')
    {
        return Err("Invalid media path.".into());
    }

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
                thumb_orig_rel = sc.last_frame.clone().or(sc.first_frame.clone());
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
            collect_rel_files(&root, base, &mut rel_files);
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
            if root.join(&p).is_file() {
                thumb_orig_rel = Some(p.clone());
                rel_files.push(p);
            }
        }
    }

    if rel_files.is_empty() {
        return Err("Nothing to delete.".into());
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

    let mut total_size = 0u64;
    for rel in &rel_files {
        let src = root.join(rel);
        if src.is_file() {
            total_size += fs::metadata(&src).map(|m| m.len()).unwrap_or(0);
            let dst = files_dir.join(rel);
            move_file_or_copy(&src, &dst)?;
        }
    }
    for d in extra_dirs_to_remove {
        let _ = fs::remove_dir_all(&d);
    }

    let cleared_print = print_id
        .as_deref()
        .and_then(|pid| clear_print_links(state, pid, is_timelapse, &rel_files));

    let deleted_at = now_rfc3339();
    let kind = if is_timelapse {
        "media_timelapse".to_string()
    } else {
        "media_picture".to_string()
    };
    let manifest = MediaTrashManifest {
        id: trash_id.clone(),
        kind: kind.clone(),
        title: title.clone(),
        from: from.clone(),
        deleted_at: deleted_at.clone(),
        size: total_size,
        original_paths: rel_files,
        thumbnail_rel: thumb_orig_rel.clone(),
        print_id,
        cleared_print,
    };
    let manifest_bytes = to_pretty(&manifest).map_err(err)?;
    fs::write(entry_dir.join("manifest.json"), manifest_bytes).map_err(err)?;

    let thumbnail = thumb_orig_rel
        .as_deref()
        .and_then(|rel| encode_thumb_data_url(&files_dir.join(rel)));

    Ok(TrashItem {
        id: trash_id,
        kind,
        title,
        from,
        deleted_at,
        days_left: KEEP_DAYS,
        size: total_size,
        thumbnail,
        artifact_id: None,
        trash_name: None,
    })
}

pub(crate) fn trash_list_now(state: &AppState, device: Option<&Value>) -> CmdResult<Vec<TrashItem>> {
    require_owner(device)?;
    let root = lib_root(state)?;
    let now_s = now_unix_secs();
    prune_expired_media_trash(&root, now_s);

    let mut items: Vec<TrashItem> = Vec::new();

    // 1. Media trash entries.
    let mdir = media_trash_root(&root);
    if let Ok(rd) = fs::read_dir(&mdir) {
        for entry in rd.flatten() {
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            let Ok(bytes) = fs::read(p.join("manifest.json")) else {
                continue;
            };
            let Ok(m) = serde_json::from_slice::<MediaTrashManifest>(&bytes) else {
                continue;
            };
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
                days_left: days_left_from(&m.deleted_at, now_s),
                deleted_at: m.deleted_at,
                size,
                thumbnail,
                artifact_id: None,
                trash_name: None,
            });
        }
    }

    // 2. Vault trashed files across all models.
    if let Ok(store_root) = vault_store_root(state) {
        if let Ok(arts) = crate::vault::artifacts(state) {
            for rec in arts {
                let Ok(art) = serde_json::from_value::<vault::Artifact>(rec.record) else {
                    continue;
                };
                let trashed = vault::files::trash(&store_root, &art);
                if trashed.is_empty() {
                    continue;
                }
                let cover_thumb = art
                    .cover
                    .as_deref()
                    .and_then(|c| encode_thumb_data_url(&store_root.join(&art.folder).join(c)));
                for t in trashed {
                    let days_left = days_left_from(&t.at, now_s);
                    items.push(TrashItem {
                        id: format!("vault:{}:{}", art.id, t.file),
                        kind: "vault_file".into(),
                        title: t.from.clone(),
                        from: format!("Vault · {}", art.title),
                        deleted_at: t.at,
                        days_left,
                        size: t.size,
                        thumbnail: cover_thumb.clone(),
                        artifact_id: Some(art.id.clone()),
                        trash_name: Some(t.file),
                    });
                }
            }
        }
    }

    items.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
    Ok(items)
}

fn vault_store_root(state: &AppState) -> CmdResult<PathBuf> {
    let lib = state.library.read().unwrap();
    let lib = lib.as_ref().ok_or("No library is open.")?;
    let (recs, _) = lib.list_records(RecordKind::Setting).map_err(err)?;
    let store_path = recs
        .into_iter()
        .find(|r| r.record.get("id").and_then(Value::as_str) == Some("vault"))
        .and_then(|r| {
            r.record
                .get("stores")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(|s| s.get("path"))
                .and_then(Value::as_str)
                .map(String::from)
        })
        .ok_or_else(|| "No Vault store configured.".to_string())?;
    let p = PathBuf::from(&store_path);
    if p.is_absolute() {
        Ok(p)
    } else {
        Ok(lib_root(state)?.join(p))
    }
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
    if kind == "vault_file" {
        let art_id = artifact_id.ok_or("Missing model id.")?;
        let name = trash_name.ok_or("Missing trash filename.")?;
        let store_root = vault_store_root(state)?;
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

    for rel in &manifest.original_paths {
        if !rel.starts_with("media/") || rel.contains("..") {
            continue;
        }
        let src = files_dir.join(rel);
        if src.is_file() {
            let dst = root.join(rel);
            move_file_or_copy(&src, &dst)?;
        }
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
    if kind == "vault_file" {
        let art_id = artifact_id.ok_or("Missing model id.")?;
        let name = trash_name.ok_or("Missing trash filename.")?;
        let store_root = vault_store_root(state)?;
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

    // 2. Remove all Vault trashed files.
    if let Ok(store_root) = vault_store_root(state) {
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
    }

    Ok(json!({ "removed": removed }))
}

#[tauri::command]
pub fn trash_list(state: State<'_, AppState>) -> CmdResult<Vec<TrashItem>> {
    trash_list_now(&state, None)
}

#[tauri::command]
pub fn trash_restore(
    state: State<'_, AppState>,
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
    state: State<'_, AppState>,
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
pub fn trash_empty(state: State<'_, AppState>) -> CmdResult<Value> {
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
        // Seed a print record + finished picture sidecar & JPEG.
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
        fs::write(pic_dir.join("20261223-100000-finished.jpg"), b"\xff\xd8\xff\xd9").unwrap();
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
        assert_eq!(trashed.days_left, KEEP_DAYS);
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
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, trashed.id);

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
        assert_eq!(trash_list_now(&state, None).unwrap().len(), 1);
        let res = trash_empty_now(&state, None).unwrap();
        assert_eq!(res["removed"], 1);
        assert!(trash_list_now(&state, None).unwrap().is_empty());
        assert!(!media_trash_root(dir.path()).join(&trashed2.id).exists());
    }
}
