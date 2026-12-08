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

use crate::commands::shared::{HpResult, api_from_hp, with_repo, with_repo_mut};
use hp_core::MediaType;
use hp_dto::{
    ProgramCandidate, ProgramCandidatesResult, ProgramDetail, ProgramItem, ProgramLaunchItem,
    ProgramListResult, ProgramRegisterResult, ProgramRunItem, ProgramRunStats,
    ProgramUnregisterResult,
};
use hp_repo::{FileQueryCursor, FileQueryFilter, NewProgram, ProgramPatch, ProgramRow};
use serde::Deserialize;
use tauri::State;

use super::super::shared::ApiResponse;
use crate::AppState;

// ============================== 候选探测（只读目录项）==============================

/// 主 exe 的**黑名单**：这些名字的可执行文件几乎从不代表"启动这个程序"。
///
/// 全部来自规划 §3.2 ② 的实测语料（`F:\YX` 上真实出现过的那批）。
/// 它们是**排除项**而不是"白名单之外的都排除"——反例太多，白名单必错。
const EXE_BLACKLIST: &[&str] = &[
    "unitycrashhandler64.exe",
    "unitycrashhandler32.exe",
    "notification_helper.exe",
    "chromedriver.exe",
    "patchinstaller.exe",
    "补丁安装程序.exe",
    "resetconfig.exe",
    "opensavefolder.exe",
    "config.exe",
    "configtool.exe",
    "エンジン設定.exe",
    "setup.exe",
    "uninst.exe",
    "uninstall.exe",
    "vcredist_x64.exe",
    "vcredist_x86.exe",
    "dxsetup.exe",
    "dotnetfx.exe",
];

/// 引擎指纹（规划 §3.2 ③）：命中任意一条即认为"这个目录里像是个程序"。
///
/// **只是建议，不能当事实**：这些指纹在实测语料里很整齐，但它们只用于给候选排优先级，
/// 用户仍要勾选确认。返回的字符串是给人看的证据（面板上显示"命中了什么"）。
fn engine_evidence(dir: &Path) -> Vec<String> {
    let mut evidence = Vec::new();
    let has = |name: &str| dir.join(name).exists();
    // Unity
    if has("UnityPlayer.dll") {
        evidence.push("UnityPlayer.dll".into());
    }
    if has("GameAssembly.dll") {
        evidence.push("GameAssembly.dll".into());
    }
    if has("MonoBleedingEdge") {
        evidence.push("MonoBleedingEdge/".into());
    }
    // NW.js（RPG Maker MV/MZ 等）
    if has("nw.dll") {
        evidence.push("nw.dll".into());
    }
    if has("package.json") {
        evidence.push("package.json".into());
    }
    if has("nw_100_percent.pak") {
        evidence.push("nw_100_percent.pak".into());
    }
    // Unreal
    if has("Manifest_UFSFiles_Win64.txt") {
        evidence.push("Manifest_UFSFiles_Win64.txt".into());
    }
    // Electron / Chromium 内核
    if has("icudtl.dat") {
        evidence.push("icudtl.dat".into());
    }
    if has("resources.pak") {
        evidence.push("resources.pak".into());
    }
    // Kirikiri（KAG）：`*.xp3` 是**目录项后缀**，只需列出目录，不读文件内容。
    if let Some(entry) = first_entry_with_ext(dir, "xp3") {
        evidence.push(format!("{}（Kirikiri）", entry));
    }
    evidence
}

/// 目录里第一个指定扩展名的**目录项名**（只读目录枚举，不打开文件）。
fn first_entry_with_ext(dir: &Path, ext: &str) -> Option<String> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_str()?;
        if name.to_ascii_lowercase().ends_with(&format!(".{ext}")) {
            return Some(name.to_string());
        }
    }
    None
}

