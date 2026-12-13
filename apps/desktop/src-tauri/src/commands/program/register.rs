//! `program.*` 的**索引侧**命令：候选探测 / 登记 / 取消登记 / 列表 / 详情 / 更新 / 统计。
//!
//! 启动与图标各在 `launch.rs` / `icon.rs`。本文件**不碰**任何 `std::process`。
//!
//! ## 「程序是什么」是用户决定的，不是扫描器决定的
//!
//! 规划 §4.3 的裁决是**半自动**：扫描期只做**轻量探测**（只读目录项，**不读文件内容**），
//! 结果只作为 `program.candidates` 的原料；用户确认后才落库。
//! 理由：自动入库一旦判错，用户要逐个清理，成本比点几下确认高得多。
//!
//! 因此本文件里没有任何"自动登记"路径——`program.candidates` 的返回值**不落库**。

use std::collections::BTreeSet;
use std::path::Path;

use crate::commands::shared::{
    ApiAsync, HpResult, api_async, api_from_hp, with_repo, with_repo_mut,
};
use hp_core::MediaType;
use hp_dto::{
    ProgramDetail, ProgramIgnoreItem, ProgramIgnoreResult, ProgramIgnoredListResult, ProgramItem,
    ProgramLaunchItem, ProgramListResult, ProgramRegisterResult, ProgramRunItem, ProgramRunStats,
    ProgramUnregisterResult,
};
use hp_repo::{FileQueryCursor, FileQueryFilter, NewProgram, ProgramPatch, ProgramRow};
use serde::Deserialize;
use tauri::State;

use super::super::shared::ApiResponse;
use crate::AppState;

// ============================== 候选探测（只读目录项）==============================
//
// **候选探测命令已经搬到 `scan.rs`**（D262 阶段 3）：它是**一条异步长任务**
// （后台线程走查 + 进度事件 + 可取消），不再是同步命令。
//
// 判据在 `hp-core::program_probe`（纯函数，逐条用例钉死）；**取材**（`read_dir`
// 一次枚举）在 `commands/program/candidates.rs`；命令与任务外壳在 `scan.rs`。
//
// ## 为什么发现侧是 exe 优先（而不是"每个目录都探测一遍"）
//
// 旧实现对每个目录跑 10 次 `exists()` + 一次 `read_dir` + 每个条目一次 `metadata()`，
// 外加 `nested_program_hint` 对每个子目录**再来一遍**——大游戏库上是 10^5 量级的
// 系统调用，而且**同步跑在 UI 线程**，界面直接冻住。
//
// 新口径：每个目录**只枚举一次**，采到的名字同时用于判指纹、判 exe、判程序性；
// 既没有 exe 也没有指纹的目录**直接出局**。详见 `candidates.rs` 的模块文档。
//
// ## 程序根在哪一层（规划 §4.3）
//
// **含 exe 的目录 ≠ 程序根**（实测：`SLG\多娜多娜\多娜多娜ver1.1\` 才有 exe，
// 用户心里的程序是 `多娜多娜`）。因此发现分两段：先找 exe，再判定程序根
// （指纹自带边界 / 父目录是程序集合 / 否则上移一层并给提示）。
//
// **这里绝不自动登记**：候选只是建议，落库由用户点确认（规划 §4.3 的半自动裁决）。

// ============================== 登记 / 取消登记 ==============================

/// `program.register` 的请求里"要不要一起设主 exe"。
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProgramRegisterArgs {
    pub(crate) source_id: String,
    pub(crate) dir_relative_path: String,
    pub(crate) exe_relative_path: Option<String>,
    pub(crate) name: Option<String>,
}

/// `program.register`：把某目录登记为程序（建 `files` 代表行 + `programs` 行，**幂等**）。
///
/// 幂等口径：同一 `(source_id, dir_relative_path)` 重复登记不报错、不重建行，
/// 返回原来的 `fileId`（`created = false`）；用户已填的版本 / 简介 / 显示名**不覆盖**
/// （`register_program` 的"只补空缺"口径）。
#[tauri::command]
pub(crate) fn program_register(
    repo_id: String,
    args: ProgramRegisterArgs,
    state: State<AppState>,
) -> ApiResponse<ProgramRegisterResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let rel = normalize_rel(&args.dir_relative_path)?;
        let source = db.get_source(&args.source_id)?.ok_or_else(|| {
            hp_core::HpError::NotFound(format!("媒体源不存在: {}", args.source_id))
        })?;
        // **登记前必须校验目录真的存在且是个目录**：允许登记任意目录（规划 §13.2），
        // 但登记一个**根本不存在**的路径没有意义，而且会让程序预览里出现点不开的空条目。
        let abs = PathBuf::from(&source.local_path).join(&rel);
        if !abs.is_dir() {
            return Err(hp_core::HpError::InvalidArgument(format!(
                "目录不存在或不是目录: {rel}"
            )));
        }
        // 主 exe 若给了，必须是**相对程序根**的路径且文件真的在（不猜、不纠正）。
        if let Some(exe) = args.exe_relative_path.as_deref() {
            let exe = exe.trim();
            if !exe.is_empty() {
                validate_exe_relative(&abs, exe)?;
            }
        }
        // 已有代表行 → 幂等命中。
        let existing = db.get_file_by_path(&args.source_id, &rel)?;
        let (file_id, created) = match existing {
            Some(row) => {
                // 同一路径**原来是别的媒体类型**（用户把一个含图的目录登记成程序）：
                // 直接改行会把它从媒体预览里"偷走"。这里明确拒绝，让用户自己决定
                // （改类型是 `program.register` 的越权行为，不是它该做的事）。
                if row.media_type != MediaType::Program {
                    return Err(hp_core::HpError::AlreadyExists(format!(
                        "该路径已被索引为 {}，不能直接登记为程序: {rel}",
                        row.media_type.as_str()
                    )));
                }
                (row.id.as_str().to_string(), false)
            }
            None => {
                let id = write_program_file_row(db, &args.source_id, &rel, &abs)?;
                (id, true)
            }
        };
        db.register_program(&NewProgram {
            file_id: file_id.clone(),
            display_name: args
                .name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            exe_relative_path: args
                .exe_relative_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            alt_launches_json: None,
            version: None,
            version_source: None,
        })?;
        // 程序默认带 `program` 标记（与扫描器 `default_file_marks` 同口径，
        // 但程序行不走扫描，因此这一条必须在这里补）。
        db.add_file_mark(&file_id, hp_core::PROGRAM_MARK)?;
        // 手动登记会解除该目录之前的忽略记录。
        db.unignore_program_dir(&args.source_id, &rel)?;
        Ok(ProgramRegisterResult { file_id, created })
    });
    api_from_hp(outcome)
}

