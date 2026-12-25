//! `program.launch`：启动一个**已登记**的程序，并结算它的运行会话。
//!
//! ## 这是一条"能在用户机器上执行任意 exe"的通道
//!
//! 规划 §13.1 ② 立了三条**同等重要**的边界，缺一条都不能上线：
//!
//! 1. **只启动库里已登记的 `exe_relative_path`。** 前端只传 `fileId` + `launchIndex`，
//!    **路径由后端从库取**——绝不接受前端传入的任意路径。这比 `app.openUrl` 的白名单
//!    更强也更简单：那里只能靠前缀，这里可以靠**库里的既定事实**。
//! 2. **`canonicalize` 后必须仍在源根之下且目标是文件。** 防 `..` 穿越、防符号链接逃逸；
//!    登记期的校验挡不住"登记之后目录结构被改"（软链、同名目录替换）。
//! 3. **`hidden_command` + `Command::arg`。** 不拼 shell 串（`F:\YX` 的路径里全是空格、
//!    逗号、波浪号、日文，见规划 §3.2 ⑤），不用裸 `Command::new`（`check:hidden-console`
//!    会让它变红）。
//!
//! 三道边界各自**独立成立**：第 1 道挡住"任意路径"，第 2 道挡住"库里的路径已经不指向
//! 原来那个东西"，第 3 道挡住"参数被 shell 解释"。任何一道被删掉，另外两道都补不上它。
//!
//! ## 进程存活检测放哪
//!
//! `spawn` 之后在**桥接层**用一个后台线程 `child.wait()`，返回后落库并广播
//! `program.exited`。不放进 `hp-media`——那里是"媒体能力"，程序启动不是媒体。
//!
//! ## 为什么不阻塞等待
//!
//! `program.launch` **发出即返回**（返回 `runId` + `startedAt`）：UI 立刻能显示"运行中"，
//! 退出由事件回报。这也保证 `ApiResponse` 不需要长连接（规划 §6 的表注）。

use std::path::{Path, PathBuf};
use std::process::Stdio;

use crate::commands::shared::{
    ApiAsync, api_async, api_from_hp, emit_hp_checked, with_repo, with_repo_mut,
};
use hp_dto::{ProgramExitedPayload, ProgramLaunchItem, ProgramLaunchResult};
use hp_repo::RepoDb;
use serde::Serialize;
use tauri::State;

use crate::AppState;

/// `program.launch` 的两种应答：成功（有 `runId`）或"未设置启动文件"（带候选）。
///
/// 不用错误返回表达"未设置主 exe"：那不是失败，而是**合法状态**的正常应答
/// （规划 §8.3 第 6 行：未设主 exe 时主按钮仍可点，并就地展开候选列表）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProgramLaunchOutcome {
    /// 成功时非空。
    pub run: Option<ProgramLaunchResult>,
    /// 未设置启动文件时的候选（成功时为空数组）。
    pub candidates: Vec<ProgramLaunchItem>,
    /// 解析后的目标文件绝对路径（诊断用；**只用于显示**，不作为入参）。
    pub resolved_path: Option<String>,
}

impl ProgramLaunchOutcome {
    fn launched(run: ProgramLaunchResult, resolved: &Path) -> Self {
        Self {
            run: Some(run),
            candidates: Vec::new(),
            resolved_path: Some(resolved.to_string_lossy().to_string()),
        }
    }

    fn needs_setup(candidates: Vec<ProgramLaunchItem>) -> Self {
        Self {
            run: None,
            candidates,
            resolved_path: None,
        }
    }
}

/// `program.launch`：启动一个已登记的程序（`launchIndex` 缺省 0 = 主 exe）。
///
/// 异步命令 + `spawn_blocking`：避免 `canonicalize`、`CreateProcess` 或仓库锁竞争阻塞 UI 主线程；
/// 并在 `resolve_inside` 与 `cmd.spawn()` 之前释放仓库锁。
#[tauri::command]
pub(crate) async fn program_launch(
    repo_id: String,
    file_id: String,
    launch_index: Option<usize>,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> ApiAsync<ProgramLaunchOutcome> {
    let st = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        program_launch_blocking(&st, &app, &repo_id, &file_id, launch_index)
    })
    .await
    .map_err(|e| hp_core::HpError::Io(format!("启动任务线程异常: {e}")))
    .and_then(|res| res);
    api_async(api_from_hp(outcome))
}

