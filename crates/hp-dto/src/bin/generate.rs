//! 生成前端共享类型到 `packages/shared-types/src`（docs/spec/shared-types.md）。
//!
//! 用法：`cargo run -p hp-dto --bin generate -- [输出目录]`
//! 默认输出目录：相对本 crate 的 `../../packages/shared-types/src`。

use std::path::{Path, PathBuf};

use ts_rs::{Config, TS};

/// 需要生成的前端类型（与 `lib.rs` 中的 DTO 一一对应）。
///
/// ts-rs 12 删掉了 `TS::export_all_to(dir)`，改为 `TS::export_all(&Config)`：
/// 输出目录不再是调用参数，而是 `Config` 上的 `out_dir`。
///
/// `large_int` 显式钉成 `"number"`：ts-rs 12 的默认值是 `bigint`，而本仓库的
/// 前端契约（`docs/spec/shared-types.md`）一直是 `number`。绝大多数 i64/usize
/// 字段本来就带 `#[ts(type = "number")]`，但把默认值也钉死可以保证**以后新增的**
/// 大整数字段不会悄悄变成 `bigint`（`bigint` 不能直接和 `number` 运算，
/// 也不能 JSON 序列化，前端会成片报错）。
fn export_all(out: &Path) {
    let cfg = Config::new().with_out_dir(out).with_large_int("number");

    // cfg 作为宏参数显式传入，避免 macro_rules 卫生性带来的作用域意外。
    macro_rules! export {
        ($cfg:expr; $($t:ty),* $(,)?) => {{
            $(
                <$t as TS>::export_all($cfg)
                    .unwrap_or_else(|e| panic!("导出 {} 失败: {e}", stringify!($t)));
            )*
        }};
    }

    export!(
        &cfg;
        hp_dto::RepoSummary,
        hp_dto::RepoListItem,
        hp_dto::SourceItem,
        hp_dto::SourceHealthItem,
        hp_dto::SourceHealthResult,
        hp_dto::SourceRelocateResult,
        hp_dto::AlbumFileItem,
        hp_dto::FileMetadataResult,
        hp_dto::PluginItem,
        hp_dto::DiscoveredPlugin,
        hp_dto::PluginStateItem,
        hp_dto::PluginLoadItem,
        hp_dto::AiConfigItem,
        hp_dto::AiTaskItem,
        hp_dto::AiRunSummary,
        hp_dto::FsOpsResult,
        hp_dto::TagItem,
        hp_dto::FileTagItem,
        hp_dto::FileTagsResult,
        hp_dto::TagRelationItem,
        hp_dto::BlueprintItem,
        hp_dto::BlueprintValidateResult,
        hp_dto::BlueprintTemplateItem,
        hp_dto::BookBlockItem,
        hp_dto::BookSpanItem,
        hp_dto::BookListItem,
        hp_dto::BookTableRowItem,
        hp_dto::BookDefinitionItem,
        hp_dto::BookContentResult,
        hp_dto::BookCoverResult,
        hp_dto::BookCoverItem,
        hp_dto::BookTocItem,
        hp_dto::BookTocResult,
        hp_dto::BookSearchHit,
        hp_dto::ReaderAnnotationItem,
        hp_dto::ScanProgressPayload,
        hp_dto::ScanCompletedPayload,
        hp_dto::ScanErrorPayload,
        hp_dto::SourceUnmountProgressPayload,
        hp_dto::SourceUnmountCompletedPayload,
        hp_dto::SourceUnmountErrorPayload,
        hp_dto::AlbumSyncProgressPayload,
        hp_dto::AlbumSyncConflictPayload,
        hp_dto::AlbumSyncFailedPayload,
        hp_dto::ColorExtractedPayload,
        hp_dto::PluginLoadedPayload,
        hp_dto::PluginChangedPayload,
        hp_dto::BlueprintChangedPayload,
        hp_dto::FileMissingPayload,
        hp_dto::FileRestoredPayload,
        hp_dto::FileBackfillCompletedPayload,
        hp_dto::FileBackfillProgressPayload,
        hp_dto::FileCreatedPayload,
        hp_dto::FileChangedPayload,
        hp_dto::DataCheckPayload,
        // program.*（D262）：程序实体与启动域。
        hp_dto::ProgramCandidate,
        hp_dto::ProgramLaunchItem,
        hp_dto::ProgramCandidatesResult,
        hp_dto::ProgramRegisterResult,
        hp_dto::ProgramUnregisterResult,
        hp_dto::ProgramItem,
        hp_dto::ProgramListResult,
        hp_dto::ProgramRunItem,
        hp_dto::ProgramRunStats,
        hp_dto::ProgramDetail,
        hp_dto::ProgramIconResult,
        hp_dto::ProgramLaunchResult,
        hp_dto::ProgramLaunchCandidates,
        hp_dto::ProgramLaunchedPayload,
        hp_dto::ProgramExitedPayload,
        hp_dto::ProgramCandidatesProgressPayload,
        hp_dto::ProgramCandidatesCompletedPayload,
        hp_dto::ProgramCandidatesErrorPayload,
        hp_dto::ProgramScopedScanArgs,
        hp_dto::ProgramScopedScanResult,
        hp_dto::ProgramScanProgressPayload,
        hp_dto::ProgramScanCompletedPayload,
        hp_dto::ProgramScanErrorPayload,
        hp_dto::ProgramIgnoreItem,
        hp_dto::ProgramIgnoredListResult,
        hp_dto::ProgramIgnoreResult,
        hp_dto::ProgramDropResolvedPayload,
        hp_dto::ProgramImportExeItem,
        hp_dto::ProgramImportExeSkipped,
        hp_dto::ProgramImportExeResult,
        hp_dto::StatsMediaTypeItem,
        hp_dto::StatsRecentActivity,
        hp_dto::StatsOverviewResult,
        hp_dto::StatsBucketBreakdown,
        hp_dto::StatsTimeseriesPoint,
        hp_dto::StatsTimeseriesResult,
        hp_dto::StatsCalendarDay,
        hp_dto::StatsCalendarResult,
        hp_dto::StatsWeekdayHourCell,
        hp_dto::StatsDayImportedFile,
        hp_dto::StatsDayPlaySession,
        hp_dto::StatsDayProgramRun,
        hp_dto::StatsDayDetailResult,
        hp_dto::StatsRankingItem,
        hp_dto::StatsRankingResult,
        hp_dto::StatsRecordPlaybackResult,
        // player.*：视频多音轨 / 字幕 / 流会话 / 截图。
        hp_dto::PlayerVideoTrack,
        hp_dto::PlayerChapter,
        hp_dto::PlayerAudioTrack,
        hp_dto::PlayerSubtitleTrack,
        hp_dto::PlayerFontAttachment,
        hp_dto::PlayerMediaTracksResult,
        hp_dto::PlayerStreamSessionResult,
        hp_dto::PlayerPgsCue,
        hp_dto::PlayerSubtitleLoadResult,
        hp_dto::PlayerCaptureFrameResult,
        // music.*：音乐预览元数据、封面与收藏。
        hp_dto::MusicTrackMetaItem,
        hp_dto::MusicCoverResult,
        hp_dto::MusicFavoriteResult,
        // work.* / manga.* / parent-child tags.
        hp_dto::WorkReadingStats,
        hp_dto::WorkProfileView,
        hp_dto::RelatedWorkItem,
        hp_dto::MangaChapterItem,
        hp_dto::MangaMetaView,
        hp_dto::MangaPageListView,
        hp_dto::MangaPageImageView,
        hp_dto::ReadingSessionItem,
        hp_dto::TagWithParentsItem,
        hp_dto::ParentChildTagResult,
        hp_dto::CachePartitionStatsDto,
        hp_dto::CacheStatsResponseDto,
        hp_dto::CacheCleanRequestDto,
        hp_dto::CacheCleanResponseDto,
        hp_dto::FfmpegStatusDto,
        hp_dto::FfmpegTestRequestDto,
        hp_dto::FfmpegTestResponseDto,
    );
}