/// 写程序行的 `files` 代表行（`media_type = 'program'`、**无内容哈希**）。
///
/// 口径见 `docs/spec/database-schema.md` §4.2.4 与迁移 0017 的头注释：
/// `content_hash` 恒 `NULL`（目录哈希要把 GB 级读一遍）、`thumb_status` 恒 `0`
/// （图标走 `program.icon`）、`size` / `mtime` 是**目录自身**的（非递归）。
pub(super) fn write_program_file_row(
    db: &mut hp_repo::RepoDb,
    source_id: &str,
    rel: &str,
    abs: &Path,
) -> HpResult<String> {
    let meta = std::fs::metadata(abs)
        .map_err(|e| hp_core::HpError::Io(format!("读取目录信息失败: {e}")))?;
    let now = hp_core::time::now_iso();
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos().to_string())
        .unwrap_or_else(|| "0".to_string());
    let id = hp_core::FileId::generate();
    db.upsert_file(&hp_core::FileIndexRow {
        id: id.clone(),
        source_id: hp_core::SourceId::from_raw(source_id.to_string()),
        relative_path: rel.to_string(),
        media_type: MediaType::Program,
        marks: Vec::new(),
        // 目录没有可接受的内容哈希（规划 §3.2 ⑦）。
        content_hash: None,
        content_hash_algo: None,
        content_hash_algo_version: None,
        perceptual_hash: None,
        perceptual_hash_algo: None,
        perceptual_hash_algo_version: None,
        // 目录自身的字节数不用递归求和（同一条性能理由）。
        size: meta.len() as i64,
        mtime,
        width: None,
        height: None,
        scan_time: now,
        verify_status: hp_core::VerifyStatus::Ok,
        thumb_status: hp_core::ThumbStatus::NotGenerated,
        missing_status: 0,
        media_info_json: None,
    })?;
    Ok(id.as_str().to_string())
}

/// 主 exe 的路径校验：**相对**程序根、不逃逸、且确实是文件。
///
/// 这是 `program.launch` 三道边界里第 2 道的**登记期版本**：登记时就挡住 `..` 逃逸与
/// 绝对路径，启动时再按 `canonicalize` 复核一次（两边都要有——登记之后目录结构会变）。
fn validate_exe_relative(program_root: &Path, exe: &str) -> HpResult<()> {
    let exe_path = Path::new(exe);
    if exe_path.is_absolute() {
        return Err(hp_core::HpError::InvalidArgument(format!(
            "主 exe 必须是相对程序根的路径: {exe}"
        )));
    }
    // `..` 一律拒绝：相对路径里出现它就说明"想跑出程序根"，没有正当用例。
    if exe_path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(hp_core::HpError::InvalidArgument(format!(
            "主 exe 路径不得包含 `..`: {exe}"
        )));
    }
    let target = program_root.join(exe_path);
    if !target.is_file() {
        return Err(hp_core::HpError::InvalidArgument(format!(
            "主 exe 不存在或不是文件: {exe}"
        )));
    }
    Ok(())
}

/// 相对路径归一：去首尾 `/`、反斜杠转 `/`、拒绝绝对路径与 `..`。
fn normalize_rel(raw: &str) -> HpResult<String> {
    let rel = raw.trim().replace('\\', "/");
    let rel = rel.trim_matches('/');
    if rel.is_empty() {
        return Err(hp_core::HpError::InvalidArgument(
            "目录相对路径不能为空".into(),
        ));
    }
    if Path::new(rel).is_absolute() || rel.contains(':') {
        return Err(hp_core::HpError::InvalidArgument(format!(
            "目录相对路径必须是相对源根的路径: {raw}"
        )));
    }
    if rel.split('/').any(|seg| seg == "..") {
        return Err(hp_core::HpError::InvalidArgument(format!(
            "目录相对路径不得包含 `..`: {raw}"
        )));
    }
    Ok(rel.to_string())
}

use std::path::PathBuf;

