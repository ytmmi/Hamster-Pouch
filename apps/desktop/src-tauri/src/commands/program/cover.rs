//! `program.cover` / `program.setCover` / `program.exeCandidates`（D268 / 规划 §15.6）。
//!
//! 这三条命令补的是**两个既有缺陷**：
//!
//! | 缺陷 | 症状 | 本文件怎么修 |
//! | --- | --- | --- |
//! | **D-3 封面块空转** | 档案面板的三元表达式**两个分支返回同一个 `iconPath`**——`cover_file_name` 设了也看不出区别 | `program.cover` 把**封面**（程序目录里的裸文件名 → 绝对路径）与**图标**（缓存 WebP）分开给，面板不再混用 |
//! | **D-1 主 exe 永远补不上** | `launch.rs` 的 `needs_setup(Vec::new())` 恒空 ⇒ 面板"就地展开候选"是死代码 | `program.exeCandidates` 读**已登记**程序根这一层，给出可选项 |
//!
//! ## 三条各自的安全边界
//!
//! 1. **前端不传路径**（`shared/api/program.ts` 头注释的纪律）。`program.setCover` 收的是
//!    **裸文件名**，不是路径；后端把它拼到程序根之下并校验"就在这一层"。
//! 2. **`program.setCover` 只改索引**（`programs.cover_file_name`）——**不复制、不改名任何磁盘文件**。
//!    封面是"指定哪张图"，不是"生成一张图"（规划 §15.11 第 1 条）。
//! 3. **`program.exeCandidates` 只 `read_dir` 程序根这一层**，不递归（规划 §15.6）。
//!    递归会把 Unity 的 `*_Data\` 里几万个文件也翻一遍，而可选项本来就该是"根目录里那几个启动器"。
//!
//! ## 候选判据与 `program.candidates` **同源**
//!
//! 两者都用 `hp_core::program_probe` 的 `is_blacklisted_exe` / `looks_like_launcher`，
//! 因此不会各自漂移（"候选面板说这个能启动、档案里却找不到它"是两套判据的必然结局）。

use std::path::{Path, PathBuf};

use crate::commands::shared::{
    ApiAsync, ApiResponse, HpError, HpResult, api_async, api_from_hp, ensure_repo_binding,
    with_repo, with_repo_mut,
};
use serde::Serialize;
use tauri::State;

use super::register::build_program_detail;
use crate::AppState;

/// 用户通过文件选择或拖入设置的自定义封面在 `programs.cover_file_name` 中的前缀。
pub(crate) const USER_COVER_PREFIX: &str = "user:";

/// 解析 `user:<裸文件名>` 自定义封面；非自定义或文件名不安全则返回 `None`。
pub(crate) fn parse_user_cover_name(raw: &str) -> Option<&str> {
    let rest = raw.trim().strip_prefix(USER_COVER_PREFIX)?;
    hp_core::is_safe_cover_file_name(rest).then_some(rest)
}

/// 解析 `programs.cover_file_name` 对应的磁盘路径（自定义封面走 `data/user/covers/`，
/// 否则走程序根目录）。
fn resolve_cover_path(root: &Path, cover_name: &str) -> Option<PathBuf> {
    if let Some(user_name) = parse_user_cover_name(cover_name) {
        let dir = crate::commands::shared::user_covers_dir().ok()?;
        let p = dir.join(user_name);
        return p.is_file().then_some(p);
    }
    let p = root.join(cover_name);
    p.is_file().then_some(p)
}

/// 当旧封面是用户自定义封面时，将其移入可清理缓存目录并打上 `.cleanable.json` 标记。
pub(crate) fn mark_replaced_custom_cover(
    cache: &hp_media::ThumbnailCache,
    file_id: &str,
    old_cover: Option<&str>,
) {
    let Some(old) = old_cover else {
        return;
    };
    let Some(name) = parse_user_cover_name(old) else {
        return;
    };
    let Ok(dir) = crate::commands::shared::user_covers_dir() else {
        return;
    };
    let _ = cache.mark_cleanable_program_cover(&dir.join(name), file_id, name);
}

