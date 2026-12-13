//! `program.importExe`：从资源管理器拖入 `.exe` 文件，推断程序目录并登记为程序。
//!
//! ## 推断口径
//!
//! 1. 先检查拖入的 `.exe` 是否位于当前仓库已挂载的某个媒体源之下（最长前缀匹配）；
//! 2. 沿 `exe` 所在目录向上推断程序根目录：
//!    - 若处于常见运行库/架构子目录（`bin` / `binaries` / `win64` / `x64` …），最多上移两层；
//!    - 使用 `hp_core::program_probe::DirIndex` 的局部单层视图，复用 `resolve_program_root`：
//!      若当前层没有引擎指纹且父目录不是程序集合（也没有触发系统集合目录保护），则上移一层到父目录；
//! 3. 若命中已挂载源，直接在该源下幂等登记；若未命中任何源，自动把程序根的父目录挂载为源后再登记。

use std::path::{Component, Path, PathBuf};

use crate::AppState;
use crate::commands::shared::{
    ApiAsync, api_async, api_from_hp, ensure_repo_binding, with_repo_mut,
};
use hp_core::program_probe::{DirIndex, DirListing, FileEntry, ProgramRootKind, is_relevant_file};
use hp_core::{HpError, HpResult, MediaType, PROGRAM_MARK};
use hp_dto::{ProgramImportExeItem, ProgramImportExeResult, ProgramImportExeSkipped};
use hp_repo::{NewProgram, ProgramPatch};
use tauri::State;

use super::register::write_program_file_row;

const RUNTIME_SUBDIRS: &[&str] = &[
    "bin", "binaries", "lib", "win", "win32", "win64", "x64", "x86", "x86_64", "amd64", "release",
    "runtime",
];

const SYSTEM_COLLECTION_DIRS: &[&str] = &[
    "program files",
    "program files (x86)",
    "windows",
    "users",
    "desktop",
    "downloads",
    "documents",
    "programdata",
    "appdata",
];

/// `program.importExe`：批量导入拖入的 `.exe` 文件（推断程序目录并幂等登记）。
#[tauri::command]
pub(crate) async fn program_import_exe(
    repo_id: String,
    exe_paths: Vec<String>,
    state: State<'_, AppState>,
) -> ApiAsync<ProgramImportExeResult> {
    if let Err(e) = ensure_repo_binding(&state, &repo_id) {
        return api_async(api_from_hp(Err(e)));
    }
    let st = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        import_exe_blocking(&st, &repo_id, &exe_paths)
    })
    .await
    .map_err(|e| HpError::Io(format!("导入程序线程异常: {e}")))
    .and_then(|res| res);
    api_async(api_from_hp(outcome))
}

