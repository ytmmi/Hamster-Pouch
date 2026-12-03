//! 退出钩子（RFC 0012 决策 9）。
//!
//! # 为什么需要这个模块
//!
//! 在此之前 `main()` 末尾是**裸 `.run(...)`**：MCP 服务、源监听、兜底调度这些
//! 后台线程全靠 **OS 兜底**。OS 兜底的问题不是"进程退不干净"（Windows 会收尸），
//! 而是**没有任何一处在退出前做有序收尾**：
//!
//! - 内置 MCP 服务监听的是 TCP 端口，进程消失时连接是被 RST 掐断的，
//!   外部客户端看到的是"连接被重置"而不是"服务端正常关闭"；
//! - 源监听与兜底调度持有 `notify` 句柄，晚一拍停下就会在下一条事件里读一个正在关的库；
//! - 全局库 / 仓库库是 WAL 模式，`checkpoint` 只在**正常关闭**时才做，
//!   硬退出的数据库要多做一次恢复（数据不丢，但要重放）。
//!
//! 所以这里只做一件事：**在退出前，按固定顺序把能停的都停掉**。
//!
//! # 顺序为什么是"先停外部可见的，再停内部的"
//!
//! MCP 是唯一对外开门的组件：先关它，外部就再也进不来新的请求；之后停监听/调度，
//! 最后关库。反过来做会留一个窗口——库已经关了，但 MCP 还在收请求，
//! 那些请求会拿到 `io` 错误而不是一个干净的"服务已停止"。

use tauri::Manager;

use crate::AppState;

/// 退出前的有序收尾。**幂等**：`ExitRequested` 与 `Exit` 都可能触达，
/// 重复调用只是把已经停掉的东西再停一次（各 `stop` 自带幂等）。
pub(crate) fn run(app: &tauri::AppHandle) {
    // 用 try_state：退出路径上**不能 panic**。若 state 还没装配（极早期的退出），
    // 直接跳过收尾即可——那种情况下也还没有需要收尾的东西。
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };

    // ① 对外可见的服务先停：MCP 不再接受新连接。
    state.mcp.stop();

    // ② 后台监听与兜底调度：它们会在事件里读库，必须早于关库停下。
    crate::source_watch::service().stop_all();
    crate::verify_schedule::service().stop();

    // ③ 任务登记表：让在跑的长任务尽快看到取消信号。
    state.tasks.cancel_current_for_shutdown();

    // ④ 最后关库：连接 Drop 触发 WAL checkpoint。
    //    走 `shared` 的唯一入口，不在退出路径上另开一个加锁点（`check:db-boundary` 守着）。
    crate::commands::shared::close_all_databases(&state);

    crate::commands::shared::diag_log("[shutdown] 有序收尾完成（MCP / 监听 / 调度 / 任务 / 库）");
}