/// `program.cover` 的应答。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProgramCoverOutcome {
    /// 封面图的**绝对路径**；`null` = 没设封面（前端回落到图标 → 文字封面）。
    ///
    /// 与 `program.icon` 的 `path` **是两个东西**：那条是缓存里的 WebP 图标，
    /// 这条是用户指定的原图。混用会让"设了封面也不变"（缺陷 D-3 的症状）。
    pub path: Option<String>,
    /// 程序目录里**可用作封面**的图片（裸文件名，供「设为封面」的候选列表）。
    ///
    /// 只读程序根**这一层**、只认常见图片后缀；空数组 = 这个目录里没有图。
    pub candidates: Vec<String>,
}

/// `program.exeCandidates` 的应答。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProgramExeCandidatesOutcome {
    /// 主 exe 的候选（相对程序根的路径 + 显示标签）。
    ///
    /// **当前主 exe 恒排第一**（若已设），其余按"像启动器 + 体积"粗排——
    /// 与 `program.candidates` 的排序口径一致。
    pub candidates: Vec<hp_dto::ProgramLaunchItem>,
}

/// 可用作封面的图片后缀（小写，不带点）。
const COVER_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp", "gif", "ico", "svg"];

/// 识别自定义封面图片的格式（沿用 `hp_book::detect_image_ext` 并补充 `.ico`）。
fn detect_cover_image_ext(bytes: &[u8]) -> Option<&'static str> {
    if let Some(ext) = hp_book::detect_image_ext(bytes) {
        return Some(ext);
    }
    if bytes.len() >= 4 && bytes[0..4] == [0x00, 0x00, 0x01, 0x00] {
        return Some("ico");
    }
    None
}

/// 将用户选择或拖入的图片原子写入指定封面目录，返回裸文件名。
fn write_custom_cover_to_dir(dir: &Path, file_id: &str, src_path: &Path) -> HpResult<String> {
    let bytes = std::fs::read(src_path)
        .map_err(|e| HpError::Io(format!("读取封面图片失败 {}: {e}", src_path.display())))?;
    let ext = detect_cover_image_ext(&bytes).ok_or_else(|| {
        HpError::InvalidArgument(format!(
            "不支持的封面图片格式（支持 {}）：{}",
            COVER_EXTS.join(" / "),
            src_path.display()
        ))
    })?;
    let token = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let name = format!("program-{file_id}-{token}.{ext}");
    if !hp_core::is_safe_cover_file_name(&name) {
        return Err(HpError::InvalidArgument(format!(
            "文件 ID 不能用作封面文件名: {file_id}"
        )));
    }
    std::fs::create_dir_all(dir).map_err(|e| HpError::Io(format!("创建封面目录失败: {e}")))?;
    let target = dir.join(&name);
    let tmp = dir.join(format!("{name}.tmp"));
    std::fs::write(&tmp, &bytes).map_err(|e| HpError::Io(format!("写入封面失败: {e}")))?;
    std::fs::rename(&tmp, &target).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        HpError::Io(format!("提交封面失败: {e}"))
    })?;
    Ok(name)
}

/// 取一个已登记程序行的**程序根绝对路径**（三条命令共用的第一步）。
///
/// 顺带做掉两件事：① 该行必须是程序行（否则 `cover` 会去读一个普通文件所在的目录）；
/// ② 源必须还在（离线源上拼出来的路径没有意义）。
fn program_root_of(
    db: &hp_repo::RepoDb,
    file_id: &str,
) -> HpResult<(hp_core::FileIndexRow, PathBuf)> {
    let row = db
        .get_file(file_id)?
        .ok_or_else(|| HpError::NotFound(format!("文件不存在: {file_id}")))?;
    if !row.media_type.is_program() {
        return Err(HpError::InvalidArgument(format!(
            "该条目不是程序: {file_id}"
        )));
    }
    let source = db
        .get_source(row.source_id.as_str())?
        .ok_or_else(|| HpError::NotFound("媒体源不存在".into()))?;
    let root = PathBuf::from(&source.local_path).join(&row.relative_path);
    Ok((row, root))
}

