//! MyNotes apps of before on a Mac, for the notice that asks to put them in the Trash.
//!
//! The app of 0.4 is called MyNotes too. Dragging the new one over it replaces it; in another
//! folder it stays, and opened by mistake it offers to put its own engine back. Nothing here
//! moves or deletes an app: the student does, from the Finder.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::backend::locate::numbers;

/// The app up to 0.4, this one, and its first preview.
const IDENTIFIERS: &[&str] =
    &["com.gabrizanni.mynotes", "io.github.gabrizanni.mynotes.desktop", "io.github.gabrizanni.mynotes.desktop.preview"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OldApp {
    /// As the Finder shows it, without `.app`.
    pub name: String,
    pub version: String,
    #[serde(skip)]
    pub path: PathBuf,
}

#[derive(Deserialize)]
struct Info {
    #[serde(rename = "CFBundleIdentifier")]
    identifier: String,
    #[serde(rename = "CFBundleShortVersionString")]
    version: String,
}

/// The two folders where a Mac keeps apps; none on the other systems.
pub fn app_folders() -> Vec<PathBuf> {
    if !cfg!(target_os = "macos") {
        return Vec::new();
    }
    let own = std::env::var_os("HOME").map(|home| Path::new(&home).join("Applications"));
    [Some(PathBuf::from("/Applications")), own].into_iter().flatten().collect()
}

/// The MyNotes apps in `folders` that come before `version`. Only reads.
pub fn find(folders: &[PathBuf], version: &str) -> Vec<OldApp> {
    let mut found: Vec<OldApp> = folders
        .iter()
        .filter_map(|folder| std::fs::read_dir(folder).ok())
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let name = path.file_name()?.to_str()?.strip_suffix(".app")?.to_owned();
            let info: Info = plist::from_file(path.join("Contents/Info.plist")).ok()?;
            let old = IDENTIFIERS.contains(&info.identifier.as_str()) && numbers(&info.version) < numbers(version);
            old.then_some(OldApp { name, version: info.version, path })
        })
        .collect();
    found.sort_by(|one, other| one.path.cmp(&other.path));
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(folder: &Path, name: &str, identifier: &str, version: &str) -> PathBuf {
        let path = folder.join(name);
        std::fs::create_dir_all(path.join("Contents")).unwrap();
        let info = format!(
            "<plist version=\"1.0\"><dict><key>CFBundleIdentifier</key><string>{identifier}</string>\
             <key>CFBundleShortVersionString</key><string>{version}</string></dict></plist>"
        );
        std::fs::write(path.join("Contents/Info.plist"), info).unwrap();
        path
    }

    #[test]
    fn the_apps_of_before_are_named_and_the_others_are_left_out() {
        let root = std::env::temp_dir().join(format!("mynotes-old-apps-{}", std::process::id()));
        let (all, own) = (root.join("Applications"), root.join("home/Applications"));
        app(&all, "MyNotes.app", "io.github.gabrizanni.mynotes.desktop", "0.5.0"); // This one.
        app(&all, "Notes.app", "com.apple.Notes", "0.1");
        std::fs::create_dir_all(all.join("MyNotes broken.app")).unwrap();
        let native = app(&own, "MyNotes.app", "com.gabrizanni.mynotes", "0.4.1");
        app(&own, "MyNotes next.app", "io.github.gabrizanni.mynotes.desktop", "0.6.0");
        let preview = app(&own, "MyNotes Desktop Preview.app", "io.github.gabrizanni.mynotes.desktop.preview", "0.1.0");
        let found = find(&[all, own, root.join("missing")], "0.5.0");
        assert_eq!(found.iter().map(|old| &old.path).collect::<Vec<_>>(), [&preview, &native]);
        assert_eq!((found[1].name.as_str(), found[1].version.as_str()), ("MyNotes", "0.4.1"));
        assert!(native.is_dir() && preview.is_dir());
        std::fs::remove_dir_all(root).unwrap();
    }
}