/// 生成 barrel `index.ts`（统一重导出，供前端按域 import）。
fn write_index(out: &Path) {
    let names = [
        "RepoSummary",
        "RepoListItem",
        "SourceItem",
        "SourceHealthItem",
        "SourceHealthResult",
        "SourceRelocateResult",
        "AlbumFileItem",
        "FileMetadataResult",
        "PluginItem",
        "DiscoveredPlugin",
        "PluginStateItem",
        "PluginLoadItem",
        "AiConfigItem",
        "AiTaskItem",
        "AiRunSummary",
        "FsOpsResult",
        "TagItem",
        "FileTagItem",
        "FileTagsResult",
        "TagRelationItem",
        "BlueprintItem",
        "BlueprintValidateResult",
        "BlueprintTemplateItem",
        "BookBlockItem",
        "BookSpanItem",
        "BookListItem",
        "BookTableRowItem",
        "BookDefinitionItem",
        "BookContentResult",
        "BookCoverResult",
        "BookCoverItem",
        "BookTocItem",
        "BookTocResult",
        "BookSearchHit",
        "ReaderAnnotationItem",
        "ScanProgressPayload",
        "ScanCompletedPayload",
        "ScanErrorPayload",
        "SourceUnmountProgressPayload",
        "SourceUnmountCompletedPayload",
        "SourceUnmountErrorPayload",
        "AlbumSyncProgressPayload",
        "AlbumSyncConflictPayload",
        "AlbumSyncFailedPayload",
        "ColorExtractedPayload",
        "PluginLoadedPayload",
        "PluginChangedPayload",
        "BlueprintChangedPayload",
        "FileMissingPayload",
        "FileRestoredPayload",
        "FileBackfillCompletedPayload",
        "FileBackfillProgressPayload",
        "FileCreatedPayload",
        "FileChangedPayload",
        "DataCheckPayload",
        // program.*（D262）：顺序与上面的 export! 清单一致。
        "ProgramCandidate",
        "ProgramLaunchItem",
        "ProgramCandidatesResult",
        "ProgramRegisterResult",
        "ProgramUnregisterResult",
        "ProgramItem",
        "ProgramListResult",
        "ProgramRunItem",
        "ProgramRunStats",
        "ProgramDetail",
        "ProgramIconResult",
        "ProgramLaunchResult",
        "ProgramLaunchCandidates",
        "ProgramLaunchedPayload",
        "ProgramExitedPayload",
        "ProgramCandidatesProgressPayload",
        "ProgramCandidatesCompletedPayload",
        "ProgramCandidatesErrorPayload",
        "ProgramScopedScanArgs",
        "ProgramScopedScanResult",
        "ProgramScanProgressPayload",
        "ProgramScanCompletedPayload",
        "ProgramScanErrorPayload",
        "ProgramIgnoreItem",
        "ProgramIgnoredListResult",
        "ProgramIgnoreResult",
        "ProgramDropResolvedPayload",
        "ProgramImportExeItem",
        "ProgramImportExeSkipped",
        "ProgramImportExeResult",
        "StatsMediaTypeItem",
        "StatsRecentActivity",
        "StatsOverviewResult",
        "StatsBucketBreakdown",
        "StatsTimeseriesPoint",
        "StatsTimeseriesResult",
        "StatsCalendarDay",
        "StatsCalendarResult",
        "StatsWeekdayHourCell",
        "StatsDayImportedFile",
        "StatsDayPlaySession",
        "StatsDayProgramRun",
        "StatsDayDetailResult",
        "StatsRankingItem",
        "StatsRankingResult",
        "StatsRecordPlaybackResult",
        "PlayerVideoTrack",
        "PlayerChapter",
        "PlayerAudioTrack",
        "PlayerSubtitleTrack",
        "PlayerFontAttachment",
        "PlayerMediaTracksResult",
        "PlayerStreamSessionResult",
        "PlayerPgsCue",
        "PlayerSubtitleLoadResult",
        "PlayerCaptureFrameResult",
        "MusicTrackMetaItem",
        "MusicCoverResult",
        "MusicFavoriteResult",
        "WorkReadingStats",
        "WorkProfileView",
        "RelatedWorkItem",
        "MangaChapterItem",
        "MangaMetaView",
        "MangaPageListView",
        "MangaPageImageView",
        "ReadingSessionItem",
        "TagWithParentsItem",
        "ParentChildTagResult",
        "CachePartitionStatsDto",
        "CacheStatsResponseDto",
        "CacheCleanRequestDto",
        "CacheCleanResponseDto",
        "FfmpegStatusDto",
        "FfmpegTestRequestDto",
        "FfmpegTestResponseDto",
    ];
    let mut content = String::from(
        "// @generated by hp-dto (ts-rs) — DO NOT EDIT\n\
         // source: crates/hp-dto/src/lib.rs\n\
         // regenerate: pnpm generate:types\n\n",
    );
    for name in names {
        content.push_str(&format!("export type {{ {name} }} from \"./{name}\";\n"));
    }
    std::fs::write(out.join("index.ts"), content).expect("写入 index.ts 失败");
}

fn main() {
    // 默认输出到本 crate 相对的 packages/shared-types/src（用绝对路径，避免
    // ts-rs 与 fs 对相对路径解析基准不一致）。
    let out = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/shared-types/src")
        });
    std::fs::create_dir_all(&out).expect("创建输出目录失败");
    export_all(&out);
    write_index(&out);
    println!("已生成共享类型到 {}", out.display());
}