/// `program.cover`：读封面路径 + 列出目录内的封面候选。
#[tauri::command]
pub(crate) async fn program_cover(
    repo_id: String,
    file_id: String,
    state: State<'_, AppState>,
) -> ApiAsync<ProgramCoverOutcome> {
    let st = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let (root, cover_name) = with_repo(&st, &repo_id, |db| {
            let (_row, root) = program_root_of(db, &file_id)?;
            let ext = db.get_program(&file_id)?;
            let cover_name = ext
                .as_ref()
                .and_then(|p| p.cover_file_name.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            Ok((root, cover_name))
        })?;
        let path = cover_name
            .and_then(|name| resolve_cover_path(&root, &name))
            .map(|p| p.to_string_lossy().to_string());
        Ok(ProgramCoverOutcome {
            path,
            candidates: cover_candidates(&root),
        })
    })
    .await
    .map_err(|e| HpError::Io(format!("封面读取线程异常: {e}")))
    .and_then(|res| res);
    api_async(api_from_hp(outcome))
}

/// `program.setCover`：把某个**裸文件名**定为封面（只改索引）。
///
/// 校验三道，缺一不可：
/// 1. 名字必须是**裸文件名**（不含分隔符、不是绝对路径、不是 `..`）——
///    否则前端就能借这条命令指向机器上的任意文件；
/// 2. 该文件必须真的在程序根**这一层**（不许指向子目录里的东西）；
/// 3. 后缀必须是图片（见 [`COVER_EXTS`]）。
///
/// 传空串 = **清除封面**（回落到图标 → 文字封面），不报错。
#[tauri::command]
pub(crate) fn program_set_cover(
    repo_id: String,
    file_id: String,
    file_name: String,
    state: State<AppState>,
) -> ApiResponse<hp_dto::ProgramDetail> {
    let outcome = (|| -> HpResult<hp_dto::ProgramDetail> {
        let (prev_cover, new_cover, detail) = with_repo_mut(&state, &repo_id, |db| {
            let (_row, root) = program_root_of(db, &file_id)?;
            let prev_cover = db.get_program(&file_id)?.and_then(|p| p.cover_file_name);
            let name = file_name.trim();
            // 其余字段一律 `None` = 不动（`ProgramPatch` 的三态：None 不改 / Some(None) 清空 / Some(Some) 改）。
            let cover_file_name = if name.is_empty() {
                Some(None)
            } else {
                validate_cover_name(name, &root)?;
                Some(Some(name.to_string()))
            };
            let next_val = cover_file_name.as_ref().and_then(|v| v.clone());
            db.update_program(
                &file_id,
                &hp_repo::ProgramPatch {
                    exe_relative_path: None,
                    alt_launches_json: None,
                    version: None,
                    version_source: None,
                    display_name: None,
                    description: None,
                    cover_file_name,
                },
            )?;
            let detail = build_program_detail(db, &file_id)?;
            Ok((prev_cover, next_val, detail))
        })?;
        if prev_cover.as_deref() != new_cover.as_deref() {
            mark_replaced_custom_cover(&state.thumb_cache, &file_id, prev_cover.as_deref());
        }
        Ok(detail)
    })();
    api_from_hp(outcome)
}