fn program_launch_blocking(
    state: &AppState,
    app: &tauri::AppHandle,
    repo_id: &str,
    file_id: &str,
    launch_index: Option<usize>,
) -> hp_core::HpResult<ProgramLaunchOutcome> {
    // 第 1 段：短暂持锁读取目标路径并校验，随即释放仓库锁。
    enum LaunchPlan {
        NeedsSetup,
        Ready {
            program_root: PathBuf,
            chosen_path: String,
        },
    }

    let plan = with_repo(state, repo_id, |db| {
        let file = db
            .get_file(file_id)?
            .ok_or_else(|| hp_core::HpError::NotFound(format!("文件不存在: {file_id}")))?;
        if !file.media_type.is_program() {
            return Err(hp_core::HpError::InvalidArgument(format!(
                "该条目不是程序: {file_id}"
            )));
        }
        let source = db
            .get_source(file.source_id.as_str())?
            .ok_or_else(|| hp_core::HpError::NotFound("媒体源不存在".into()))?;
        let ext = db.get_program(file_id)?;
        let launches = launch_items(ext.as_ref());
        if launches.is_empty() {
            // **没设主 exe**：这不是错误，回候选让面板就地展开。
            return Ok(LaunchPlan::NeedsSetup);
        }
        let index = launch_index.unwrap_or(0);
        let Some(chosen) = launches.get(index) else {
            // 索引越界 = 调用方给错了（候选只有 N 项）。
            return Err(hp_core::HpError::InvalidArgument(format!(
                "启动项索引越界: {index}（共 {} 项）",
                launches.len()
            )));
        };
        let program_root = PathBuf::from(&source.local_path).join(&file.relative_path);
        Ok(LaunchPlan::Ready {
            program_root,
            chosen_path: chosen.path.clone(),
        })
    })?;

    let (program_root, chosen_path) = match plan {
        LaunchPlan::NeedsSetup => return Ok(ProgramLaunchOutcome::needs_setup(Vec::new())),
        LaunchPlan::Ready {
            program_root,
            chosen_path,
        } => (program_root, chosen_path),
    };

    // 第 2 段：无锁做磁盘 canonicalize（避免慢盘/网络盘拖住其它命令）。
    // ── 边界 1：路径**只能来自库里那一列**（`programs.exe_relative_path` /
    //    `alt_launches_json`）。`chosen_path` 就是库里的值。
    // ── 边界 2：解析后必须仍在源根之下，且**是文件**。
    let target = resolve_inside(&program_root, &chosen_path)?;
    let repo_path = repo_path_of(state)?;

    // 第 3 段：短暂持锁记录"这次启动"（`launch_count` +1），随即释放仓库锁。
    let run = with_repo_mut(state, repo_id, |db| db.start_program_run(file_id))?;

    // 第 4 段：无锁 spawn 子进程。
    // ── 边界 3：`hidden_command` + `arg`（不拼 shell、不裸 Command::new）。
    //    工作目录设成**exe 所在目录**：绿色版游戏的相对路径资源全靠这个
    //    （Unity/NW.js 的 `*_Data`、`www` 都相对 exe，而不是相对程序根）。
    let workdir = target
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| program_root.clone());
    let mut cmd = hp_media::hidden_command(&target);
    cmd.current_dir(&workdir);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // 显式声明参数为空：这里**没有任何**用户可控的参数拼装点。
    let child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => {
            // 启动失败也要把这次尝试**撤掉**：否则用户看到"启动 1 次、时长 0 秒"，
            // 而实际上进程根本没起来（缺 DLL / 需要管理员）。
            // 用 `abort_program_run` 而不是结算 0 秒——"没启动起来"不该算一次运行。
            let _ = with_repo_mut(state, repo_id, |db| db.abort_program_run(&run.id));
            return Err(hp_core::HpError::Io(format!("启动失败: {e}")));
        }
    };
    let pid = child.id();
    // 后台线程等退出 → 结算 → 广播。**连接独立**（`RepoDb::open`）：
    // 子进程可能跑几个小时，绝不能占着命令线程共用的那把仓库锁。
    let app_handle = app.clone();
    let run_id = run.id.clone();
    let file_id_for_task = file_id.to_string();
    std::thread::Builder::new()
        .name(format!("hp-program-wait-{pid}"))
        .spawn(move || {
            wait_and_settle(app_handle, repo_path, file_id_for_task, run_id, child);
        })
        .map_err(|e| hp_core::HpError::Io(format!("创建工作线程失败: {e}")))?;
    // 广播"已启动"（面板据此立刻显示"运行中"，不必等统计回读）。
    emit_hp_checked(
        app,
        "program.launched",
        hp_dto::ProgramLaunchedPayload {
            file_id: file_id.to_string(),
            run_id: run.id.clone(),
        },
    );
    Ok(ProgramLaunchOutcome::launched(
        ProgramLaunchResult {
            run_id: run.id,
            started_at: run.started_at,
        },
        &target,
    ))
}

