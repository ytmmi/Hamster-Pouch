//! `program.candidates` 的**命令侧**：异步、可取消、带进度的一次候选探测。
//!
//! ## 为什么它是一条长任务（而不是同步命令）
//!
//! 旧实现是**同步命令**：整个文件系统走查在 **UI 线程**上跑完。大游戏库上
//! 那是几十秒到几分钟的静默冻结——窗口灰着、没有进度、没有取消。
//!
//! 现在它走 [`crate::commands::task_shell::spawn_repo_task`] 的标准外壳：
//!
//! - **登记在起线程之前**（缺陷 0003 的口径）：任务一被外部看见就已有可定位的控制块；
//! - **文件系统走查在后台线程**（`spawn_blocking`）：不占 UI 线程，也不占仓库锁；
//! - **必定发出且只发出一条终止事件**（`program.candidates.completed` / `.error`）：
//!   否则前端会永远停在"正在探测"。
//!
//! ## 为什么用**自己的连接**而不是 `with_repo`
//!
//! `with_repo` / `with_repo_mut` 会持有**主仓库锁**。候选探测是一次可能长达数分钟的
//! 文件系统走查——握着那把锁期间，界面上**每一条**别的命令（媒体预览翻页、标签编辑……）
//! 都会排队等它。那正是旧实现"界面冻住"的另一半原因。
//!
//! 因此本模块的后台线程**自己开一条连接**（`RepoDb::open(repo_path)`，与
//! `source.scan` 的 `run_scan` 同一口径）。它只**读**库（源清单 + 已登记的程序根），
//! 读多一条连接没有一致性风险。
//!
//! ## 进度与取消
//!
//! 进度事件 `program.candidates.progress` 由**后台线程**发出（用户正在等的正是它，
//! 命令本身在 `await` 这次后台工作）。取消走任务控制块：每枚举一个目录查一次
//! 取消标志，命中即停止下探。
//!
//! ## 范围模型（scope）
//!
//! 命令的入参 `sourceId?` / `dirPrefix?` **决定探查范围**：
//!
//! - `sourceId` 给了 → **只探这一个源**；没给 → 探仓库下**全部已挂载源**；
//! - `dirPrefix` 给了 → 只探该**子树**（相对源根）；没给 → 探源根。
//!
//! 两条是**正交**的：`dirPrefix` 是"某个源里的某棵子树"。
//!
//! ## 为什么命令**既返回结果又发事件**（设计取舍）
//!
//! 两种做法都可行：① 命令返回 `taskId`，前端在 `completed` 事件里再取结果；
//! ② 命令 `await` 后台工作并**直接返回结果**，进度与取消走事件 / 任务系统。
//!
//! 这里选 ②：候选列表是**一次性**的、量不大的数据（用户勾选的那几行），
//! 让它多走一趟"事件 → 再发一条命令取结果"没有收益；而进度与取消**本来就需要**
//! 事件与任务系统——命令直接返回结果省掉一次多余的往返，也让"命令失败"与
//! "任务失败"两条错误路径合成一条（前端只要处理一次失败）。
//!
//! 代价是：**命令的应答要等后台走查结束**。这是刻意的——`await` 发生在异步运行时上，
//! **不阻塞 UI 线程**；而等待期间界面靠进度事件保持响应。

use std::path::Path;
use std::time::{Duration, Instant};

use crate::AppState;
use crate::commands::shared::{ApiAsync, EmitHp, api_async, api_from_hp, ensure_repo_binding};
use crate::tasks::{TaskControl, TaskKind};
use hp_core::{HpError, HpResult};
use hp_dto::{
    ProgramCandidatesCompletedPayload, ProgramCandidatesErrorPayload,
    ProgramCandidatesProgressPayload, ProgramCandidatesResult,
};
use hp_repo::RepoDb;
use tauri::State;

use super::candidates::{discover_candidates_with, normalize_dir_prefix};

/// 进度事件的**节流间隔**。
///
/// 候选探测一秒钟能走几百个目录，逐个发事件会把 IPC 打满（而 UI 根本看不完）。
/// 80 ms 与源扫描同款：够让进度条动起来，又不至于淹没前端。
const PROGRESS_MIN_INTERVAL: Duration = Duration::from_millis(80);