/// `program.setCustomCover`：从本机任意图片路径拷贝自定义封面到 `data/user/covers/`，
/// 并把旧自定义封面标记为可清理的缓存文件。
#[tauri::command]
pub(crate) async fn program_set_custom_cover(
    repo_id: String,
    file_id: String,
    source_path: String,
    state: State<'_, AppState>,
) -> ApiAsync<hp_dto::ProgramDetail> {
    if let Err(e) = ensure_repo_binding(&state, &repo_id) {
        return api_async(api_from_hp(Err(e)));
    }
    let st = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let trimmed = source_path.trim();
        if trimmed.is_empty() {
            return Err(HpError::InvalidArgument("封面图片路径不能为空".into()));
        }
        // 先校验目标确实是已登记的程序行。
        with_repo(&st, &repo_id, |db| {
            let _ = program_root_of(db, &file_id)?;
            Ok(())
        })?;

        let covers_dir = crate::commands::shared::user_covers_dir().map_err(HpError::Io)?;
        let stored_name = write_custom_cover_to_dir(&covers_dir, &file_id, Path::new(trimmed))?;
        let stored_db_val = format!("{USER_COVER_PREFIX}{stored_name}");

        let db_res = with_repo_mut(&st, &repo_id, |db| {
            let prev_cover = db.get_program(&file_id)?.and_then(|p| p.cover_file_name);
            db.update_program(
                &file_id,
                &hp_repo::ProgramPatch {
                    cover_file_name: Some(Some(stored_db_val.clone())),
                    ..Default::default()
                },
            )?;
            let detail = build_program_detail(db, &file_id)?;
            Ok((prev_cover, detail))
        });

        match db_res {
            Ok((prev_cover, detail)) => {
                mark_replaced_custom_cover(&st.thumb_cache, &file_id, prev_cover.as_deref());
                Ok(detail)
            }
            Err(err) => {
                let _ = std::fs::remove_file(covers_dir.join(&stored_name));
                Err(err)
            }
        }
    })
    .await
    .map_err(|e| HpError::Io(format!("设置自定义封面线程异常: {e}")))
    .and_then(|res| res);
    api_async(api_from_hp(outcome))
}

/// `program.exeCandidates`：主 exe 的候选（**读文件系统、不落库**）。
///
/// 与 `program.candidates` 的 `exeCandidates` 同一套判据，但作用对象是**已登记**的程序根
/// ——那正是"补设主 exe"最需要它的时刻（旧版只有未登记的目录拿得到候选，D-1 的形态）。
#[tauri::command]
pub(crate) async fn program_exe_candidates(
    repo_id: String,
    file_id: String,
    state: State<'_, AppState>,
) -> ApiAsync<ProgramExeCandidatesOutcome> {
    let st = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let (root, current) = with_repo(&st, &repo_id, |db| {
            let (_row, root) = program_root_of(db, &file_id)?;
            let ext = db.get_program(&file_id)?;
            let current = ext
                .as_ref()
                .and_then(|p| p.exe_relative_path.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            Ok((root, current))
        })?;
        Ok(ProgramExeCandidatesOutcome {
            candidates: exe_candidates(&root, current.as_deref()),
        })
    })
    .await
    .map_err(|e| HpError::Io(format!("启动项枚举线程异常: {e}")))
    .and_then(|res| res);
    api_async(api_from_hp(outcome))
}

// ============================== 纯函数（便于单测与门禁驱动） ==============================

/// 校验一个"裸文件名"是否可以当封面。
///
/// 三条拒绝理由都直接对应一条安全边界（见 [`program_set_cover`] 的文档）。
fn validate_cover_name(name: &str, root: &Path) -> HpResult<()> {
    let trimmed = name.trim();
    // ① 必须是裸文件名：不得含分隔符、不得是绝对路径（含盘符）、不得上跳。
    if trimmed.contains('/') || trimmed.contains('\\') {
        return Err(HpError::InvalidArgument(format!(
            "封面必须是程序根目录里的裸文件名（不含路径分隔符）: {trimmed}"
        )));
    }
    if trimmed == "." || trimmed == ".." || trimmed.contains(':') {
        return Err(HpError::InvalidArgument(format!("封面名不合法: {trimmed}")));
    }
    // ③ 后缀必须是图片（`ext != trimmed` 用来排除"没有后缀"的情形）。
    let ok_ext = trimmed
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .is_some_and(|e| COVER_EXTS.contains(&e.as_str()));
    if !ok_ext {
        return Err(HpError::InvalidArgument(format!(
            "封面必须是图片（{}）: {trimmed}",
            COVER_EXTS.join(" / ")
        )));
    }
    // ② 必须真的在程序根**这一层**。
    if !root.join(trimmed).is_file() {
        return Err(HpError::InvalidArgument(format!(
            "程序目录里没有这张图: {trimmed}"
        )));
    }
    Ok(())
}