/// `program.unregister`：取消登记（**只删索引，不碰磁盘**）。
///
/// 删的是 `files` 代表行（`delete_files` 会沿 `purge_repo::DERIVED_TABLES` 把
/// `programs` / `program_runs` 一起带走），因此下一次扫描会恢复对该目录的递归索引——
/// 这与"这个目录又变回普通目录"是同一件事。
#[tauri::command]
pub(crate) fn program_unregister(
    repo_id: String,
    file_id: String,
    ignore: Option<bool>,
    state: State<AppState>,
) -> ApiResponse<ProgramUnregisterResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let file = db
            .get_file(&file_id)?
            .ok_or_else(|| hp_core::HpError::NotFound(format!("文件不存在: {file_id}")))?;
        // 只允许对程序行取消登记（拿一个图片 id 进来是调用方给错了）。
        if !file.media_type.is_program() {
            return Err(hp_core::HpError::InvalidArgument(format!(
                "该条目不是程序: {file_id}"
            )));
        }
        let source_id = file.source_id.as_str().to_string();
        let rel = file.relative_path.clone();
        let prev_cover = db.get_program(&file_id)?.and_then(|p| p.cover_file_name);
        let removed = db.delete_files(std::slice::from_ref(&file_id))? > 0;
        if removed {
            super::cover::mark_replaced_custom_cover(
                &state.thumb_cache,
                &file_id,
                prev_cover.as_deref(),
            );
            if ignore == Some(true) {
                db.ignore_program_dir(&source_id, &rel)?;
            }
        }
        Ok(ProgramUnregisterResult { removed })
    });
    api_from_hp(outcome)
}

/// `program.ignore`：将某目录加入忽略清单（同时若已登记为程序则取消登记）。
#[tauri::command]
pub(crate) fn program_ignore(
    repo_id: String,
    source_id: String,
    dir_relative_path: String,
    state: State<AppState>,
) -> ApiResponse<ProgramIgnoreResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let rel = normalize_rel(&dir_relative_path)?;
        if let Some(existing) = db.get_file_by_path(&source_id, &rel)?
            && existing.media_type.is_program()
        {
            let eid = existing.id.as_str().to_string();
            let prev_cover = db.get_program(&eid)?.and_then(|p| p.cover_file_name);
            db.delete_files(std::slice::from_ref(&eid))?;
            super::cover::mark_replaced_custom_cover(
                &state.thumb_cache,
                &eid,
                prev_cover.as_deref(),
            );
        }
        db.ignore_program_dir(&source_id, &rel)?;
        Ok(ProgramIgnoreResult { ignored: true })
    });
    api_from_hp(outcome)
}

/// `program.unignore`：将某目录从程序忽略清单移除（下次扫描可重新识别）。
#[tauri::command]
pub(crate) fn program_unignore(
    repo_id: String,
    source_id: String,
    dir_relative_path: String,
    state: State<AppState>,
) -> ApiResponse<ProgramIgnoreResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let rel = normalize_rel(&dir_relative_path)?;
        db.unignore_program_dir(&source_id, &rel)?;
        Ok(ProgramIgnoreResult { ignored: false })
    });
    api_from_hp(outcome)
}

/// `program.ignoredList`：列出已忽略的程序目录清单。
#[tauri::command]
pub(crate) fn program_ignored_list(
    repo_id: String,
    source_id: Option<String>,
    state: State<AppState>,
) -> ApiResponse<ProgramIgnoredListResult> {
    let outcome = with_repo(&state, &repo_id, |db| {
        let rows = db.list_ignored_program_dirs(source_id.as_deref())?;
        Ok(ProgramIgnoredListResult {
            items: rows
                .into_iter()
                .map(|r| ProgramIgnoreItem {
                    source_id: r.source_id,
                    dir_relative_path: r.dir_relative_path,
                    created_at: r.created_at,
                })
                .collect(),
        })
    });
    api_from_hp(outcome)
}

/// `program.promoteParent`：把嵌套程序根上移一层（如 `多娜多娜/多娜多娜ver1.1` → `多娜多娜`）。
#[tauri::command]
pub(crate) fn program_promote_parent(
    repo_id: String,
    file_id: String,
    state: State<AppState>,
) -> ApiResponse<ProgramRegisterResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let file = db
            .get_file(&file_id)?
            .ok_or_else(|| hp_core::HpError::NotFound(format!("文件不存在: {file_id}")))?;
        if !file.media_type.is_program() {
            return Err(hp_core::HpError::InvalidArgument(format!(
                "该条目不是程序: {file_id}"
            )));
        }
        let rel = file.relative_path.clone();
        let (parent_rel, child_name) = match rel.rsplit_once('/') {
            Some((p, c)) if !p.is_empty() => (p.to_string(), c.to_string()),
            _ => {
                return Err(hp_core::HpError::InvalidArgument(
                    "已在源根目录第一层，无法继续上移".to_string(),
                ));
            }
        };
        let source_id = file.source_id.as_str().to_string();
        let source = db
            .get_source(&source_id)?
            .ok_or_else(|| hp_core::HpError::NotFound(format!("媒体源不存在: {source_id}")))?;
        let parent_abs = PathBuf::from(&source.local_path).join(&parent_rel);
        if !parent_abs.is_dir() {
            return Err(hp_core::HpError::InvalidArgument(format!(
                "上级目录不存在: {parent_rel}"
            )));
        }
        if let Some(existing_parent) = db.get_file_by_path(&source_id, &parent_rel)? {
            if !existing_parent.media_type.is_program() {
                return Err(hp_core::HpError::AlreadyExists(format!(
                    "上级目录已被索引为 {}，无法提升为程序: {parent_rel}",
                    existing_parent.media_type.as_str()
                )));
            }
            return Ok(ProgramRegisterResult {
                file_id: existing_parent.id.as_str().to_string(),
                created: false,
            });
        }
        let old_ext = db.get_program(&file_id)?;
        let new_exe = old_ext
            .as_ref()
            .and_then(|e| e.exe_relative_path.as_deref())
            .map(|p| format!("{child_name}/{p}"));
        let new_file_id = write_program_file_row(db, &source_id, &parent_rel, &parent_abs)?;
        db.register_program(&NewProgram {
            file_id: new_file_id.clone(),
            display_name: old_ext.as_ref().and_then(|e| e.display_name.clone()),
            exe_relative_path: new_exe,
            alt_launches_json: None,
            version: old_ext.as_ref().and_then(|e| e.version.clone()),
            version_source: old_ext.as_ref().and_then(|e| e.version_source.clone()),
        })?;
        if let Some(cover) = old_ext
            .as_ref()
            .and_then(|e| e.cover_file_name.clone())
            .filter(|c| super::cover::parse_user_cover_name(c).is_some())
        {
            db.update_program(
                &new_file_id,
                &ProgramPatch {
                    cover_file_name: Some(Some(cover)),
                    ..Default::default()
                },
            )?;
        }
        db.add_file_mark(&new_file_id, hp_core::PROGRAM_MARK)?;
        db.unignore_program_dir(&source_id, &parent_rel)?;
        db.delete_files(&[file_id])?;
        Ok(ProgramRegisterResult {
            file_id: new_file_id,
            created: true,
        })
    });
    api_from_hp(outcome)
}