fn import_exe_blocking(
    state: &AppState,
    repo_id: &str,
    exe_paths: &[String],
) -> HpResult<ProgramImportExeResult> {
    let mut imported = Vec::new();
    let mut skipped = Vec::new();

    with_repo_mut(state, repo_id, |db| {
        for raw_path in exe_paths {
            let trimmed = raw_path.trim();
            if trimmed.is_empty() {
                continue;
            }
            let raw_p = PathBuf::from(trimmed);
            let abs = strip_verbatim_prefix(
                &std::fs::canonicalize(&raw_p).unwrap_or_else(|_| raw_p.clone()),
            );
            if !abs.is_file() {
                skipped.push(ProgramImportExeSkipped {
                    path: trimmed.to_string(),
                    reason: "文件不存在或不是普通文件".into(),
                });
                continue;
            }
            let is_exe = abs
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("exe"));
            if !is_exe {
                skipped.push(ProgramImportExeSkipped {
                    path: trimmed.to_string(),
                    reason: "仅支持导入 .exe 可执行文件".into(),
                });
                continue;
            }

            let sources = db.list_sources(repo_id)?;
            // 最长前缀匹配已挂载源（或已存在源）。
            let matched_source = sources
                .iter()
                .filter_map(|s| {
                    let s_root = strip_verbatim_prefix(
                        &std::fs::canonicalize(&s.local_path)
                            .unwrap_or_else(|_| PathBuf::from(&s.local_path)),
                    );
                    if is_strict_descendant(&abs, &s_root) {
                        Some((s, s_root))
                    } else {
                        None
                    }
                })
                .max_by_key(|(_, s_root)| s_root.as_os_str().len());

            // 确定 (source_id, source_path, source_mounted, program_root, exe_rel)
            let inferred_in_source = matched_source
                .as_ref()
                .and_then(|(_, s_root)| infer_program_root(&abs, Some(s_root)));

            let (source_id, source_path, source_mounted, program_root, exe_rel) =
                if let (Some((source, s_root)), Some((program_root, exe_rel))) =
                    (&matched_source, inferred_in_source)
                {
                    let _ = s_root;
                    (
                        source.id.as_str().to_string(),
                        source.local_path.clone(),
                        false,
                        program_root,
                        exe_rel,
                    )
                } else {
                    let Some((program_root, exe_rel)) = infer_program_root(&abs, None) else {
                        skipped.push(ProgramImportExeSkipped {
                            path: trimmed.to_string(),
                            reason: "无法推断该程序所在目录".into(),
                        });
                        continue;
                    };
                    let Some(mount_root) = program_root.parent().map(Path::to_path_buf) else {
                        skipped.push(ProgramImportExeSkipped {
                            path: trimmed.to_string(),
                            reason: "无法将磁盘根目录作为媒体源挂载".into(),
                        });
                        continue;
                    };
                    // 优先复用恰好以 mount_root 为根的已有源。
                    let existing_mount = sources.iter().find(|s| {
                        let sr = strip_verbatim_prefix(
                            &std::fs::canonicalize(&s.local_path)
                                .unwrap_or_else(|_| PathBuf::from(&s.local_path)),
                        );
                        paths_equal(&sr, &mount_root)
                    });
                    if let Some(src) = existing_mount {
                        (
                            src.id.as_str().to_string(),
                            src.local_path.clone(),
                            false,
                            program_root,
                            exe_rel,
                        )
                    } else {
                        let mount_str = mount_root.to_string_lossy().to_string();
                        let src = db.mount_source(repo_id, &mount_str, None, None)?;
                        (
                            src.id.as_str().to_string(),
                            src.local_path.clone(),
                            true,
                            program_root,
                            exe_rel,
                        )
                    }
                };

            let source_root_norm = strip_verbatim_prefix(
                &std::fs::canonicalize(&source_path)
                    .unwrap_or_else(|_| PathBuf::from(&source_path)),
            );
            let Some(dir_rel) = relative_slash(&source_root_norm, &program_root) else {
                skipped.push(ProgramImportExeSkipped {
                    path: trimmed.to_string(),
                    reason: "程序目录不在媒体源之内".into(),
                });
                continue;
            };

            let existing = db.get_file_by_path(&source_id, &dir_rel)?;
            let (file_id, created) = match existing {
                Some(row) => {
                    if row.media_type != MediaType::Program {
                        skipped.push(ProgramImportExeSkipped {
                            path: trimmed.to_string(),
                            reason: format!(
                                "该目录已被索引为 {}，无法自动登记为程序",
                                row.media_type.as_str()
                            ),
                        });
                        continue;
                    }
                    (row.id.as_str().to_string(), false)
                }
                None => {
                    let id = write_program_file_row(db, &source_id, &dir_rel, &program_root)?;
                    (id, true)
                }
            };

            let ext_before = db.get_program(&file_id)?;
            let prog = db.register_program(&NewProgram {
                file_id: file_id.clone(),
                display_name: None,
                exe_relative_path: Some(exe_rel.clone()),
                alt_launches_json: None,
                version: None,
                version_source: None,
            })?;
            // 若原本已登记但未设置主 exe，补设后确保更新 exe 并重置图标状态。
            if ext_before
                .as_ref()
                .and_then(|e| e.exe_relative_path.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
                && prog.exe_relative_path.as_deref() != Some(exe_rel.as_str())
            {
                db.update_program(
                    &file_id,
                    &ProgramPatch {
                        exe_relative_path: Some(Some(exe_rel.clone())),
                        ..Default::default()
                    },
                )?;
                state.thumb_cache.purge_program_icon(&file_id);
            }
            db.add_file_mark(&file_id, PROGRAM_MARK)?;
            db.unignore_program_dir(&source_id, &dir_rel)?;

            let program_name = prog
                .display_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| dir_rel.rsplit('/').next().unwrap_or(&dir_rel).to_string());

            imported.push(ProgramImportExeItem {
                file_id,
                source_id,
                dir_relative_path: dir_rel,
                exe_relative_path: exe_rel,
                program_name,
                created,
                source_mounted,
                source_path,
            });
        }
        Ok(ProgramImportExeResult { imported, skipped })
    })
}