/// 程序根目录里可用作封面的图片（裸文件名，按名字升序、忽略大小写）。
///
/// 只读**这一层**：封面是"程序那张脸"，放进子目录里去找会挑到引擎素材
/// （Unity 的 `*_Data\` 里有成百上千张，那些不是封面）。
fn cover_candidates(root: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .filter_map(|e| e.file_name().to_str().map(str::to_string))
        .filter(|name| is_cover_name(name))
        .collect();
    names.sort_by_key(|n| n.to_lowercase());
    names
}

/// 这个文件名看起来是不是一张可用作封面的图。
fn is_cover_name(name: &str) -> bool {
    name.rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .is_some_and(|e| COVER_EXTS.contains(&e.as_str()))
}

/// 程序根这一层的 exe 候选（**当前主 exe 恒排第一**）。
///
/// 判据与 `program.candidates` 同源（`is_blacklisted_exe` / `looks_like_launcher`），
/// 排序口径也一致：像启动器的优先 → 体积大的优先 → 名字序兜底（保证多次调用顺序稳定）。
fn exe_candidates(root: &Path, current: Option<&str>) -> Vec<hp_dto::ProgramLaunchItem> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut scored: Vec<(u8, u64, String)> = Vec::new();
    let mut subdirs: Vec<String> = Vec::new();
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if ft.is_dir() {
            subdirs.push(name);
            continue;
        }
        if !ft.is_file() || !name.to_lowercase().ends_with(".exe") {
            continue;
        }
        if hp_core::program_probe::is_blacklisted_exe(&name) {
            continue;
        }
        let rank = u8::from(!hp_core::program_probe::looks_like_launcher(&name));
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        scored.push((rank, size, name));
    }

    // 根目录没有可用 exe 时，回退枚举一层非引擎内部子目录（如 `win64/`、`bin/`、`游戏本体/`）。
    if scored.is_empty() {
        subdirs.sort();
        for sub in subdirs {
            if is_internal_engine_subdir(&sub) || hp_core::program_probe::is_vendored_dir_name(&sub)
            {
                continue;
            }
            let Ok(sub_entries) = std::fs::read_dir(root.join(&sub)) else {
                continue;
            };
            for entry in sub_entries.flatten() {
                if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                    continue;
                }
                let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                    continue;
                };
                if !name.to_lowercase().ends_with(".exe")
                    || hp_core::program_probe::is_blacklisted_exe(&name)
                {
                    continue;
                }
                let rel = format!("{sub}/{name}");
                let rank = u8::from(!hp_core::program_probe::looks_like_launcher(&name));
                let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                scored.push((rank, size, rel));
            }
        }
    }

    scored.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)).then(a.2.cmp(&b.2)));

    let mut items: Vec<hp_dto::ProgramLaunchItem> = scored
        .into_iter()
        .map(|(_, _, name)| hp_dto::ProgramLaunchItem {
            label: exe_label(&name),
            path: name,
        })
        .collect();
    // 当前主 exe **恒排第一**：用户已经选过它，下拉框第一项必须是"当前值"，
    // 否则看起来像没设。哪怕它已被判成"不像启动器"、或已从磁盘上消失。
    if let Some(cur) = current {
        match items.iter().position(|it| it.path == cur) {
            Some(pos) => {
                let item = items.remove(pos);
                items.insert(0, item);
            }
            None => items.insert(
                0,
                hp_dto::ProgramLaunchItem {
                    label: exe_label(cur),
                    path: cur.to_string(),
                },
            ),
        }
    }
    items
}