// ============================== 列表 / 详情 ==============================

/// `program.list`：程序预览的取数口（分页，键集游标与 `file.query` 同一套）。
///
/// **不复用 `file.query`**（规划 §7.2）：那个入口的语义是"按媒体类型筛文件"，
/// 而"只查程序"还要额外的"排除程序目录内部行"语义（虽然剪枝已经保证了这一点，
/// 但两条口径混在一处时，后来的改动很容易把其中之一带偏）。
#[tauri::command]
pub(crate) fn program_list(
    repo_id: String,
    cursor: Option<String>,
    limit: Option<i64>,
    state: State<AppState>,
) -> ApiResponse<ProgramListResult> {
    let outcome = with_repo(&state, &repo_id, |db| {
        let parsed_cursor = match cursor.as_deref().map(str::trim) {
            None | Some("") => None,
            Some(raw) => Some(FileQueryCursor::decode(raw)?),
        };
        let (rows, next) = db.query_files(
            &repo_id,
            &FileQueryFilter {
                media_types: &[MediaType::Program],
                source_id: None,
                dir_prefix: None,
            },
            parsed_cursor.as_ref(),
            limit.unwrap_or(500),
        )?;
        let file_ids: Vec<String> = rows.iter().map(|r| r.id.as_str().to_string()).collect();
        // 扩展行**批量**取（一页一次，不是每行一次）；缺扩展行的按"未配置"降级。
        let programs = db.list_programs_for(&file_ids)?;
        let items = rows
            .into_iter()
            .map(|row| {
                let ext = programs.get(row.id.as_str());
                program_item_of(&row, ext)
            })
            .collect();
        Ok(ProgramListResult {
            items,
            next_cursor: next.map(|c| c.encode()),
        })
    });
    api_from_hp(outcome)
}

/// 文件行 + 可选扩展行 → 列表项。**纯函数**（便于单测与"缺扩展行"的降级断言）。
fn program_item_of(row: &hp_core::FileIndexRow, ext: Option<&ProgramRow>) -> ProgramItem {
    ProgramItem {
        file_id: row.id.as_str().to_string(),
        source_id: row.source_id.as_str().to_string(),
        dir_relative_path: row.relative_path.clone(),
        name: program_display_name(row, ext),
        exe_relative_path: ext.and_then(|e| e.exe_relative_path.clone()),
        // 版本：`programs.version` 优先；为空时**按需**从目录名抽（口径见 `derive_version_from_name`）。
        version: ext
            .and_then(|e| e.version.clone())
            .or_else(|| derive_version_from_name(&row.relative_path)),
        icon_status: ext.map(|e| e.icon_status).unwrap_or(0),
        marks: row.marks.iter().map(|m| m.as_str().to_string()).collect(),
        // 目录项自身的字节数（非递归；见 DTO 上那条注释与规划 §5.1）。
        size: row.size,
        launch_count: ext.map(|e| e.launch_count).unwrap_or(0),
        total_run_seconds: ext.map(|e| e.total_run_seconds).unwrap_or(0),
        last_launched_at: ext.and_then(|e| e.last_launched_at.clone()),
    }
}

/// 程序显示名：`programs.display_name` 优先，否则**目录名**（路径末段）——
/// **永不返回空串**（空串会让"没有名字"与"面板坏了"外观一致）。
///
/// 纯空白也在过滤之列：库里可能有历史行写着几个空格。
fn program_display_name(row: &hp_core::FileIndexRow, ext: Option<&ProgramRow>) -> String {
    if let Some(name) = ext
        .and_then(|e| e.display_name.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return name.to_string();
    }
    let tail = row
        .relative_path
        .rsplit('/')
        .next()
        .unwrap_or(&row.relative_path)
        .trim();
    if tail.is_empty() {
        // 缺值占位符与全应用其它缺值处同款（`—`）：空串会让"没有名字"与"面板坏了"
        // 外观一致。这个字面量在前端也有一份（`repoDisplay.ts` 的
        // `REPO_NAME_PLACEHOLDER`），两处是**同一个约定**、不是同一个变量。
        "—".to_string()
    } else {
        tail.to_string()
    }
}

