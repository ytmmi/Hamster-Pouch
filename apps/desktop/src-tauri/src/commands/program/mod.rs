//! 程序命令族（`program.*`，D262 / 规划 §6）。
//!
//! ## 为什么单开一个域
//!
//! `file.*` 是"文件索引"域（每文件），`program.*` 是"程序实体与启动"域（每程序根），
//! 两者生命周期不同——`reader.*` 当初单开也是这条理由（`commands-events.md` §3.3.2）。
//! **不塞进 `app.*`**：那一组明文写着"不属于任何业务域，也不参与仓库上下文"，
//! 而启动程序**必须**带 `repoId`（要定位源、要落统计）。
//!
//! ## 建模前提（方案 C，规划 §4.2）
//!
//! 程序根目录在 `files` 里有一条**代表行**（`media_type = 'program'`），
//! 程序专属字段在 `programs`（迁移 0017）。因此本域的注册 / 列表 / 详情三件事
//! 都要动 `files` 行，而 tag / 标记 / 相册成员全部复用既有链路——这是方案 C 的全部价值。
//!
//! ## 文件分工
//!
//! - `register.rs`：登记、取消登记、列表、详情、更新、统计（读写两侧）；
//! - `cover.rs`：封面（`program.cover` / `program.setCover`）与主 exe 候选
//!   （`program.exeCandidates`）——D268 补的三个既有缺陷（D-1 / D-3）；
//! - `roots.rs`：**全仓库已登记的程序根**（`source.programRoots`）——源树与媒体预览
//!   目录视图共用的**角标判据源**（D272 / 规划 §15.12 裁决 1 的连带项）；
//! - `candidates.rs`：**候选发现**（exe 优先枚举 + 程序根边界判定，判据在 `hp-core`）；
//! - `scan.rs`：**候选探测的命令侧**（异步、可取消、带进度的一条长任务）；
//! - `icon.rs`：图标三档回落与缓存；
//! - `launch.rs`：启动（**安全边界都在这一条上**）与进程结算。
//!
//! ## 三条不许越的边界（规划 §13.1）
//!
//! 1. **程序行不得流进会操作磁盘的命令**。`file.trash` / `file.rename` / `fsops.copy` /
//!    `fsops.move` / `file.reanalyze` / `file.backfill` 一律在最前面拒绝程序行
//!    （`HpError::InvalidArgument` → `validation`）。**不能靠"面板不给按钮"保证**——
//!    MCP 与插件通道都能直调命令。
//! 2. **`program.launch` 的三道边界缺一不可**（见 `launch.rs` 的模块文档）。
//! 3. **程序目录不递归索引**（扫描器的 `filter_entry` 剪枝，见 `hp-scanner`）。

pub(crate) mod candidates;
pub(crate) mod cover;
pub(crate) mod icon;
pub(crate) mod import_exe;
pub(crate) mod launch;
pub(crate) mod register;
pub(crate) mod roots;
pub(crate) mod scan;
pub(crate) mod scoped_scan;

use crate::commands::shared::{HpError, HpResult};

/// **程序行的统一拒绝文案**（六条磁盘类命令共用，前端按 `validation` 码走 i18n）。
///
/// 单列一个常量而不是各处手写：这六条命令的拒绝理由**完全相同**，
/// 写成六份文案会在某次改动后变成六种说法，而用户看到的应该是同一件事。
/// 门禁 `check:commands` 之外的回归用例断言这六处都调用了 `reject_program_rows`。
pub(crate) const PROGRAM_ROW_REJECT: &str = "这是程序目录（不是文件），请用系统资源管理器操作";

/// 若这一行是**程序行**则拒绝（`validation`）。
///
/// 判据来自 [`hp_core::MediaType::is_program`]——**不是**各命令内联
/// `media_type == MediaType::Program`：将来若出现第二种"文件夹级"条目，
/// 改那一处即可让六条命令同时生效。
///
/// 用法是**在函数最前面**调用（规划 §13.1 ①：这道判必须挡在一切磁盘操作之前）：
/// 一旦走到下面拼路径 / `std::fs` / `trash::delete` 的地方，就已经在拿目录当文件用了。
pub(crate) fn reject_program_rows(file: &hp_core::FileIndexRow) -> HpResult<()> {
    if file.media_type.is_dir_entry() {
        return Err(HpError::InvalidArgument(format!(
            "{PROGRAM_ROW_REJECT}: {}",
            file.relative_path
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 拒绝的**错误码**必须是 `validation`（契约 §3.21 的六条命令都这样写）。
    ///
    /// 用 `not_found` 会让前端显示"文件不存在"——那是**另一件事**（真的找不到），
    /// 用户会去检查源是不是离线了，而不是"这个条目是目录、不能这么操作"。
    #[test]
    fn program_row_rejection_uses_the_validation_code() {
        let mut file = sample_file(hp_core::MediaType::Program);
        let err = reject_program_rows(&file).expect_err("程序行必须被拒绝");
        assert_eq!(err.code(), "validation");
        assert!(
            err.to_string().contains("程序目录"),
            "文案要让用户知道这是目录：{err}"
        );

        // 文件夹级条目（如漫画目录）同样必须被拒绝。
        file.media_type = hp_core::MediaType::Folder;
        let folder_err = reject_program_rows(&file).expect_err("文件夹行必须被拒绝");
        assert_eq!(folder_err.code(), "validation");

        // 反向：普通文件一律放行（这条判不能误伤普通文件）。
        file.media_type = hp_core::MediaType::Image;
        assert!(reject_program_rows(&file).is_ok());
    }

    fn sample_file(media_type: hp_core::MediaType) -> hp_core::FileIndexRow {
        hp_core::FileIndexRow {
            id: hp_core::FileId::generate(),
            source_id: hp_core::SourceId::generate(),
            relative_path: "Games/Alice".into(),
            media_type,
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