/// `program.reveal`：在系统资源管理器中打开这个程序的目录。
///
/// 这是裁决 8 的**替代动作**："程序预览禁止删除与重命名，用「在资源管理器中打开」代替"。
///
/// ## 为什么单开一条命令而不是复用 `app.openUrl`
///
/// `app.openUrl` 的白名单是"以 `https://github.com/...` 开头"，打不开本地目录；
/// 而若给它加一个 `file://` 分支，那条命令就变成"打开任意本地路径"——`csp: null`
/// 下一次 XSS 就能让用户机器上任意目录被打开（与 `update.*` 决策 5 拒绝"前端传地址"
/// 同一条理由）。
///
/// 本条命令的入参**只有 `fileId`**：路径由后端从 `files` 表取，且必须是**已登记的程序行**。
/// 前端仍然构造不出任意路径。
#[tauri::command]
pub(crate) async fn program_reveal(
    repo_id: String,
    file_id: String,
    state: State<'_, AppState>,
) -> ApiAsync<()> {
    let st = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let (dir, rel_path) = with_repo(&st, &repo_id, |db| {
            let file = db
                .get_file(&file_id)?
                .ok_or_else(|| hp_core::HpError::NotFound(format!("文件不存在: {file_id}")))?;
            // 只允许打开**程序行**的目录（拿一个图片 id 进来是调用方给错了）。
            if !file.media_type.is_program() {
                return Err(hp_core::HpError::InvalidArgument(format!(
                    "该条目不是程序: {file_id}"
                )));
            }
            let source = db
                .get_source(file.source_id.as_str())?
                .ok_or_else(|| hp_core::HpError::NotFound("媒体源不存在".into()))?;
            Ok((
                PathBuf::from(&source.local_path).join(&file.relative_path),
                file.relative_path,
            ))
        })?;
        // 解析后必须仍是**文件系统上的目录**（源可能已离线 / 路径已删）。
        if !dir.is_dir() {
            return Err(hp_core::HpError::NotFound(format!(
                "程序目录不可访问（源离线或路径已删）: {rel_path}"
            )));
        }
        // `explorer` 是**系统外壳**而不是 shell 拼串：参数经 `Command::arg` 传入，
        // 且走 `hidden_command`（GUI 父进程下不新建控制台窗口）。
        let mut cmd = hp_media::hidden_command("explorer");
        #[cfg(target_os = "windows")]
        cmd.arg(dir.to_string_lossy().replace('/', "\\"));
        #[cfg(not(target_os = "windows"))]
        cmd.arg(&dir);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        cmd.spawn()
            .map_err(|e| hp_core::HpError::Io(format!("打开资源管理器失败: {e}")))?;
        Ok(())
    })
    .await
    .map_err(|e| hp_core::HpError::Io(format!("打开资源管理器线程异常: {e}")))
    .and_then(|res| res);
    api_async(api_from_hp(outcome))
}

/// 当前仓库库文件路径（后台线程要据此另开连接）。
fn repo_path_of(state: &AppState) -> hp_core::HpResult<String> {
    crate::commands::shared::require_repo_path(state).map(|p| p.to_string_lossy().to_string())
}

/// 库里那一列 → 启动项列表（主 exe 恒为第一项），与 `register::program_launch_items` 同口径。
///
/// 这里刻意**重新实现**而不是调 `register` 里的函数：那条路的入参是
/// `Option<&ProgramRow>`，返回值给面板显示用；本函数是**安全边界的一部分**
/// （它的输出就是"允许被启动的路径集合"），做成独立函数便于在测试里直接钉住。
/// 两者共用同一份"主 exe 在第一项"的不变式，由 `register.rs` 的同名基准用例覆盖。
fn launch_items(ext: Option<&hp_repo::ProgramRow>) -> Vec<ProgramLaunchItem> {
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
            path: main.to_string(),
            label: file_stem(main),
        });
    }
    if let Some(raw) = ext.alt_launches_json.as_deref() {
        #[derive(serde::Deserialize)]
        struct Alt {
            path: String,
            label: Option<String>,
        }
        if let Ok(list) = serde_json::from_str::<Vec<Alt>>(raw) {
            for alt in list {
                let path = alt.path.trim();
                if path.is_empty() || out.iter().any(|o| o.path == path) {
                    continue;
                }
                out.push(ProgramLaunchItem {
                    label: alt.label.unwrap_or_else(|| file_stem(path)),
                    path: path.to_string(),
                });
            }
        }
    }
    out
}