/// 从目录名抽版本（R7 的第 3 块内容，规划 §3.2 ④ 的语料）。
///
/// 口径：匹配 `v?<数字>(.<数字>)+` 或 `v<数字>`（`异星冒险v1.03` / `LostLife_1.52`）；
/// 抽不出来返回 `None`（面板渲染 `—`，**不是空串**）。
///
/// **只在库里没有 `version` 时才算**，且**不写回**——写回会让"目录名改了版本却不跟着变"
/// （`version_source` 的用途正是让用户手填之后钉住，见规划 §8.3）。
fn derive_version_from_name(relative_path: &str) -> Option<String> {
    let tail = relative_path.rsplit('/').next().unwrap_or(relative_path);
    let bytes: Vec<char> = tail.chars().collect();
    let mut best: Option<String> = None;
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i];
        let lower_c = c.to_ascii_lowercase();
        let is_ver_word = lower_c == 'v'
            && bytes
                .get(i + 1)
                .is_some_and(|n| n.eq_ignore_ascii_case(&'e'))
            && bytes
                .get(i + 2)
                .is_some_and(|n| n.eq_ignore_ascii_case(&'r'));
        let is_v_prefix = lower_c == 'v' && bytes.get(i + 1).is_some_and(|n| n.is_ascii_digit());
        let starts = c.is_ascii_digit() || is_ver_word || is_v_prefix;
        if starts && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric()) {
            let mut j = i;
            let has_v_prefix = if is_ver_word {
                j += 3;
                if bytes.get(j) == Some(&'.') {
                    j += 1;
                }
                true
            } else if is_v_prefix {
                j += 1;
                true
            } else {
                false
            };
            let digit_start = j;
            while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == '.') {
                j += 1;
            }
            let body: String = bytes[digit_start..j].iter().collect();
            let body = body.trim_end_matches('.');
            let dotted = body.contains('.');
            // 至少要"1.0"这种带点的，或者带 `v`/`ver` 前缀（`v2` / `ver1.1`），避免把 `Train45` 当版本。
            let accept = (dotted && !body.is_empty()) || (has_v_prefix && !body.is_empty());
            if accept
                && (j >= bytes.len()
                    || !bytes[j].is_ascii_alphanumeric()
                    || bytes[j..]
                        .iter()
                        .take(3)
                        .collect::<String>()
                        .eq_ignore_ascii_case("-pc"))
            {
                best = Some(body.to_string());
                i = j;
                continue;
            }
        }
        i += 1;
    }
    best
}

fn detect_program_engine(program_root: &Path) -> Option<String> {
    let entries = std::fs::read_dir(program_root).ok()?;
    let listing = hp_core::DirListing::from_entries(entries.flatten().map(|e| {
        let name = e.file_name().to_string_lossy().to_string();
        let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let size = if is_dir {
            0
        } else {
            e.metadata().map(|m| m.len()).unwrap_or(0)
        };
        Ok((name, is_dir, size))
    }));
    hp_core::detect_engine(&listing).map(|e| e.as_str().to_string())
}

/// `program.get`：程序档案（样式 1 的七块内容全在这里）。
#[tauri::command]
pub(crate) async fn program_get(
    repo_id: String,
    file_id: String,
    state: State<'_, AppState>,
) -> ApiAsync<ProgramDetail> {
    let st = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        with_repo(&st, &repo_id, |db| build_program_detail(db, &file_id))
    })
    .await
    .map_err(|e| hp_core::HpError::Io(format!("读取档案线程异常: {e}")))
    .and_then(|res| res);
    api_async(api_from_hp(outcome))
}

/// 组装 [`ProgramDetail`]（`program.get` / `program.update` / `program.setCover` 共用同一份形状）。
///
/// `pub(crate)`：`cover.rs` 的 `program.setCover` 也要返回同一个形状（前端直接替换状态），
/// 因此共用这一份而不是再拼一遍——两份拼法迟早漂移（"设封面之后统计没了"这类症状）。
pub(crate) fn build_program_detail(db: &hp_repo::RepoDb, file_id: &str) -> HpResult<ProgramDetail> {
    let row = db
        .get_file(file_id)?
        .ok_or_else(|| hp_core::HpError::NotFound(format!("文件不存在: {file_id}")))?;
    if !row.media_type.is_program() {
        return Err(hp_core::HpError::InvalidArgument(format!(
            "该条目不是程序: {file_id}"
        )));
    }
    let ext = db.get_program(file_id)?;
    let item = program_item_of(&row, ext.as_ref());
    let source = db
        .get_source(row.source_id.as_str())?
        .ok_or_else(|| hp_core::HpError::NotFound("媒体源不存在".into()))?;
    let abs_path_buf = PathBuf::from(&source.local_path).join(&row.relative_path);
    let engine = detect_program_engine(&abs_path_buf);
    let abs_path = abs_path_buf.to_string_lossy().to_string();
    let stats = program_stats(db, file_id)?;
    // **tag 与标记分两个字段**（裁决 2）：两套独立的读，互不替代。
    let tags = program_tag_names(db, file_id)?;
    let launches = program_launch_items(ext.as_ref());
    Ok(ProgramDetail {
        item,
        description: ext.as_ref().and_then(|e| e.description.clone()),
        cover_file_name: ext.as_ref().and_then(|e| e.cover_file_name.clone()),
        launches,
        stats,
        marks: row.marks.iter().map(|m| m.as_str().to_string()).collect(),
        tags,
        abs_path,
        engine,
    })
}

/// 该程序的 tag **名称**列表（人工 tag；按名称排序，便于界面稳定渲染）。
fn program_tag_names(db: &hp_repo::RepoDb, file_id: &str) -> HpResult<Vec<String>> {
    let links = db.list_file_tags(file_id)?;
    let mut names = Vec::with_capacity(links.len());
    for link in links {
        if let Some(tag) = db.get_tag(link.tag_id.as_str())? {
            names.push(tag.name);
        }
    }
    names.sort();
    names.dedup();
    Ok(names)
}

/// 启动项的**缺省显示标签**：取路径末段的文件名、去扩展名。
///
/// 抽成函数而不是内联两份（D268）：主 exe 与备用启动项各拼一次的话，
/// 迟早会出现"主 exe 显示 `Game`、备用项显示 `Game.exe`"这种不对称。
fn default_launch_label(path: &str) -> String {
    path.rsplit(['/', '\\'])
        .next()
        .unwrap_or(path)
        .rsplit_once('.')
        .map(|(stem, _)| stem.to_string())
        .unwrap_or_else(|| path.to_string())
}