/// `program.candidates`：列出**尚未登记**的程序候选（读完即用，**不落库**）。
///
/// **异步命令**：文件系统走查在后台线程（不占 UI 线程、不占主仓库锁），
/// 进度与取消走 `program.candidates.*` 事件族。
#[tauri::command]
pub(crate) async fn program_candidates(
    repo_id: String,
    source_id: Option<String>,
    dir_prefix: Option<String>,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> ApiAsync<ProgramCandidatesResult> {
    // 起任务之前把仓库绑定校验掉（旧 repoId 不该等到后台线程里才查空，D200）。
    let outcome = match ensure_repo_binding(&state, &repo_id) {
        Ok(()) => run_candidates_scan(&state, &app, &repo_id, source_id, dir_prefix).await,
        Err(e) => Err(e),
    };
    api_async(api_from_hp(outcome))
}

/// 起一条候选探测任务并**等它跑完**（后台线程，事件照发）。
///
/// 之所以"等它跑完"：候选列表是**一次性**的小数据，让前端多走一趟
/// "收到 completed 事件 → 再发一条命令取结果"没有收益（见模块文档的设计取舍）。
/// `await` 的是异步运行时上的后台任务，**不阻塞 UI 线程**。
async fn run_candidates_scan(
    state: &AppState,
    app: &tauri::AppHandle,
    repo_id: &str,
    source_id: Option<String>,
    dir_prefix: Option<String>,
) -> HpResult<ProgramCandidatesResult> {
    // 前缀归一（拒绝 `..` / 绝对路径 / 空段）：**归一失败不是"探整个源"**，
    // 而是**明确报错**——探查范围是用户的操作意图，把一个非法前缀悄悄扩大成
    // "整个源"会让用户以为看的是那一小段，实际扫了整棵树。
    let prefix = match dir_prefix.as_deref().map(str::trim) {
        None | Some("") => String::new(),
        Some(raw) => normalize_dir_prefix(raw)
            .ok_or_else(|| HpError::InvalidArgument(format!("目录前缀不合法: {raw}")))?,
    };
    let source_id = source_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let repo_id = repo_id.to_string();
    let body_app = app.clone();
    let body_prefix = prefix.clone();

    // 任务外壳：`spawn_repo_task_join` 负责「登记 → 解析仓库路径 → 起线程 →
    // panic 收敛 → 收尾」，并把后台工作的句柄交回来（命令要结果）。
    // `taskId` **不随应答返回**——结果直接随候选列表回去（见模块文档）。
    let (_task_id, handle) = crate::commands::task_shell::spawn_repo_task_join(
        state,
        app,
        TaskKind::ProgramCandidates,
        crate::commands::task_shell::BUSY_CANCELLABLE,
        move |control, repo_path| {
            scan_candidates(
                &body_app,
                &control,
                &repo_id,
                source_id.as_deref(),
                &body_prefix,
                &repo_path,
            )
        },
        move |app_handle, task_id, result| match result {
            Ok(Ok(outcome)) => app_handle.emit_hp(
                "program.candidates.completed",
                ProgramCandidatesCompletedPayload {
                    task_id: task_id.to_string(),
                    dir_prefix: prefix.clone(),
                    found: outcome.found as u64,
                    cancelled: outcome.cancelled,
                },
            ),
            Ok(Err(e)) => app_handle.emit_hp(
                "program.candidates.error",
                ProgramCandidatesErrorPayload {
                    task_id: task_id.to_string(),
                    dir_prefix: prefix.clone(),
                    error: e.to_string(),
                },
            ),
            Err(_) => app_handle.emit_hp(
                "program.candidates.error",
                ProgramCandidatesErrorPayload {
                    task_id: task_id.to_string(),
                    dir_prefix: prefix.clone(),
                    error: "候选探测线程异常终止".into(),
                },
            ),
        },
    )?;
    // **等后台结果**（不阻塞 UI 线程：`await` 挂在异步运行时上）。
    //
    // 三态与事件侧**一一对应**：成功 / 业务失败 / panic 都在这里被翻译成
    // `HpError`，而事件侧（`events` 闭包）已经为同样的三态发过终止事件——
    // 因此前端**无论走哪条路**（命令应答 / 事件）拿到的结论一致。
    let result = handle
        .await
        .map_err(|e| HpError::Io(format!("候选探测任务异常: {e}")))?;
    match result {
        Ok(Ok(outcome)) => Ok(ProgramCandidatesResult {
            candidates: outcome.candidates,
        }),
        Ok(Err(e)) => Err(e),
        // panic：事件侧已经发过 `program.candidates.error`（"线程异常终止"），
        // 这里给命令侧一条同义的错误——两条通路必须说同一件事。
        Err(_) => Err(HpError::Io("候选探测线程异常终止".into())),
    }
}

/// 候选探测的结果。
struct CandidatesOutcome {
    /// 候选数量（`completed` 事件要报）。
    found: usize,
    /// 是否被用户取消。
    cancelled: bool,
    /// 候选本身（**不落库**：落库由用户点「登记选中」）。
    candidates: Vec<hp_dto::ProgramCandidate>,
}

/// 后台线程主体：**独立连接 + 自己的枚举 + 发进度 + 查取消**。
///
/// 三条与 `source.scan` 同款的约束：
/// - 独立仓库连接（`RepoDb::open`）：不持有主仓库锁（走查可能很长）；
/// - 进度从**后台线程**发出（用户正在等的正是它）；
/// - 取消在**每个目录之间**检查（粒度足够细，不会"点了取消还在跑一分钟"）。
fn scan_candidates(
    app: &tauri::AppHandle,
    control: &TaskControl,
    repo_id: &str,
    source_id: Option<&str>,
    dir_prefix: &str,
    repo_path: &Path,
) -> HpResult<CandidatesOutcome> {
    let db = RepoDb::open(repo_path)?;

    // 范围：给了 `sourceId` 就**只探这一个源**，没给则探全部已挂载源。
    let sources = match source_id {
        Some(id) => vec![
            db.get_source(id)?
                .ok_or_else(|| HpError::NotFound(format!("媒体源不存在: {id}")))?,
        ],
        None => db.list_mounted_sources(repo_id)?,
    };
    if sources.is_empty() {
        return Ok(CandidatesOutcome {
            found: 0,
            cancelled: false,
            candidates: Vec::new(),
        });
    }

    let task_id = control.task_id().to_string();
    let mut probe = ProbeProgress::new(app, task_id, dir_prefix.to_string());
    let mut cancelled = false;
    let mut all: Vec<hp_dto::ProgramCandidate> = Vec::new();

    for source in &sources {
        // **已登记的程序根整支跳过**（否则用户每次打开面板都要重新划掉它们）。
        let registered: std::collections::BTreeSet<String> = db
            .program_root_prefixes(source.id.as_str())?
            .into_iter()
            .collect();
        let root = Path::new(&source.local_path);
        let source_id_owned = source.id.as_str().to_string();

        // 枚举途中每到一个目录：查一次取消、发一帧进度。
        //
        // 闭包**独占** `probe`（进度状态在它自己身上），因此借用期与递归体
        // 天然对齐——不需要"先借后还"的那套引用搬运。
        let found = {
            let mut visit = |rel: &str| probe.visit(control, rel);
            discover_candidates_with(
                root,
                if dir_prefix.is_empty() {
                    None
                } else {
                    Some(dir_prefix)
                },
                &source_id_owned,
                &registered,
                &mut visit,
            )
        };
        cancelled = probe.cancelled();
        all.extend(found);
        if cancelled {
            break;
        }
    }

    // 排序稳定：按相对路径，保证同一批候选每次列出的顺序一致。
    all.sort_by(
        |a: &hp_dto::ProgramCandidate, b: &hp_dto::ProgramCandidate| {
            a.dir_relative_path.cmp(&b.dir_relative_path)
        },
    );
    let found = all.len();
    // **被取消的一轮不作数**：候选是"读完即用"的建议，半截的列表会让用户以为
    // "扫过了就没有了"（而下一轮完整扫描里它还会再出现）。
    if cancelled {
        all.clear();
    }
    Ok(CandidatesOutcome {
        found,
        cancelled,
        candidates: all,
    })
}

/// 探测的**进度状态**（事件节流 + 取消标志的观测点）。
///
/// 单独成结构体（而不是在闭包里现攒几个变量）是为了让闭包**独占**它：
/// `discover_candidates_with` 要持有闭包，而闭包又要改这几个计数——
/// 用结构体把状态收在一起，借用期就与递归体天然对齐，不需要"先借后还"。
struct ProbeProgress {
    /// 事件句柄（进度从**后台线程**发出——用户正在等的就是它）。
    app: tauri::AppHandle,
    task_id: String,
    dir_prefix: String,
    /// 已枚举的目录数。
    processed: u64,
    /// 上一帧的发事件时刻（节流判据）。
    last_emit: Instant,
    /// 是否已被请求取消。
    cancelled: bool,
}

impl ProbeProgress {
    fn new(app: &tauri::AppHandle, task_id: String, dir_prefix: String) -> Self {
        Self {
            app: app.clone(),
            task_id,
            dir_prefix,
            processed: 0,
            // **首帧一律放行**（减一个间隔 = "距上次发事件已够久"）——
            // 否则浮窗会在"正在探测…"上停住，直到第二次心跳。
            last_emit: Instant::now() - PROGRESS_MIN_INTERVAL,
            cancelled: false,
        }
    }

    /// 每枚举一个目录调一次：查取消 → 计数 →（节流后）发一帧进度。
    ///
    /// 返回 `false` = **请求停止**（取消）：递归体立刻停止下探。
    fn visit(&mut self, control: &TaskControl, rel: &str) -> bool {
        if control.is_cancelled() {
            self.cancelled = true;
            return false;
        }
        self.processed += 1;
        let now = Instant::now();
        if now.duration_since(self.last_emit) >= PROGRESS_MIN_INTERVAL {
            self.last_emit = now;
            self.app.emit_hp(
                "program.candidates.progress",
                ProgramCandidatesProgressPayload {
                    task_id: self.task_id.clone(),
                    dir_prefix: self.dir_prefix.clone(),
                    processed: self.processed,
                    // 走之前不知道有多少目录 ⇒ 0 = 不定进度条。
                    total: 0,
                    current: Some(rel.to_string()),
                },
            );
        }
        true
    }

    fn cancelled(&self) -> bool {
        self.cancelled
    }
}
