//! M5：源间复制/剪切/移动命令桥接（fsops.*，commands-events.md §3.6 / RFC 0001）。
//!
//! **D76 迁移状态：已包装**（批次 `fsops`，2026-09）。两条命令返回 `{ ok, data?, error? }`；
//! 前端 `api/fsops.ts` 经 `unwrapApi` 解包。

use hp_fsops::FsOpsService;
use serde::Serialize;
use tauri::State;

use crate::AppState;
use crate::commands::shared::{ApiResponse, api_from_hp, with_repo_mut};

/// **程序行直接拒绝**（D262 / 规划 §13.1 ①）：`fsops.*` 都是以"路径是个文件"为前提写的。
///
/// 程序行的路径是**目录**，一旦流进去：
/// - `fsops.copy` 会做一次**递归复制**，把 8 GB 拷一遍而用户以为在复制一个"条目"；
/// - `fsops.move` 会把整个目录搬走，连带源索引全废。
///
/// 因此两条命令都在**最前面**逐个判一遍。为什么不用 `?` 在循环外统一判：
/// 一次请求可能混着文件与程序（用户框选了一片），此时应当**整体拒绝而不是部分执行**——
/// 部分执行会让用户看到"复制了 3 个、剩 2 个没动"且不知道原因。
fn reject_program_rows(db: &hp_repo::RepoDb, file_ids: &[String]) -> hp_core::HpResult<()> {
    for id in file_ids {
        if let Some(file) = db.get_file(id)? {
            crate::commands::program::reject_program_rows(&file)?;
        }
    }
    Ok(())
}

#[derive(Serialize)]
pub(crate) struct FsOpsResult {
    /// 操作历史记录 ID（必须返回）。
    op_record_id: String,
    /// 受影响文件 ID（复制为新 ID，移动为原 ID）。
    affected: Vec<String>,
}

/// fsops.copy：源间复制（真实复制 + 继承 tag/评分/相册成员）。
#[tauri::command]
pub(crate) fn fsops_copy(
    repo_id: String,
    file_ids: Vec<String>,
    target_source_id: String,
    target_path: Option<String>,
    state: State<AppState>,
) -> ApiResponse<FsOpsResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        reject_program_rows(db, &file_ids)?;
        let out = FsOpsService.copy_files(
            db,
            &repo_id,
            &file_ids,
            &target_source_id,
            target_path.as_deref(),
        )?;
        Ok(FsOpsResult {
            op_record_id: out.op_record_id,
            affected: out
                .affected
                .iter()
                .map(|f| f.as_str().to_string())
                .collect(),
        })
    });
    api_from_hp(outcome)
}

/// fsops.move：源间剪切/移动（真实移动 + 保留解释数据）。
#[tauri::command]
pub(crate) fn fsops_move(
    repo_id: String,
    file_ids: Vec<String>,
    target_source_id: String,
    target_path: Option<String>,
    state: State<AppState>,
) -> ApiResponse<FsOpsResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        reject_program_rows(db, &file_ids)?;
        let out = FsOpsService.move_files(
            db,
            &repo_id,
            &file_ids,
            &target_source_id,
            target_path.as_deref(),
        )?;
        Ok(FsOpsResult {
            op_record_id: out.op_record_id,
            affected: out
                .affected
                .iter()
                .map(|f| f.as_str().to_string())
                .collect(),
        })
    });
    api_from_hp(outcome)
}