/// 主 exe 与备用启动项 → 统一列表（主 exe 恒为第一项）。
/// 主 exe 与备用启动项 → 统一列表（主 exe 恒为第一项）。
fn program_launch_items(ext: Option<&ProgramRow>) -> Vec<ProgramLaunchItem> {
    let Some(ext) = ext else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(main) = ext
        .exe_relative_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        out.push(ProgramLaunchItem {
            label: default_launch_label(main),
            path: main.to_string(),
        });
    }
    // 备用项是 JSON 数组（`[{"path": "…", "label": "…"}]`）；解析失败时**静默跳过**
    // （一条脏 JSON 不该让整个档案打不开——那正是"点一下就报错"的形态）。
    if let Some(raw) = ext.alt_launches_json.as_deref() {
        #[derive(Deserialize)]
        struct Alt {
            path: String,
            label: Option<String>,
        }
        if let Ok(list) = serde_json::from_str::<Vec<Alt>>(raw) {
            for alt in list {
                let path = alt.path.trim();
                if path.is_empty() {
                    continue;
                }
                // 主 exe 已在第一项，备用项里重复它没有意义。
                if out.iter().any(|o| o.path == path) {
                    continue;
                }
                out.push(ProgramLaunchItem {
                    label: alt.label.unwrap_or_else(|| {
                        path.rsplit(['/', '\\'])
                            .next()
                            .unwrap_or(path)
                            .rsplit_once('.')
                            .map(|(stem, _)| stem.to_string())
                            .unwrap_or_else(|| path.to_string())
                    }),
                    path: path.to_string(),
                });
            }
        }
    }
    out
}

/// 运行统计（含**估算秒数**单列，裁决 6 的附带要求）。
fn program_stats(db: &hp_repo::RepoDb, file_id: &str) -> HpResult<ProgramRunStats> {
    let summary = db.program_run_summary(file_id)?;
    let runs = db.list_program_runs(file_id, 20)?;
    let estimated_run_seconds = runs
        .iter()
        .filter(|r| r.estimated != 0)
        .filter_map(|r| r.seconds)
        .sum::<i64>();
    Ok(ProgramRunStats {
        launch_count: summary.launch_count,
        total_run_seconds: summary.total_run_seconds,
        last_launched_at: summary.last_launched_at,
        estimated_run_seconds,
        recent_runs: runs
            .into_iter()
            .map(|r| ProgramRunItem {
                id: r.id,
                started_at: r.started_at,
                ended_at: r.ended_at,
                seconds: r.seconds,
                estimated: r.estimated != 0,
            })
            .collect(),
    })
}

// ============================== 更新 ==============================

/// `program.update` 的 patch（缺省 = 不动；显式 `null` = 清空）。
///
/// **双重 Option 在 JSON 上表达不了**（`serde` 的 `Option<Option<T>>` 默认会把
/// `null` 与缺省都变成 `None`），因此这里用一个**扁平结构体 + 两个显式清单**：
/// `clear` 列出要清空的字段名，其余出现的字段就是要写入的值。这样
/// "不动 / 改 / 清空" 三态在线上契约里都写得出来，且不会因为 serde 的默认折叠而丢失语义。
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProgramUpdateArgs {
    pub(crate) exe_relative_path: Option<String>,
    pub(crate) version: Option<String>,
    pub(crate) description: Option<String>,
    pub(crate) display_name: Option<String>,
    pub(crate) cover_file_name: Option<String>,
    /// **备用启动项**（D268 修 D-2）。
    ///
    /// `alt_launches_json` 这一列从迁移 `0017` 就建好了、`ProgramPatch` 也有字段，
    /// 但 `ProgramUpdateArgs` **从没暴露过它**——于是 `Game_CN.exe` / `Game_JP.exe`
    /// 这类"同名不同用途"的启动项永远只能靠 `register` 时的建议值，用户改不了。
    ///
    /// 口径：传数组即**整体替换**（不是增量）——备用项是"这一组"而不是"一条"，
    /// 增量语义会让"删掉中间一条"变成两条命令。
    pub(crate) alt_launches: Option<Vec<AltLaunchArg>>,
    /// 要**清空**的字段名，取值域：
    /// `exeRelativePath` / `version` / `description` / `displayName` / `coverFileName`
    /// / `altLaunches`。
    pub(crate) clear: Option<Vec<String>>,
}

/// 一个备用启动项（`program.update` 的入参）。
#[derive(serde::Deserialize)]
pub(crate) struct AltLaunchArg {
    pub(crate) path: String,
    pub(crate) label: Option<String>,
}