/// 目录**直接子项**里的候选 exe（已去黑名单、按相似度粗排）。
///
/// **只看直接子项**，不下探：程序根默认就是用户选中的那一层（规划 §4.3 第 3 条），
/// 下探会造出"比用户心智低一层"的候选。
///
/// 排序口径（P0 只要求"能把干扰项排除、能给出主 exe 候选"，精排留 P2）：
/// 1. 名字里含目录名的主干（`Game` / `Launcher` / `Start` 这类词优先）；
/// 2. 体积大的优先（Unity 的 stub 只有几百 KB，真实主程序通常更大）；
/// 3. 字母序兜底，保证同一目录多次调用的顺序**稳定**。
fn exe_candidates(dir: &Path) -> Vec<ProgramLaunchItem> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut scored: Vec<(u8, u64, String)> = Vec::new();
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if !name.to_ascii_lowercase().ends_with(".exe") {
            continue;
        }
        if EXE_BLACKLIST.contains(&name.to_ascii_lowercase().as_str()) {
            continue;
        }
        // 打分：越小越靠前。0 = 名字像启动器，1 = 其它。
        let stem = name.to_ascii_lowercase();
        let looks_like_launcher = ["game", "launcher", "start", "开始游戏", "启动"]
            .iter()
            .any(|kw| stem.contains(kw));
        scored.push((
            if looks_like_launcher { 0 } else { 1 },
            meta.len(),
            name.to_string(),
        ));
    }
    scored.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)).then(a.2.cmp(&b.2)));
    scored
        .into_iter()
        .map(|(_, _, name)| ProgramLaunchItem {
            label: name
                .rsplit_once('.')
                .map(|(stem, _)| stem.to_string())
                .unwrap_or_else(|| name.clone()),
            path: name,
        })
        .collect()
}

/// `dir` 的直接子目录里，是否还有一个"更像程序"的目录（规划 §3.2 ① 的实测形态）。
///
/// 实测样本：用户视角的程序是 `多娜多娜`，而 exe 在 `多娜多娜ver1.1\` 这一层。
/// 这里**只给提示、不自动下移**——由用户决定（规划 §4.3 第 3 条）。
fn nested_program_hint(dir: &Path) -> Option<String> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut best: Option<(usize, String)> = None;
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        // 只看**一层**子目录里有没有非黑名单的 exe。
        let child = dir.join(name);
        let count = exe_candidates(&child).len();
        if count > 0 && best.as_ref().is_none_or(|(n, _)| count > *n) {
            best = Some((count, name.to_string()));
        }
    }
    best.map(|(_, name)| name)
}

/// 判断一个目录是不是**值得列成候选**：有引擎指纹，或有非黑名单的 exe。
///
/// **空目录、只有压缩包的目录、不是程序的目录一律不给候选**（规划 §3.2 ⑥）：
/// `新建文件夹\ATC\` 是空目录、`GalGema\` 里 20 个压缩包与 2 个目录平级——
/// 前者不该冒出来，后者只该冒出目录那一半。
fn is_program_candidate(dir: &Path) -> bool {
    !engine_evidence(dir).is_empty() || !exe_candidates(dir).is_empty()
}

/// 候选探测的**深度预算**：从给定的 `dirPrefix` 往下最多走这么多层。
///
/// 为什么要有预算：`F:\YX` 的组织深度是"分类目录 → 游戏目录 → 引擎子目录"三层，
/// 不设预算会在 GB 级目录树上走很久。`0` = 只探 `dirPrefix` 本身。
const CANDIDATE_MAX_DEPTH: usize = 3;