/// 去掉 Windows `canonicalize` 产生的 `\\?\` / `\\?\UNC\` 前缀，便于与常规路径比对。
pub(crate) fn strip_verbatim_prefix(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p.to_path_buf()
    }
}

pub(crate) fn is_generic_runtime_subdir(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    RUNTIME_SUBDIRS.contains(&lower.as_str())
        || lower.starts_with("py3-windows-")
        || lower.starts_with("py2-windows-")
        || lower.starts_with("windows-x86")
        || lower.starts_with("windows-i686")
}

pub(crate) fn is_system_collection_dir(dir: &Path) -> bool {
    if dir.parent().is_none() {
        return true;
    }
    let Some(name) = dir.file_name().and_then(|n| n.to_str()) else {
        return true;
    };
    let lower = name.trim().to_ascii_lowercase();
    SYSTEM_COLLECTION_DIRS.contains(&lower.as_str())
}

/// 从 `.exe` 绝对路径推断程序根目录与相对启动路径。
///
/// `boundary_root` 为可选上界（媒体源根）：若传入，则推断出的程序根必须**严格位于**其下。
pub(crate) fn infer_program_root(
    exe_abs: &Path,
    boundary_root: Option<&Path>,
) -> Option<(PathBuf, String)> {
    let exe_dir = exe_abs.parent()?.to_path_buf();
    if let Some(bound) = boundary_root
        && !is_strict_descendant(&exe_dir, bound)
    {
        return None;
    }

    let mut current = exe_dir.clone();
    // 若 exe 落在 `Binaries/Win64`、`bin` 等通用运行时子目录，最多向上收两层。
    for _ in 0..2 {
        let Some(name) = current.file_name().and_then(|n| n.to_str()) else {
            break;
        };
        if !is_generic_runtime_subdir(name) {
            break;
        }
        let Some(parent) = current.parent().map(Path::to_path_buf) else {
            break;
        };
        if let Some(bound) = boundary_root
            && !is_strict_descendant(&parent, bound)
        {
            break;
        }
        if is_system_collection_dir(&parent) {
            break;
        }
        if count_program_like_siblings(&parent) >= 2 {
            break;
        }
        current = parent;
    }

    // 再用局部 `DirIndex::resolve_program_root` 判断是否属于"单包一层（如 多娜多娜/多娜多娜ver1.1）"。
    if let Some(parent) = current.parent().map(Path::to_path_buf) {
        let allowed_parent = boundary_root
            .map(|b| is_strict_descendant(&parent, b))
            .unwrap_or(true)
            && !is_system_collection_dir(&parent);
        if allowed_parent {
            let current_name = current
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("program")
                .to_string();
            let mut index = DirIndex::new();
            if let Some(parent_listing) = read_dir_listing(&parent) {
                let siblings = parent_listing.subdirs.clone();
                index.insert("root", parent_listing);
                for sub in siblings {
                    let sub_path = parent.join(&sub);
                    if let Some(sub_listing) = read_dir_listing(&sub_path) {
                        let grandchildren = sub_listing.subdirs.clone();
                        let sub_key = format!("root/{sub}");
                        index.insert(&sub_key, sub_listing);
                        for gc in grandchildren {
                            let gc_path = sub_path.join(&gc);
                            if let Some(gc_listing) = read_dir_listing(&gc_path) {
                                index.insert(&format!("{sub_key}/{gc}"), gc_listing);
                            }
                        }
                    }
                }
                let resolved = index.resolve_program_root(&format!("root/{current_name}"), "");
                if resolved.kind == ProgramRootKind::Wrapped && resolved.root == "root" {
                    current = parent;
                }
            }
        }
    }

    let exe_rel = relative_slash(&current, exe_abs)?;
    Some((current, exe_rel))
}