/// `program.update`：改版本 / 简介 / 主 exe / 封面 / 显示名（**索引侧**，不碰磁盘）。
#[tauri::command]
pub(crate) fn program_update(
    repo_id: String,
    file_id: String,
    patch: ProgramUpdateArgs,
    state: State<AppState>,
) -> ApiResponse<ProgramDetail> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let row = db
            .get_file(&file_id)?
            .ok_or_else(|| hp_core::HpError::NotFound(format!("文件不存在: {file_id}")))?;
        if !row.media_type.is_program() {
            return Err(hp_core::HpError::InvalidArgument(format!(
                "该条目不是程序: {file_id}",
            )));
        }
        let clear: BTreeSet<&str> = patch
            .clear
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .map(String::as_str)
            .collect();
        // 主 exe 改动要**当场校验**（相对路径、不逃逸、是文件）——与登记期同一道判。
        let exe = match (
            patch.exe_relative_path.as_deref(),
            clear.contains("exeRelativePath"),
        ) {
            (_, true) => Some(None),
            (Some(v), false) if v.trim().is_empty() => Some(None),
            (Some(v), false) => {
                let source = db
                    .get_source(row.source_id.as_str())?
                    .ok_or_else(|| hp_core::HpError::NotFound("媒体源不存在".into()))?;
                let program_root = PathBuf::from(&source.local_path).join(&row.relative_path);
                validate_exe_relative(&program_root, v.trim())?;
                Some(Some(v.trim().to_string()))
            }
            (None, false) => None,
        };
        let text = |value: Option<&str>, key: &str| -> Option<Option<String>> {
            match (value, clear.contains(key)) {
                (_, true) => Some(None),
                (Some(v), false) => {
                    let v = v.trim();
                    Some((!v.is_empty()).then(|| v.to_string()))
                }
                (None, false) => None,
            }
        };
        // 手填版本时把 `version_source` 钉成 `manual`（用户的判定权不被目录名打回）。
        let version = text(patch.version.as_deref(), "version");
        let version_source = match &version {
            Some(Some(_)) => Some(Some("manual".to_string())),
            Some(None) => Some(None),
            None => None,
        };
        // 备用启动项（D268 修 D-2）：**整体替换**；每一项都要过与主 exe 同一道校验。
        // 主 exe 由 `exe_relative_path` 单独管，这里只放"其他那几个"。
        let alt_launches_json = if clear.contains("altLaunches") {
            Some(None)
        } else if let Some(list) = patch.alt_launches.as_deref() {
            let source = db
                .get_source(row.source_id.as_str())?
                .ok_or_else(|| hp_core::HpError::NotFound("媒体源不存在".into()))?;
            let program_root = PathBuf::from(&source.local_path).join(&row.relative_path);
            let mut items: Vec<hp_dto::ProgramLaunchItem> = Vec::new();
            for item in list {
                let path = item.path.trim();
                if path.is_empty() {
                    continue;
                }
                // 与主 exe 同一道校验（相对路径、不逃逸、是文件）——备用项也是要被执行的东西，
                // 它不能成为绕过 `program.launch` 边界的那条缝。
                validate_exe_relative(&program_root, path)?;
                if items.iter().any(|it| it.path == path) {
                    continue;
                }
                let label = item
                    .label
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| default_launch_label(path));
                items.push(hp_dto::ProgramLaunchItem {
                    path: path.to_string(),
                    label,
                });
            }
            Some(Some(serde_json::to_string(&items).map_err(|e| {
                hp_core::HpError::InvalidArgument(format!("备用启动项序列化失败: {e}"))
            })?))
        } else {
            None
        };
        let exe_changed = exe.is_some();
        let cover_patch = text(patch.cover_file_name.as_deref(), "coverFileName");
        let prev_cover = if cover_patch.is_some() {
            db.get_program(&file_id)?.and_then(|p| p.cover_file_name)
        } else {
            None
        };
        let next_cover = cover_patch.as_ref().and_then(|v| v.clone());
        db.update_program(
            &file_id,
            &ProgramPatch {
                exe_relative_path: exe,
                alt_launches_json,
                version,
                version_source,
                display_name: text(patch.display_name.as_deref(), "displayName"),
                description: text(patch.description.as_deref(), "description"),
                cover_file_name: cover_patch,
            },
        )?;
        if prev_cover.is_some() && prev_cover.as_deref() != next_cover.as_deref() {
            super::cover::mark_replaced_custom_cover(
                &state.thumb_cache,
                &file_id,
                prev_cover.as_deref(),
            );
        }
        if exe_changed {
            state.thumb_cache.purge_program_icon(&file_id);
        }
        build_program_detail(db, &file_id)
    });
    api_from_hp(outcome)
}

// ============================== 统计 ==============================

