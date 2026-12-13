//! Indie game engine detection from a directory's shallow [`DirListing`].
//!
//! Pure classification over file names and direct subdirectory names (zero filesystem IO).

use crate::program_probe::DirListing;

/// Supported indie and desktop game engines for program profile / probe adaptation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProgramEngine {
    RenPy,
    Kirikiri,
    Godot,
    RpgMaker,
    Tyrano,
    WolfRpg,
    Unity,
    Unreal,
    Electron,
}

impl ProgramEngine {
    /// Stable engine identifier used in DTOs and frontend i18n keys (`program.engine.<id>`).
    pub fn as_str(self) -> &'static str {
        match self {
            ProgramEngine::RenPy => "renpy",
            ProgramEngine::Kirikiri => "krkr2",
            ProgramEngine::Godot => "godot",
            ProgramEngine::RpgMaker => "rpgmaker",
            ProgramEngine::Tyrano => "tyrano",
            ProgramEngine::WolfRpg => "wolfrpg",
            ProgramEngine::Unity => "unity",
            ProgramEngine::Unreal => "unreal",
            ProgramEngine::Electron => "electron",
        }
    }
}

/// Detect the most likely game engine from a program root's [`DirListing`].
///
/// Priority order puts dedicated VN / indie engines (Ren'Py, Kirikiri2, Godot, RPG Maker,
/// Tyrano, Wolf RPG) ahead of generic runtimes (Unity, Unreal, Electron).
pub fn detect_engine(listing: &DirListing) -> Option<ProgramEngine> {
    let files: Vec<String> = listing
        .files
        .iter()
        .map(|f| f.name.to_ascii_lowercase())
        .collect();
    let subdirs: Vec<String> = listing
        .subdirs
        .iter()
        .map(|d| d.to_ascii_lowercase())
        .collect();

    let has_file = |name: &str| files.iter().any(|f| f == name);
    let has_subdir = |name: &str| subdirs.iter().any(|d| d == name);
    let has_ext = |ext: &str| files.iter().any(|f| f.ends_with(ext));

    // 1. Ren'Py
    if has_subdir("renpy") || has_ext(".rpa") {
        return Some(ProgramEngine::RenPy);
    }

    // 2. Kirikiri / KRKR2
    if has_ext(".xp3")
        || has_file("krmovie.dll")
        || has_file("krdevui.dll")
        || has_file("krflash.dll")
        || has_file("startup.tjs")
    {
        return Some(ProgramEngine::Kirikiri);
    }

    // 3. Godot
    if has_file("project.godot")
        || (has_ext(".pck") && has_ext(".exe"))
        || files
            .iter()
            .any(|f| f.starts_with("godot") && f.ends_with(".dll"))
    {
        return Some(ProgramEngine::Godot);
    }

    // 4. RPG Maker (XP/VX/VXAce/MV/MZ)
    if has_ext(".rgss3a")
        || has_ext(".rgss2a")
        || has_ext(".rgssad")
        || files
            .iter()
            .any(|f| f.starts_with("rgss") && f.ends_with(".dll"))
        || (has_file("nw.dll") && has_file("package.json"))
        || (has_subdir("www") && has_ext(".exe"))
    {
        return Some(ProgramEngine::RpgMaker);
    }

    // 5. TyranoBuilder / TyranoScript
    if has_subdir("tyrano") {
        return Some(ProgramEngine::Tyrano);
    }

    // 6. Wolf RPG Editor
    if has_file("data.wolf") {
        return Some(ProgramEngine::WolfRpg);
    }

    // 7. Unity
    if has_file("unityplayer.dll") || has_file("gameassembly.dll") || has_subdir("monobleedingedge")
    {
        return Some(ProgramEngine::Unity);
    }

    // 8. Unreal
    if has_file("manifest_ufsfiles_win64.txt") || (has_subdir("engine") && has_ext(".exe")) {
        return Some(ProgramEngine::Unreal);
    }

    // 9. Electron / Chromium
    if has_file("icudtl.dat") || has_file("resources.pak") {
        return Some(ProgramEngine::Electron);
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::program_probe::{FileEntry, is_blacklisted_exe};

    fn make_listing(files: &[&str], subdirs: &[&str]) -> DirListing {
        DirListing {
            files: files
                .iter()
                .map(|n| FileEntry {
                    name: (*n).to_string(),
                    size: 1024,
                })
                .collect(),
            subdirs: subdirs.iter().map(|d| (*d).to_string()).collect(),
        }
    }

    #[test]
    fn detects_renpy_by_subdir_or_rpa() {
        assert_eq!(
            detect_engine(&make_listing(&["Game.exe"], &["renpy", "game"])),
            Some(ProgramEngine::RenPy)
        );
        assert_eq!(
            detect_engine(&make_listing(&["archive.rpa"], &[])),
            Some(ProgramEngine::RenPy)
        );
    }

    #[test]
    fn detects_krkr2_by_xp3_or_unpacked_dlls() {
        assert_eq!(
            detect_engine(&make_listing(&["Game.exe", "data.xp3"], &[])),
            Some(ProgramEngine::Kirikiri)
        );
        assert_eq!(
            detect_engine(&make_listing(&["Game.exe", "krmovie.dll"], &["data"])),
            Some(ProgramEngine::Kirikiri)
        );
        assert_eq!(
            detect_engine(&make_listing(&["startup.tjs"], &[])),
            Some(ProgramEngine::Kirikiri)
        );
    }

    #[test]
    fn detects_godot_only_with_exe_or_project_or_dll() {
        assert_eq!(
            detect_engine(&make_listing(&["MyGame.exe", "MyGame.pck"], &[])),
            Some(ProgramEngine::Godot)
        );
        assert_eq!(
            detect_engine(&make_listing(&["project.godot"], &[])),
            Some(ProgramEngine::Godot)
        );
        assert_eq!(
            detect_engine(&make_listing(&["godot_win64.dll"], &[])),
            Some(ProgramEngine::Godot)
        );
        // `.pck` alone without `.exe` must not be misclassified as Godot.
        assert_eq!(detect_engine(&make_listing(&["data.pck"], &[])), None);
    }

    #[test]
    fn detects_rpgmaker_tyrano_wolfrpg_unity_unreal_electron() {
        assert_eq!(
            detect_engine(&make_listing(&["Game.exe", "Game.rgss3a"], &[])),
            Some(ProgramEngine::RpgMaker)
        );
        assert_eq!(
            detect_engine(&make_listing(&["Game.exe", "nw.dll", "package.json"], &[])),
            Some(ProgramEngine::RpgMaker)
        );
        assert_eq!(
            detect_engine(&make_listing(&["Game.exe"], &["tyrano"])),
            Some(ProgramEngine::Tyrano)
        );
        assert_eq!(
            detect_engine(&make_listing(&["Game.exe", "Data.wolf"], &[])),
            Some(ProgramEngine::WolfRpg)
        );
        assert_eq!(
            detect_engine(&make_listing(&["Game.exe", "UnityPlayer.dll"], &[])),
            Some(ProgramEngine::Unity)
        );
        assert_eq!(
            detect_engine(&make_listing(&["Manifest_UFSFiles_Win64.txt"], &[])),
            Some(ProgramEngine::Unreal)
        );
        assert_eq!(
            detect_engine(&make_listing(&["app.exe", "icudtl.dat"], &[])),
            Some(ProgramEngine::Electron)
        );
    }

    #[test]
    fn blacklists_engine_helper_executables() {
        assert!(is_blacklisted_exe("MyGame.console.exe"));
        assert!(is_blacklisted_exe("python.exe"));
        assert!(is_blacklisted_exe("pythonw.exe"));
        assert!(is_blacklisted_exe("krkrconf.exe"));
        assert!(is_blacklisted_exe("cfgedit.exe"));
        assert!(is_blacklisted_exe("unins000.exe"));
        assert!(is_blacklisted_exe("unins001.exe"));
        assert!(!is_blacklisted_exe("MyGame.exe"));
    }
}