/// `program.candidates`：列出**尚未登记**的程序候选（读完即用，**不落库**）。
#[tauri::command]
pub(crate) fn program_candidates(
    repo_id: String,
    source_id: Option<String>,
    dir_prefix: Option<String>,
    state: State<AppState>,
) -> ApiResponse<ProgramCandidatesResult> {
    let outcome = with_repo(&state, &repo_id, |db| {
        let sources = match source_id.as_deref() {
            Some(id) => db.get_source(id)?.into_iter().collect::<Vec<_>>(),
            None => db.list_mounted_sources(&repo_id)?,
        };
        let mut candidates = Vec::new();
        for source in sources {
            let root = Path::new(&source.local_path);
            // 已登记的程序根**不再作为候选**（否则用户每次打开面板都要重新划掉它们）。
            let registered: BTreeSet<String> = db
                .program_root_prefixes(source.id.as_str())?
                .into_iter()
                .collect();
            let start = match dir_prefix.as_deref().map(str::trim) {
                Some(p) if !p.is_empty() => root.join(p),
                _ => root.to_path_buf(),
            };
            collect_candidates(
                root,
                &start,
                source.id.as_str(),
                &registered,
                0,
                &mut candidates,
            );
            // 排序稳定：按相对路径，保证同一批候选每次列出的顺序一致。
            candidates.sort_by(|a: &ProgramCandidate, b: &ProgramCandidate| {
                a.dir_relative_path.cmp(&b.dir_relative_path)
            });
        }
        Ok(ProgramCandidatesResult { candidates })
    });
    api_from_hp(outcome)
}

/// 递归收集候选（带深度预算）。`depth` 以 `start` 为 0。
fn collect_candidates(
    root: &Path,
    dir: &Path,
    source_id: &str,
    registered: &BTreeSet<String>,
    depth: usize,
    out: &mut Vec<ProgramCandidate>,
) {
    let rel = dir
        .strip_prefix(root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default();
    // 已登记的程序根：**整支跳过**（它的内部也不会再有"该登记"的东西）。
    if !rel.is_empty() && registered.contains(&rel) {
        return;
    }
    if depth > 0 && is_program_candidate(dir) {
        let evidence = engine_evidence(dir);
        let exes = exe_candidates(dir);
        out.push(ProgramCandidate {
            dir_relative_path: rel.clone(),
            source_id: source_id.to_string(),
            evidence,
            exe_candidates: exes,
            nested_program_hint: nested_program_hint(dir),
        });
        // 命中候选后**仍然下探**：`多娜多娜` 与 `多娜多娜ver1.1` 都要出现在候选里，
        // 由用户决定登记哪一个（"用户在哪看到目录就在哪登记"）。
    }
    if depth >= CANDIDATE_MAX_DEPTH {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    // 子目录名先收集再排序：`read_dir` 的顺序不保证，不稳定会让候选列表每次抖动。
    let mut subdirs: Vec<_> = entries
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            meta.is_dir().then(|| e.path())
        })
        .collect();
    subdirs.sort();
    for sub in subdirs {
        collect_candidates(root, &sub, source_id, registered, depth + 1, out);
    }
}

/// `depth` 从 0 起算时，`start` 自身不该被当成候选（它是用户给的过滤前缀），
/// 因此上面的判断用 `depth > 0`。但根目录调用时 `depth == 0` 也要探——
/// 这里用一个包装把"第一次调用"标成 1，让语义统一。
fn _depth_note() {}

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
        Ok(ProgramRegisterResult { file_id, created })
    });
    api_from_hp(outcome)
}

/// 写程序行的 `files` 代表行（`media_type = 'program'`、**无内容哈希**）。
///
/// 口径见 `docs/spec/database-schema.md` §4.2.4 与迁移 0017 的头注释：
/// `content_hash` 恒 `NULL`（目录哈希要把 GB 级读一遍）、`thumb_status` 恒 `0`
/// （图标走 `program.icon`）、`size` / `mtime` 是**目录自身**的（非递归）。
fn write_program_file_row(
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
        let removed = db.delete_files(&[file_id])? > 0;
        Ok(ProgramUnregisterResult { removed })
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
    // 从右往左找第一段像版本号的子串（`夏ノ音 GalHome_1.04` 里 `1.04` 才是版本）。
    let bytes: Vec<char> = tail.chars().collect();
    let mut best: Option<String> = None;
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i];
        let starts = c.is_ascii_digit()
            || (c == 'v' && bytes.get(i + 1).is_some_and(|n| n.is_ascii_digit()));
        if starts && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric()) {
            let start = i;
            let mut j = i;
            if bytes[j] == 'v' {
                j += 1;
            }
            let digit_start = j;
            while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == '.') {
                j += 1;
            }
            let body: String = bytes[digit_start..j].iter().collect();
            let body = body.trim_end_matches('.');
            let dotted = body.contains('.');
            // 至少要"1.0"这种带点的，或者带 `v` 前缀的单段（`v2`）——避免把 `Train45` 的
            // `45` 当成版本（那是名字的一部分，不是版本号）。
            let accept = (dotted && !body.is_empty()) || (bytes[start] == 'v' && !body.is_empty());
            if accept && (j >= bytes.len() || !bytes[j].is_ascii_alphanumeric()) {
                best = Some(body.to_string());
                i = j;
                continue;
            }
        }
        i += 1;
    }
    best
}