fn count_program_like_siblings(parent: &Path) -> usize {
    let Some(listing) = read_dir_listing(parent) else {
        return 0;
    };
    let mut index = DirIndex::new();
    let subdirs = listing.subdirs.clone();
    index.insert("", listing);
    let mut count = 0usize;
    for sub in subdirs {
        let sub_path = parent.join(&sub);
        if let Some(sub_listing) = read_dir_listing(&sub_path) {
            let grandchildren = sub_listing.subdirs.clone();
            index.insert(&sub, sub_listing);
            let mut has_exe = !index.exe_candidates(&sub).is_empty();
            if !has_exe {
                for gc in grandchildren {
                    if let Some(gc_listing) = read_dir_listing(&sub_path.join(&gc)) {
                        let gc_rel = format!("{sub}/{gc}");
                        index.insert(&gc_rel, gc_listing);
                        if !index.exe_candidates(&gc_rel).is_empty() {
                            has_exe = true;
                            break;
                        }
                    }
                }
            }
            if has_exe {
                count += 1;
            }
        }
    }
    count
}

fn read_dir_listing(dir: &Path) -> Option<DirListing> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut listing = DirListing::default();
    for entry in entries.flatten() {
        let fname = entry.file_name();
        let Some(name) = fname.to_str() else {
            continue;
        };
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            listing.subdirs.push(name.to_string());
            continue;
        }
        if !is_relevant_file(name) {
            continue;
        }
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        listing.files.push(FileEntry {
            name: name.to_string(),
            size,
        });
    }
    Some(listing)
}

fn paths_equal(a: &Path, b: &Path) -> bool {
    let ac: Vec<String> = a
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase())
        .collect();
    let bc: Vec<String> = b
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase())
        .collect();
    ac == bc
}

fn is_strict_descendant(path: &Path, ancestor: &Path) -> bool {
    let pc: Vec<String> = path
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase())
        .collect();
    let ac: Vec<String> = ancestor
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase())
        .collect();
    pc.len() > ac.len() && pc[..ac.len()] == ac[..]
}