/// 引擎内部资源/运行时子目录：回退枚举一层子目录 exe 时跳过。
fn is_internal_engine_subdir(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "renpy" | "lib" | "plugin" | "plugins" | "savedata" | "www" | "engine"
    ) || lower.ends_with("_data")
}

/// exe 文件名 → 显示标签（去 `.exe` 后缀，保留其余）。
fn exe_label(name: &str) -> String {
    let file_name = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let stem = file_name
        .strip_suffix(".exe")
        .or_else(|| file_name.strip_suffix(".EXE"))
        .unwrap_or(file_name);
    if stem.trim().is_empty() {
        file_name.to_string()
    } else {
        stem.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root() -> tempfile::TempDir {
        tempfile::tempdir().expect("临时目录")
    }

    #[test]
    fn cover_candidates_only_reads_the_program_root_and_only_images() {
        let dir = temp_root();
        let p = dir.path();
        std::fs::write(p.join("cover.png"), b"x").unwrap();
        std::fs::write(p.join("Banner.JPG"), b"x").unwrap();
        std::fs::write(p.join("readme.txt"), b"x").unwrap();
        std::fs::write(p.join("Game.exe"), b"x").unwrap();
        // 子目录里的图**不得**进候选（那是引擎素材，不是封面）。
        std::fs::create_dir(p.join("game_Data")).unwrap();
        std::fs::write(p.join("game_Data").join("art.png"), b"x").unwrap();
        let names = cover_candidates(p);
        // 忽略大小写排序：Banner.JPG 在 cover.png 之前。
        assert_eq!(
            names,
            vec!["Banner.JPG".to_string(), "cover.png".to_string()]
        );
    }

    #[test]
    fn cover_name_validation_rejects_paths_and_non_images() {
        let dir = temp_root();
        let p = dir.path();
        std::fs::write(p.join("cover.png"), b"x").unwrap();
        std::fs::create_dir(p.join("sub")).unwrap();
        std::fs::write(p.join("sub").join("deep.png"), b"x").unwrap();
        std::fs::write(p.join("note.txt"), b"x").unwrap();

        assert!(validate_cover_name("cover.png", p).is_ok());
        // ① 路径分隔符 / 绝对路径 / 上跳一律拒绝。
        assert!(validate_cover_name("sub/deep.png", p).is_err());
        assert!(validate_cover_name("sub\\deep.png", p).is_err());
        assert!(validate_cover_name("../cover.png", p).is_err());
        assert!(validate_cover_name("C:/cover.png", p).is_err());
        // ② 子目录里的图不许当封面（即便名字本身合法）。
        assert!(validate_cover_name("deep.png", p).is_err());
        // ③ 非图片后缀拒绝。
        assert!(validate_cover_name("note.txt", p).is_err());
    }

    #[test]
    fn exe_candidates_put_the_current_exe_first_even_if_it_looks_unlikely() {
        let dir = temp_root();
        let p = dir.path();
        std::fs::write(p.join("Game.exe"), vec![0u8; 100]).unwrap();
        std::fs::write(p.join("Launcher.exe"), vec![0u8; 10]).unwrap();
        let items = exe_candidates(p, Some("Launcher.exe"));
        assert_eq!(items[0].path, "Launcher.exe", "当前主 exe 恒排第一");
        assert!(items.iter().any(|it| it.path == "Game.exe"));
    }

    #[test]
    fn exe_candidates_keep_a_missing_current_exe_visible() {
        let dir = temp_root();
        let p = dir.path();
        std::fs::write(p.join("Game.exe"), b"x").unwrap();
        // 库里记着 `Gone.exe`、磁盘上已没有——仍要显示（用户才知道"设过但没了"）。
        let items = exe_candidates(p, Some("Gone.exe"));
        assert_eq!(items[0].path, "Gone.exe");
        assert!(items.iter().any(|it| it.path == "Game.exe"));
    }

    #[test]
    fn exe_candidates_skip_blacklisted_helpers() {
        let dir = temp_root();
        let p = dir.path();
        std::fs::write(p.join("Game.exe"), b"x").unwrap();
        // 黑名单里的干扰 exe 不得出现在下拉里（规划 §3.2 ②）。
        std::fs::write(p.join("UnityCrashHandler64.exe"), b"x").unwrap();
        let items = exe_candidates(p, None);
        assert!(!items.iter().any(|it| it.path == "UnityCrashHandler64.exe"));
    }

    #[test]
    fn exe_label_strips_the_extension_only() {
        assert_eq!(exe_label("Game.exe"), "Game");
        assert_eq!(exe_label("Game_CN.exe"), "Game_CN");
        assert_eq!(exe_label("开始游戏.EXE"), "开始游戏");
        // 不是 exe 的名字原样返回（不硬抠点号）。
        assert_eq!(exe_label("weird"), "weird");
    }

    #[test]
    fn detect_cover_image_ext_handles_images_and_ico() {
        assert_eq!(
            detect_cover_image_ext(&[0x89, 0x50, 0x4E, 0x47, 0x0D]),
            Some("png")
        );
        assert_eq!(
            detect_cover_image_ext(&[0xFF, 0xD8, 0xFF, 0xE0]),
            Some("jpg")
        );
        assert_eq!(detect_cover_image_ext(b"RIFF\0\0\0\0WEBP"), Some("webp"));
        assert_eq!(
            detect_cover_image_ext(&[0x00, 0x00, 0x01, 0x00, 0x01, 0x00]),
            Some("ico")
        );
        assert_eq!(detect_cover_image_ext(b"not an image"), None);
    }

    #[test]
    fn custom_cover_replacement_marks_old_cover_as_cleanable_cache() {
        let tmp = temp_root();
        let covers_dir = tmp.path().join("user_covers");
        let cache = hp_media::ThumbnailCache::new(tmp.path().join("thumbs"));
        let src1 = tmp.path().join("cover1.png");
        let src2 = tmp.path().join("cover2.png");
        std::fs::write(&src1, [0x89, 0x50, 0x4E, 0x47, 1, 2, 3, 4]).unwrap();
        std::fs::write(&src2, [0x89, 0x50, 0x4E, 0x47, 5, 6, 7, 8]).unwrap();

        let first = write_custom_cover_to_dir(&covers_dir, "p1", &src1).unwrap();
        let second = write_custom_cover_to_dir(&covers_dir, "p1", &src2).unwrap();
        assert_ne!(first, second);

        cache
            .mark_cleanable_program_cover(&covers_dir.join(&first), "p1", &first)
            .unwrap();
        assert!(
            !covers_dir.join(&first).exists(),
            "旧封面应移出 user_covers"
        );
        assert!(covers_dir.join(&second).is_file(), "新封面应保留");

        let cleanable = cache.list_cleanable_program_covers();
        assert_eq!(cleanable.len(), 1);
        assert_eq!(cleanable[0].file_name, first);
        assert_eq!(cleanable[0].program_id, "p1");
    }

    #[test]
    fn exe_candidates_fallback_to_one_level_subdir_and_skip_engine_internals() {
        let dir = temp_root();
        let p = dir.path();
        std::fs::create_dir_all(p.join("win64")).unwrap();
        std::fs::write(p.join("win64").join("MyGame.exe"), vec![0u8; 64]).unwrap();
        std::fs::create_dir_all(p.join("lib")).unwrap();
        std::fs::write(p.join("lib").join("helper.exe"), vec![0u8; 64]).unwrap();
        std::fs::create_dir_all(p.join("renpy")).unwrap();
        std::fs::write(p.join("renpy").join("inner.exe"), vec![0u8; 64]).unwrap();

        let items = exe_candidates(p, None);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].path, "win64/MyGame.exe");
        assert_eq!(items[0].label, "MyGame");
    }
}
