//! Which cloud drive a folder is in, told from where it is.
//!
//! A library in a cloud drive is fine for one or two computers without a Hub.
//! Once a Hub looks after it, other computers join the Hub instead of opening
//! the same folder, so SpoolBook has to know which kind of folder it has.

use std::path::{Component, Path};

const ICLOUD: &str = "iCloud Drive";
const ONEDRIVE: &str = "OneDrive";
const GOOGLE: &str = "Google Drive";
const DROPBOX: &str = "Dropbox";

/// The cloud drive `path` is in, if any. Looks at names and links only; it
/// never opens or downloads a file.
pub fn cloud_drive(path: &Path) -> Option<&'static str> {
    // A link into a cloud drive counts, and so does a folder shown by its own path.
    let real = path.canonicalize().ok();
    by_name(path).or_else(|| real.as_deref().and_then(by_name)).or_else(|| by_system(real.as_deref().unwrap_or(path)))
}

fn by_name(path: &Path) -> Option<&'static str> {
    let names: Vec<String> = path.components().filter_map(|c| if let Component::Normal(n) = c { Some(n.to_string_lossy().to_lowercase()) } else { None }).collect();
    // macOS keeps the providers' folders here: "OneDrive-Personal", "GoogleDrive-me@example.com".
    let provider = names.iter().position(|n| n == "cloudstorage").filter(|&i| i > 0 && names[i - 1] == "library").and_then(|i| names.get(i + 1));
    if let Some(p) = provider {
        return Some(match p.split('-').next().unwrap_or_default() {
            "onedrive" => ONEDRIVE,
            "googledrive" => GOOGLE,
            "dropbox" => DROPBOX,
            "box" => "Box",
            "protondrive" => "Proton Drive",
            "iclouddrive" => ICLOUD,
            _ => "a cloud drive",
        });
    }
    names.iter().find_map(|n| match n.as_str() {
        "mobile documents" | "iclouddrive" | "icloud drive" => Some(ICLOUD),
        "onedrive" => Some(ONEDRIVE),
        // "OneDrive - Contoso" for work and school accounts.
        n if n.starts_with("onedrive - ") => Some(ONEDRIVE),
        "google drive" | "googledrive" | "my drive" => Some(GOOGLE),
        "dropbox" => Some(DROPBOX),
        n if n.starts_with("dropbox (") => Some(DROPBOX),
        "nextcloud" => Some("Nextcloud"),
        "pclouddrive" | "pcloud drive" => Some("pCloud"),
        "proton drive" => Some("Proton Drive"),
        _ => None,
    })
}

/// What the system says about folders whose name doesn't tell.
fn by_system(real: &Path) -> Option<&'static str> {
    for var in ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"] {
        if cfg!(windows) && std::env::var_os(var).and_then(|d| Path::new(&d).canonicalize().ok()).is_some_and(|d| real.starts_with(d)) {
            return Some(ONEDRIVE);
        }
    }
    if cfg!(target_os = "macos") {
        return icloud_home(real, Path::new(&std::env::var_os("HOME")?));
    }
    None
}

/// macOS can keep Desktop and Documents in iCloud Drive. They stay where they
/// are, and iCloud Drive then holds a link to each.
fn icloud_home(real: &Path, home: &Path) -> Option<&'static str> {
    let home = home.canonicalize().ok()?;
    ["Documents", "Desktop"].iter().find(|n| real.starts_with(home.join(n))).and_then(|n| {
        let linked = std::fs::read_link(home.join("Library/Mobile Documents/com~apple~CloudDocs").join(n)).ok()?;
        (linked.canonicalize().ok()? == home.join(n).canonicalize().ok()?).then_some(ICLOUD)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_a_cloud_drive_from_its_path() {
        for (path, cloud) in [
            ("/Users/sam/Library/Mobile Documents/com~apple~CloudDocs/SpoolBook", Some(ICLOUD)),
            ("/Users/sam/Library/CloudStorage/OneDrive-Personal/SpoolBook", Some(ONEDRIVE)),
            ("/Users/sam/Library/CloudStorage/GoogleDrive-sam@example.com/My Drive/SpoolBook", Some(GOOGLE)),
            ("/Users/sam/Library/CloudStorage/SomethingNew-1/SpoolBook", Some("a cloud drive")),
            ("/Users/sam/Dropbox (Personal)/SpoolBook", Some(DROPBOX)),
            ("/home/sam/Nextcloud/SpoolBook", Some("Nextcloud")),
            ("/home/sam/OneDrive - Contoso/SpoolBook", Some(ONEDRIVE)),
            ("/home/sam/iCloudDrive/SpoolBook", Some(ICLOUD)),
            ("/home/sam/SpoolBook", None),
            ("/Volumes/workshop/SpoolBook", None),
            ("/home/sam/cloudstorage/SpoolBook", None),
            ("/home/sam/Dropbox backup/SpoolBook", None),
        ] {
            assert_eq!(by_name(Path::new(path)), cloud, "{path}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn tells_a_cloud_drive_on_windows() {
        assert_eq!(by_name(Path::new(r"C:\Users\sam\OneDrive\SpoolBook")), Some(ONEDRIVE));
        assert_eq!(by_name(Path::new(r"G:\My Drive\SpoolBook")), Some(GOOGLE));
        assert_eq!(by_name(Path::new(r"D:\SpoolBook")), None);
    }

    #[cfg(unix)]
    #[test]
    fn follows_links_and_a_synced_documents_folder() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let lib = home.join("Documents/SpoolBook");
        std::fs::create_dir_all(&lib).unwrap();
        assert_eq!(icloud_home(&lib, &home), None);
        let icloud = home.join("Library/Mobile Documents/com~apple~CloudDocs");
        std::fs::create_dir_all(&icloud).unwrap();
        std::os::unix::fs::symlink(home.join("Documents"), icloud.join("Documents")).unwrap();
        assert_eq!(icloud_home(&lib, &home), Some(ICLOUD));
        assert_eq!(icloud_home(&home.join("Pictures"), &home), None);

        std::fs::create_dir_all(home.join("Dropbox/SpoolBook")).unwrap();
        std::os::unix::fs::symlink(home.join("Dropbox/SpoolBook"), home.join("lib")).unwrap();
        assert_eq!(cloud_drive(&home.join("lib")), Some(DROPBOX));
    }
}