fn relative_slash(base: &Path, target: &Path) -> Option<String> {
    let bc: Vec<_> = base.components().collect();
    let tc: Vec<_> = target.components().collect();
    if tc.len() <= bc.len() {
        return None;
    }
    for (a, b) in bc.iter().zip(tc.iter()) {
        if a.as_os_str().to_string_lossy().to_ascii_lowercase()
            != b.as_os_str().to_string_lossy().to_ascii_lowercase()
        {
            return None;
        }
    }
    let parts: Vec<String> = tc[bc.len()..]
        .iter()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().to_string()),
            _ => None,
        })
        .collect();
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn direct_exe_with_sibling_games_stays_at_game_dir() {
        let tmp = tempfile::tempdir().expect("临时目录");
        let root = tmp.path().join("Games");
        let alpha = root.join("Alpha");
        let beta = root.join("Beta");
        std::fs::create_dir_all(&alpha).unwrap();
        std::fs::create_dir_all(&beta).unwrap();
        let alpha_exe = alpha.join("Alpha.exe");
        std::fs::write(&alpha_exe, b"MZ").unwrap();
        std::fs::write(beta.join("Beta.exe"), b"MZ").unwrap();

        let (prog_root, exe_rel) = infer_program_root(&alpha_exe, Some(&root)).expect("应推断成功");
        assert_eq!(prog_root, alpha);
        assert_eq!(exe_rel, "Alpha.exe");
    }

    #[test]
    fn wrapped_version_folder_without_fingerprint_promotes_parent() {
        let tmp = tempfile::tempdir().expect("临时目录");
        let source_root = tmp.path().join("SLG");
        let outer = source_root.join("多娜多娜");
        let inner = outer.join("多娜多娜ver1.1");
        std::fs::create_dir_all(&inner).unwrap();
        let exe = inner.join("Game.exe");
        std::fs::write(&exe, b"MZ").unwrap();

        let (prog_root, exe_rel) =
            infer_program_root(&exe, Some(&source_root)).expect("应推断成功");
        assert_eq!(prog_root, outer);
        assert_eq!(exe_rel, "多娜多娜ver1.1/Game.exe");
    }

    #[test]
    fn fingerprinted_folder_stays_at_exe_dir() {
        let tmp = tempfile::tempdir().expect("临时目录");
        let source_root = tmp.path().join("SLG");
        let inner = source_root.join("多娜多娜").join("ver1.1");
        std::fs::create_dir_all(&inner).unwrap();
        let exe = inner.join("Game.exe");
        std::fs::write(&exe, b"MZ").unwrap();
        std::fs::write(inner.join("UnityPlayer.dll"), b"dll").unwrap();

        let (prog_root, exe_rel) =
            infer_program_root(&exe, Some(&source_root)).expect("应推断成功");
        assert_eq!(prog_root, inner);
        assert_eq!(exe_rel, "Game.exe");
    }

    #[test]
    fn nested_runtime_subdirs_step_up_to_program_root() {
        let tmp = tempfile::tempdir().expect("临时目录");
        let source_root = tmp.path().join("Games");
        let game = source_root.join("MyGame");
        let win64 = game.join("Binaries").join("Win64");
        std::fs::create_dir_all(&win64).unwrap();
        let exe = win64.join("MyGame.exe");
        std::fs::write(&exe, b"MZ").unwrap();
        // 加一个同级游戏，防止继续上移到 source_root
        let other = source_root.join("OtherGame");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("Other.exe"), b"MZ").unwrap();

        let (prog_root, exe_rel) =
            infer_program_root(&exe, Some(&source_root)).expect("应推断成功");
        assert_eq!(prog_root, game);
        assert_eq!(exe_rel, "Binaries/Win64/MyGame.exe");
    }

    #[test]
    fn boundary_root_is_never_selected_as_program_root() {
        let tmp = tempfile::tempdir().expect("临时目录");
        let source_root = tmp.path().join("Source");
        std::fs::create_dir_all(&source_root).unwrap();
        let exe = source_root.join("Direct.exe");
        std::fs::write(&exe, b"MZ").unwrap();

        assert!(infer_program_root(&exe, Some(&source_root)).is_none());
    }

    #[test]
    fn renpy_lib_exe_steps_up_to_game_root() {
        let tmp = tempfile::tempdir().expect("临时目录");
        let source_root = tmp.path().join("Games");
        let game = source_root.join("MyRenpyGame");
        let py_dir = game.join("lib").join("py3-windows-x86_64");
        std::fs::create_dir_all(&py_dir).unwrap();
        let exe = py_dir.join("MyRenpyGame.exe");
        std::fs::write(&exe, b"MZ").unwrap();
        let other = source_root.join("OtherGame");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("Other.exe"), b"MZ").unwrap();

        let (prog_root, exe_rel) =
            infer_program_root(&exe, Some(&source_root)).expect("应推断到游戏根目录");
        assert_eq!(prog_root, game);
        assert_eq!(exe_rel, "lib/py3-windows-x86_64/MyRenpyGame.exe");
    }
}