/// `program.runStats`：运行统计明细（最近 N 次 + 聚合）。
#[tauri::command]
pub(crate) fn program_run_stats(
    repo_id: String,
    file_id: String,
    state: State<AppState>,
) -> ApiResponse<ProgramRunStats> {
    let outcome = with_repo(&state, &repo_id, |db| program_stats(db, &file_id));
    api_from_hp(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_name_falls_back_to_dir_tail_and_never_empty() {
        let row = sample_row("Games/Alice");
        assert_eq!(program_display_name(&row, None), "Alice");
        // 显示名优先。
        let ext = ProgramRow {
            file_id: row.id.as_str().to_string(),
            exe_relative_path: None,
            alt_launches_json: None,
            version: None,
            version_source: None,
            display_name: Some("爱丽丝".into()),
            description: None,
            cover_file_name: None,
            icon_status: 0,
            launch_count: 0,
            total_run_seconds: 0,
            last_launched_at: None,
            created_at: "0".into(),
            updated_at: "0".into(),
            scan_scope: hp_core::ProgramScanScope::None,
        };
        assert_eq!(program_display_name(&row, Some(&ext)), "爱丽丝");
        // 纯空白显示名不采信（历史行可能有几个空格）。
        let blank = ProgramRow {
            display_name: Some("   ".into()),
            ..ext.clone()
        };
        assert_eq!(program_display_name(&row, Some(&blank)), "Alice");
    }

    #[test]
    fn version_is_derived_from_dirname_only_when_recognisable() {
        // 实测语料（规划 §3.2 ④）：这三个都能抽出。
        assert_eq!(
            derive_version_from_name("SLG/异星冒险v1.03").as_deref(),
            Some("1.03")
        );
        assert_eq!(
            derive_version_from_name("demo/背德的四重奏_v1.02").as_deref(),
            Some("1.02")
        );
        assert_eq!(
            derive_version_from_name("ACT/LostLife_1.52").as_deref(),
            Some("1.52")
        );
        assert_eq!(
            derive_version_from_name("SLG/夏ノ音 GalHome_1.04").as_deref(),
            Some("1.04")
        );
        // `Train45` 的 45 不是版本号（那是名字的一部分）：抽不出来就是抽不出来。
        assert_eq!(derive_version_from_name("demo/Train45"), None);
        // 大多数目录什么都没有。
        assert_eq!(derive_version_from_name("RPG/苍魔锻造"), None);
    }

    #[test]
    fn relative_path_normalisation_rejects_escapes() {
        assert_eq!(normalize_rel("/Games/Alice/").unwrap(), "Games/Alice");
        assert_eq!(normalize_rel("Games\\Alice").unwrap(), "Games/Alice");
        assert!(normalize_rel("").is_err());
        assert!(normalize_rel("../etc").is_err());
        assert!(normalize_rel("E:/Games").is_err());
    }

    #[test]
    fn exe_relative_validation_rejects_absolute_and_parent_escapes() {
        let dir = tempfile::tempdir().expect("临时目录");
        let p = dir.path();
        std::fs::write(p.join("Game.exe"), b"x").unwrap();
        assert!(validate_exe_relative(p, "Game.exe").is_ok());
        // 绝对路径 / 上跳 / 不存在的文件都拒绝。
        assert!(validate_exe_relative(p, "E:/other/Game.exe").is_err());
        assert!(validate_exe_relative(p, "../Game.exe").is_err());
        assert!(validate_exe_relative(p, "Missing.exe").is_err());
        // 目录也不算"是文件"。
        std::fs::create_dir(p.join("sub")).unwrap();
        assert!(validate_exe_relative(p, "sub").is_err());
    }

    #[test]
    fn launch_items_put_main_exe_first_and_skip_duplicates() {
        let ext = ProgramRow {
            file_id: "f1".into(),
            exe_relative_path: Some("Game.exe".into()),
            alt_launches_json: Some(
                r#"[{"path":"Game.exe"},{"path":"Bin/Game_CN.exe","label":"中文版"}]"#.into(),
            ),
            version: None,
            version_source: None,
            display_name: None,
            description: None,
            cover_file_name: None,
            icon_status: 0,
            launch_count: 0,
            total_run_seconds: 0,
            last_launched_at: None,
            created_at: "0".into(),
            updated_at: "0".into(),
            scan_scope: hp_core::ProgramScanScope::None,
        };
        let items = program_launch_items(Some(&ext));
        assert_eq!(items.len(), 2, "备用项里重复主 exe 的条目要被跳过");
        assert_eq!(items[0].path, "Game.exe");
        assert_eq!(items[1].label, "中文版");
    }

    #[test]
    fn malformed_alt_launches_json_does_not_break_the_detail() {
        // 一条脏 JSON 不该让整个档案打不开。
        let ext = ProgramRow {
            file_id: "f1".into(),
            exe_relative_path: Some("Game.exe".into()),
            alt_launches_json: Some("not json".into()),
            version: None,
            version_source: None,
            display_name: None,
            description: None,
            cover_file_name: None,
            icon_status: 0,
            launch_count: 0,
            total_run_seconds: 0,
            last_launched_at: None,
            created_at: "0".into(),
            updated_at: "0".into(),
            scan_scope: hp_core::ProgramScanScope::None,
        };
        let items = program_launch_items(Some(&ext));
        assert_eq!(items.len(), 1, "主 exe 仍然在，脏 JSON 被静默跳过");
    }

    fn sample_row(rel: &str) -> hp_core::FileIndexRow {
        hp_core::FileIndexRow {
            id: hp_core::FileId::generate(),
            source_id: hp_core::SourceId::generate(),
            relative_path: rel.into(),
            media_type: MediaType::Program,
            marks: Vec::new(),
            content_hash: None,
            content_hash_algo: None,
            content_hash_algo_version: None,
            perceptual_hash: None,
            perceptual_hash_algo: None,
            perceptual_hash_algo_version: None,
            size: 0,
            mtime: "0".into(),
            width: None,
            height: None,
            scan_time: "0".into(),
            verify_status: hp_core::VerifyStatus::Ok,
            thumb_status: hp_core::ThumbStatus::NotGenerated,
            missing_status: 0,
            media_info_json: None,
        }
    }

    /// `ProgramItem.size` 必须取**目录项自身**的字节数（`files.size`），
    /// 而不是某个聚合值——它是 D266 新增的排序键 `size` 的数据来源。
    ///
    /// 这条断言的存在理由：`size` 落在 `files` 上（不在 `programs` 扩展行），
    /// 而 `program_item_of` 的两个入参**都能提供**一个叫 size 的东西
    /// （扩展行没有，但"顺手加一列"这种改动很容易把它接到别的聚合计上）。
    /// 接错了不会报错，只会让"按体积排序"排出一个与磁盘无关的顺序。
    #[test]
    fn program_item_size_comes_from_the_directory_entry_not_an_aggregate() {
        let mut row = sample_row("Games/Alice");
        row.size = 4096;
        let item = program_item_of(&row, None);
        assert_eq!(item.size, 4096);
        // 缺扩展行时（"只登记、未配置"的合法状态）size 照常给出——
        // 它来自 `files`，与有没有 `programs` 行无关。
        assert!(item.exe_relative_path.is_none());
    }

    #[test]
    fn derive_version_supports_ver_upper_v_and_renpy_pc_suffix() {
        assert_eq!(
            derive_version_from_name("SLG/多娜多娜ver1.1").as_deref(),
            Some("1.1")
        );
        assert_eq!(
            derive_version_from_name("Games/Game V2").as_deref(),
            Some("2")
        );
        assert_eq!(
            derive_version_from_name("Games/MyGame-1.0-pc").as_deref(),
            Some("1.0")
        );
        assert_eq!(derive_version_from_name("Games/Train45"), None);
    }
}