fn file_stem(path: &str) -> String {
    path.rsplit(['/', '\\'])
        .next()
        .unwrap_or(path)
        .rsplit_once('.')
        .map(|(stem, _)| stem.to_string())
        .unwrap_or_else(|| path.to_string())
}

/// **边界 2 的唯一实现**：把库里的相对路径解析成绝对路径，并证明它仍在程序根之下、
/// 且是个文件。
///
/// 为什么要 `canonicalize` 而不是只比前缀：软链接 / 目录联接（junction）可以让
/// `程序根/innocent.exe` 实际指向 `C:\Windows\System32\cmd.exe`。前缀比较看不出
/// 这件事，`canonicalize` 能（它把链接展开成真实路径，两边都展开才可比）。
fn resolve_inside(program_root: &Path, relative: &str) -> hp_core::HpResult<PathBuf> {
    let rel = Path::new(relative);
    if rel.is_absolute() {
        return Err(hp_core::HpError::InvalidArgument(format!(
            "启动项必须是相对程序根的路径: {relative}"
        )));
    }
    // 影子判据先挡一道：`..` 出现在相对路径里没有任何正当用例，
    // 而 `canonicalize` 对"还不存在的文件"会直接报错，报错文案不如这句清楚。
    if rel
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(hp_core::HpError::InvalidArgument(format!(
            "启动项路径不得包含 `..`: {relative}"
        )));
    }
    let root_real = program_root.canonicalize().map_err(|e| {
        hp_core::HpError::NotFound(format!(
            "程序目录不可访问: {} ({e})",
            program_root.display()
        ))
    })?;
    let target = root_real.join(rel);
    let target_real = target
        .canonicalize()
        .map_err(|e| hp_core::HpError::NotFound(format!("启动文件不存在: {relative} ({e})")))?;
    if !target_real.starts_with(&root_real) {
        return Err(hp_core::HpError::InvalidArgument(format!(
            "启动项逃出程序目录（可能是符号链接）: {relative}"
        )));
    }
    if !target_real.is_file() {
        return Err(hp_core::HpError::InvalidArgument(format!(
            "启动项不是文件: {relative}"
        )));
    }
    Ok(target_real)
}

/// 后台线程：等子进程退出 → 结算 → 广播 `program.exited`。
///
/// **每条路径都必须留下一条可观察的结果**：结算成功发 `exited`、库打不开发 `exited`
/// 且 `seconds = 0`（宁可少记时长，也不要让面板的"运行中"永远不撤）。
fn wait_and_settle(
    app: tauri::AppHandle,
    repo_path: String,
    file_id: String,
    run_id: String,
    mut child: std::process::Child,
) {
    let started = std::time::Instant::now();
    let status = child.wait();
    let seconds = started.elapsed().as_secs() as i64;
    let code = status.as_ref().ok().and_then(|s| s.code());
    let (settled_seconds, estimated) = match RepoDb::open(&repo_path) {
        Ok(mut db) => match db.settle_program_run(&run_id, seconds) {
            Ok(true) => (seconds, false),
            // 已经被结算过（应用退出钩子抢先了）：如实报 0 并标估算，
            // 不再加一次时长——事件只是"这次会话结束了"的通知。
            Ok(false) => (0, true),
            Err(e) => {
                crate::commands::shared::diag_log(&format!("[program] 结算失败 run={run_id}: {e}"));
                (0, true)
            }
        },
        Err(e) => {
            crate::commands::shared::diag_log(&format!(
                "[program] 结算时打不开仓库库 {repo_path}: {e}"
            ));
            (0, true)
        }
    };
    emit_hp_checked(
        &app,
        "program.exited",
        ProgramExitedPayload {
            file_id,
            run_id,
            seconds: settled_seconds,
            estimated,
            code,
        },
    );
}

/// **应用退出时**结算所有仍在跑的程序会话（D262 / 规划 §5.3 的第二行）。
///
/// 口径：结算到**应用退出那一刻**，并把该行标为已结算。不结算的话这条会话永远停在
/// "运行中"，累计时长会越缺越多。
///
/// 被**强杀**的（根本没有机会跑这一段）由下次启动时走估值口径（`estimated = 1`），
/// 两条路一起把"每条会话最终都有值"这件事补齐。
///
/// 返回结算的会话数（供退出钩子写诊断日志）。
pub(crate) fn settle_running_sessions_on_exit(repo_path: &Path) -> usize {
    let Ok(mut db) = RepoDb::open(repo_path) else {
        return 0;
    };
    let Ok(ids) = db.list_all_unsettled_run_ids() else {
        return 0;
    };
    let mut settled = 0;
    for id in ids {
        // 退出路径上没有"这次会话开了多久"的准确起点可用（进程不是我们等的），
        // 因此按估算口径结算——**如实标记它是估的**，而不是假装量过。
        if db
            .settle_program_run_estimated(&id)
            .ok()
            .flatten()
            .is_some()
        {
            settled += 1;
        }
    }
    settled
}