/// `program.get`：程序档案（样式 1 的七块内容全在这里）。
#[tauri::command]
pub(crate) fn program_get(
    repo_id: String,
    file_id: String,
    state: State<AppState>,
) -> ApiResponse<ProgramDetail> {
    let outcome = with_repo(&state, &repo_id, |db| build_program_detail(db, &file_id));
    api_from_hp(outcome)
}

/// 组装 [`ProgramDetail`]（`program.get` 与 `program.update` 共用同一份形状）。
fn build_program_detail(db: &hp_repo::RepoDb, file_id: &str) -> HpResult<ProgramDetail> {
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
    let abs_path = PathBuf::from(&source.local_path)
        .join(&row.relative_path)
        .to_string_lossy()
        .to_string();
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
            label: main
                .rsplit(['/', '\\'])
                .next()
                .unwrap_or(main)
                .rsplit_once('.')
                .map(|(stem, _)| stem.to_string())
                .unwrap_or_else(|| main.to_string()),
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
    /// 要**清空**的字段名，取值域：
    /// `exeRelativePath` / `version` / `description` / `displayName` / `coverFileName`。
    pub(crate) clear: Option<Vec<String>>,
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
        db.update_program(
            &file_id,
            &ProgramPatch {
                exe_relative_path: exe,
                alt_launches_json: None,
                version,
                version_source,
                display_name: text(patch.display_name.as_deref(), "displayName"),
                description: text(patch.description.as_deref(), "description"),
                cover_file_name: text(patch.cover_file_name.as_deref(), "coverFileName"),
            },
        )?;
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
    fn exe_candidates_exclude_blacklist_and_prefer_launchers() {
        let dir = tempfile::tempdir().expect("临时目录");
        let p = dir.path();
        std::fs::write(p.join("UnityCrashHandler64.exe"), b"x").unwrap();
        std::fs::write(p.join("notification_helper.exe"), b"x").unwrap();
        std::fs::write(p.join("Game.exe"), vec![0u8; 4096]).unwrap();
        std::fs::write(p.join("zzz_helper.exe"), b"x").unwrap();
        let got = exe_candidates(p);
        let names: Vec<&str> = got.iter().map(|c| c.path.as_str()).collect();
        assert_eq!(
            names,
            vec!["Game.exe", "zzz_helper.exe"],
            "黑名单外的干扰项必须排除，且 Game 在前"
        );
        assert_eq!(got[0].label, "Game", "标签是去扩展名的文件名");
    }

    #[test]
    fn engine_evidence_reads_directory_entries_only() {
        let dir = tempfile::tempdir().expect("临时目录");
        let p = dir.path();
        std::fs::write(p.join("UnityPlayer.dll"), b"x").unwrap();
        std::fs::write(p.join("data.xp3"), b"x").unwrap();
        let evidence = engine_evidence(p);
        assert!(evidence.iter().any(|e| e == "UnityPlayer.dll"));
        assert!(evidence.iter().any(|e| e.contains("Kirikiri")));
    }

    #[test]
    fn empty_directory_is_not_a_candidate() {
        // `新建文件夹\ATC\` 是空目录（实测），不该冒出来当候选。
        let dir = tempfile::tempdir().expect("临时目录");
        assert!(!is_program_candidate(dir.path()));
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
}