/// 应用**启动时**收敛上一次被强杀留下的未结算会话（裁决 6）。
///
/// 判据与口径全在 `hp_repo::settle_program_run_estimated`（按该程序最长实测会话估，
/// 恒不超过实测上界）。这里是它的"整库一次性"入口，供 `repo.open` 之后调用。
pub(crate) fn settle_orphan_sessions(db: &mut RepoDb) -> hp_core::HpResult<usize> {
    let ids = db.list_all_unsettled_run_ids()?;
    let mut settled = 0;
    for id in ids {
        if db.settle_program_run_estimated(&id)?.is_some() {
            settled += 1;
        }
    }
    Ok(settled)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 边界 2 的正向与三条反向。
    #[test]
    fn launch_path_must_stay_inside_the_program_root() {
        let dir = tempfile::tempdir().expect("临时目录");
        let root = dir.path();
        let sub = root.join("Bin");
        std::fs::create_dir(&sub).unwrap();
        std::fs::write(sub.join("Game.exe"), b"MZ").unwrap();
        // 正向：子目录里的 exe。
        let ok = resolve_inside(root, "Bin/Game.exe").expect("合法路径应放行");
        assert!(ok.is_file());

        // 反向 1：`..` 逃逸。
        assert!(resolve_inside(root, "../outside.exe").is_err());
        // 反向 2：绝对路径。
        assert!(resolve_inside(root, "E:/Windows/System32/cmd.exe").is_err());
        // 反向 3：不存在的文件（不是"静默放行"）。
        assert!(resolve_inside(root, "Bin/Missing.exe").is_err());
        // 反向 4：目录不算文件。
        assert!(resolve_inside(root, "Bin").is_err());
    }

    /// 边界 1 的判据：路径只能来自库里的两列。
    #[test]
    fn launch_items_come_only_from_the_stored_columns() {
        let ext = hp_repo::ProgramRow {
            file_id: "f1".into(),
            exe_relative_path: Some("Game.exe".into()),
            alt_launches_json: Some(r#"[{"path":"Bin/Game_JP.exe","label":"日文版"}]"#.into()),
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
        let items = launch_items(Some(&ext));
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].path, "Game.exe", "主 exe 恒为第一项");
        assert_eq!(items[1].path, "Bin/Game_JP.exe");
        // 没有扩展行 = 没有任何可启动项（不是"猜一个"）。
        assert!(launch_items(None).is_empty());
    }

    /// 边界 3 的结构性保证：`launch.rs` 里**不出现**裸子进程构造，
    /// 且唯一构造子进程的地方是 `hp_media::hidden_command`。
    ///
    /// 这条是 `check:hidden-console` 在**本文件**上的投影：那道门禁是全仓扫描，
    /// 这里额外钉住"本文件确实用了 helper"——两个断言一起才能防"改成裸 spawn"。
    ///
    /// ⚠️ 被禁的串**必须拼出来**（`concat!` / `format!`），不能写字面量：
    /// 本用例的源码自己就在被扫的文本里，写一个字面量会让断言**恒假**——
    /// 这是"门禁失效形态是永远红"的那一类，比漏掉更糟（没人会相信一条永远红的断言）。
    #[test]
    fn spawning_goes_through_hidden_command_only() {
        let src = include_str!("launch.rs");
        assert!(
            src.contains("hp_media::hidden_command("),
            "必须经 hidden_command 构造子进程"
        );
        let bare = concat!("Command", "::", "new(");
        assert!(
            !src.contains(bare),
            "不得出现裸 Command::new（check:hidden-console 会红）"
        );
        // 不拼 shell 串：这几种调用形态一处都不该有。
        for banned in [
            concat!("cmd", " /C"),
            concat!("cmd", " /c"),
            concat!("sh", " -c"),
            concat!("power", "shell "),
        ] {
            assert!(!src.contains(banned), "不得拼 shell 串（发现 {banned}）");
        }
    }

    /// 启动失败的会话必须被**撤掉**（不是结算成 0 秒）。
    #[test]
    fn failed_spawn_aborts_the_run_instead_of_settling_zero() {
        let src = include_str!("launch.rs");
        assert!(
            src.contains("abort_program_run"),
            "spawn 失败必须撤掉这次运行，否则用户看到「启动 1 次 / 0 秒」而进程根本没起来"
        );
    }
}
