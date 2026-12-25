/**
 * 内置面板的蓝图节点角色与 MCP 工具规划单一事实来源。
 *
 * 硬规则：每新建一个内置面板（新增 `BUILTIN_PANEL_IDS` 项），必须在此同步登记
 * `blueprintRole`、`blueprintNotes` 以及对应 `mcpTools`（若刻意不开放自身 MCP 工具，
 * 必须填写 `mcpRationale` 说明安全或边界理由），并由 `pnpm check:mcp` 强制校验。
 */

import type { BuiltinPanelId } from "./panels";

export type PanelBlueprintRole =
  | "source_trigger"
  | "media_list"
  | "viewer_target"
  | "info_follower"
  | "system_tool";

export interface PanelBlueprintMcpPlan {
  /** 面板在蓝图执行模型中的角色定位。 */
  readonly blueprintRole: PanelBlueprintRole;
  /** 该面板的蓝图节点规划说明（触发/消费哪类数据与联动关系）。 */
  readonly blueprintNotes: string;
  /** 归属该面板的 MCP 工具名列表（必须全部在 Rust MCP 工具表中真实存在）。 */
  readonly mcpTools: readonly string[];
  /** 若 `mcpTools` 为空，必须写明不暴露自身 MCP 工具的理由。 */
  readonly mcpRationale?: string;
}

/** 全部 26 个内置面板的蓝图节点与 MCP 工具规划表。 */
export const BUILTIN_PANEL_PLANS: Record<BuiltinPanelId, PanelBlueprintMcpPlan> = {
  repo: {
    blueprintRole: "source_trigger",
    blueprintNotes: "作为仓库上下文入口，切换/关闭仓库后触发全局工作区与蓝图重载。",
    mcpTools: [
      "repo_list",
      "repo_current",
      "repo_get_default",
      "repo_create",
      "repo_open",
      "repo_close",
      "repo_rename",
      "repo_backup",
      "repo_set_default",
    ],
  },
  sources: {
    blueprintRole: "source_trigger",
    blueprintNotes: "触发节点来源（source_tree），上报 mediaType: source 及面板标记供蓝图分流。",
    mcpTools: [
      "source_list",
      "source_tree",
      "source_health",
      "source_exclusions",
      "source_unmount_preview",
      "source_program_roots",
      "source_mount",
      "source_unmount",
      "source_rename",
      "source_scan",
      "source_relocate",
      "source_exclude",
      "source_unexclude",
    ],
  },
  albums: {
    blueprintRole: "source_trigger",
    blueprintNotes: "触发节点来源（album），上报 mediaType: album 及自动/手动面板标记供蓝图分流。",
    mcpTools: [
      "album_list",
      "album_members",
      "album_create",
      "album_create_snapshot",
      "album_create_sync",
      "album_rename",
      "album_delete",
      "album_move",
      "album_set_media_type",
      "album_add_members",
      "album_remove_members",
      "album_sync",
      "album_unsync",
    ],
  },
  media: {
    blueprintRole: "media_list",
    blueprintNotes: "按源/相册/目录查询文件列表，单击/双击文件触发蓝图分发至查看器或播放器。",
    mcpTools: [
      "file_query",
      "file_path",
      "file_rename",
      "file_trash",
      "file_set_marks",
      "file_mark_folder",
      "file_purge_mark",
      "file_copy",
      "file_move",
      "file_reanalyze",
      "file_reverify",
      "file_reveal",
      "rating_get",
      "rating_batch",
      "rating_set",
    ],
  },
  bookpreview: {
    blueprintRole: "media_list",
    blueprintNotes: "筛选 text/pdf/book 标记对象，选中联动图书档案，双击触发图书阅读器。",
    mcpTools: ["book_cover", "book_covers", "book_set_cover", "book_clear_cover"],
  },
  viewer: {
    blueprintRole: "viewer_target",
    blueprintNotes: "通用媒体查看器目标面板，响应蓝图显示/选中动作展示图片或媒体详情。",
    mcpTools: ["viewer_open", "file_path", "file_metadata"],
  },
  bookreader: {
    blueprintRole: "viewer_target",
    blueprintNotes: "图书阅读器目标面板，响应打开图书与跳页/游标定位事件。",
    mcpTools: [
      "book_reader_open",
      "book_meta",
      "book_toc",
      "book_content",
      "book_search",
      "reader_annotations",
      "reader_add_annotation",
      "reader_delete_annotation",
    ],
  },
  imageviewer: {
    blueprintRole: "viewer_target",
    blueprintNotes: "独立图像查看器目标面板，响应单击/双击图片与 MCP viewer.open 事件。",
    mcpTools: ["viewer_open", "file_metadata", "file_path"],
  },
  color: {
    blueprintRole: "info_follower",
    blueprintNotes: "跟随当前选中文件展示与编辑主色板。",
    mcpTools: ["color_get", "color_set", "color_extract", "color_ensure_batch"],
  },
  player: {
    blueprintRole: "viewer_target",
    blueprintNotes: "视频播放器目标面板，响应 player.play / player.control 实时控制事件。",
    mcpTools: [
      "player_probe_tracks",
      "player_open_session",
      "player_close_session",
      "player_load_subtitle",
      "player_capture_frame",
      "player_play",
      "player_control",
      "player_media",
    ],
  },
  musicpreview: {
    blueprintRole: "media_list",
    blueprintNotes: "筛选 audio 媒体列表，展示收藏态与封面元数据，双击触发音乐播放器。",
    mcpTools: [
      "music_favorites",
      "music_meta_batch",
      "music_cover",
      "music_set_favorite",
      "music_set_favorites_batch",
      "music_set_cover",
      "music_clear_cover",
    ],
  },
  music: {
    blueprintRole: "viewer_target",
    blueprintNotes: "独立音乐播放器目标面板，响应 music.play / music.control 实时控制事件。",
    mcpTools: ["music_play", "music_control", "player_media"],
  },
  programpreview: {
    blueprintRole: "media_list",
    blueprintNotes: "展示已登记程序列表与未登记候选，单击联动程序档案，双击或操作触发启动。",
    mcpTools: [
      "program_list",
      "program_candidates",
      "program_ignored_list",
      "program_register",
      "program_ignore",
      "program_unignore",
      "program_import_exe",
      "source_program_roots",
    ],
  },
  programprofile: {
    blueprintRole: "info_follower",
    blueprintNotes: "跟随当前选中程序展示并编辑主 exe、版本、封面、运行统计与按需扫描。",
    mcpTools: [
      "program_get",
      "program_run_stats",
      "program_cover",
      "program_exe_candidates",
      "program_update",
      "program_unregister",
      "program_promote_parent",
      "program_set_cover",
      "program_set_custom_cover",
      "program_scoped_scan",
      "program_launch",
      "program_reveal",
    ],
  },
  mangapreview: {
    blueprintRole: "media_list",
    blueprintNotes: "筛选带 manga 标记的目录/压缩包/PDF，单击联动漫画档案，双击打开漫画阅读器。",
    mcpTools: ["manga_list", "manga_cover", "manga_set_cover", "manga_clear_cover"],
  },
  mangareader: {
    blueprintRole: "viewer_target",
    blueprintNotes: "漫画阅读器目标面板，响应 mangareader.open 事件与章节/页码定位。",
    mcpTools: [
      "manga_reader_open",
      "manga_meta",
      "manga_pages",
      "manga_set_cover_from_page",
    ],
  },
  metadata: {
    blueprintRole: "info_follower",
    blueprintNotes: "跟随当前选中对象展示索引元数据、哈希与媒体信息。",
    mcpTools: ["file_metadata", "file_path", "file_reanalyze", "file_reverify"],
  },
  tags: {
    blueprintRole: "info_follower",
    blueprintNotes: "跟随当前选中对象展示并编辑文件标签、父子标签与评分。",
    mcpTools: [
      "file_tags",
      "tag_file_with_parents",
      "tag_add",
      "tag_remove",
      "tag_add_parent_child",
    ],
  },
  tagtable: {
    blueprintRole: "system_tool",
    blueprintNotes: "全局标签库与层级关系管理面板，供维护标签树与概念关联。",
    mcpTools: [
      "tag_list",
      "tag_tree",
      "tag_relation_list",
      "tag_relation_parents",
      "tag_relation_children",
      "tag_create_root",
      "tag_create_child",
      "tag_create_sibling",
      "tag_rename",
      "tag_move",
      "tag_detach",
      "tag_delete",
      "tag_relation_add",
      "tag_relation_remove",
      "tag_dict_suggest",
      "taglib_status",
    ],
  },
  mangaprofile: {
    blueprintRole: "info_follower",
    blueprintNotes: "跟随选中漫画展示并编辑作品档案、阅读记录、相关推荐与封面。",
    mcpTools: [
      "work_profile_get",
      "work_profile_update",
      "work_reading_sessions",
      "work_reading_stats_batch",
      "work_reading_record",
      "work_related",
      "work_reveal",
      "manga_cover",
      "manga_set_cover",
      "manga_clear_cover",
    ],
  },
  bookprofile: {
    blueprintRole: "info_follower",
    blueprintNotes: "跟随选中图书展示并编辑作品档案、阅读记录、相关推荐与封面。",
    mcpTools: [
      "work_profile_get",
      "work_profile_update",
      "work_reading_sessions",
      "work_reading_stats_batch",
      "work_reading_record",
      "work_related",
      "work_reveal",
      "book_cover",
      "book_set_cover",
      "book_clear_cover",
    ],
  },
  stats: {
    blueprintRole: "system_tool",
    blueprintNotes: "仓库级使用统计面板，读取总览、时间序列、日历、热力图与排行。",
    mcpTools: [
      "stats_overview",
      "stats_timeseries",
      "stats_calendar",
      "stats_heatmap",
      "stats_day_detail",
      "stats_ranking",
      "stats_record_playback",
    ],
  },
  tasks: {
    blueprintRole: "system_tool",
    blueprintNotes: "后台长任务管理面板，展示与控制扫描/卸载等任务状态。",
    mcpTools: ["task_status", "task_cancel", "task_pause", "task_resume"],
  },
  plugins: {
    blueprintRole: "system_tool",
    blueprintNotes: "插件与 Python 运行时管理面板（安装/回滚出于安全边界不通过 MCP 开放）。",
    mcpTools: [
      "plugin_list",
      "plugin_discover",
      "plugin_state",
      "plugin_catalog",
      "plugin_contributions",
      "plugin_versions",
      "plugin_enable",
      "plugin_disable",
      "python_runtime_status",
      "python_runtime_selftest",
      "python_runtime_enable",
      "python_runtime_disable",
    ],
  },
  blueprint: {
    blueprintRole: "system_tool",
    blueprintNotes: "蓝图编辑器面板，负责蓝图增删改查、校验、模板安装、导出与当前层管理。",
    mcpTools: [
      "blueprint_list",
      "blueprint_get",
      "blueprint_get_default",
      "blueprint_validate",
      "blueprint_template_list",
      "blueprint_current_layer_get",
      "blueprint_create",
      "blueprint_save",
      "blueprint_delete",
      "blueprint_set_default",
      "blueprint_template_install",
      "blueprint_current_layer_set",
      "blueprint_export",
    ],
  },
  aiassistant: {
    blueprintRole: "system_tool",
    blueprintNotes: "内置 AI 助手对话宿主面板，不作为普通业务数据的蓝图触发源。",
    mcpTools: [],
    mcpRationale: "AI 助手自身即 MCP 工具消费者，禁止暴露 assistant_* 命令以防递归自调用与密钥泄露。",
  },
};

/**
 * 不专属单一面板、归属应用级/系统域的 MCP 工具清单。
 * 与 `BUILTIN_PANEL_PLANS` 合集必须 100% 覆盖 Rust MCP 工具表（零孤儿工具）。
 */
export const SYSTEM_DOMAIN_MCP_TOOLS: readonly string[] = [
  "setting_list",
  "setting_get",
  "setting_set",
  "setting_reset",
  "interface_pages_get",
  "interface_pages_set",
  "panel_marks_get",
  "panel_marks_set",
  "app_info",
  "panel_focus",
  "layout_list",
  "layout_get",
  "layout_get_default",
  "layout_blueprints",
  "layout_save",
  "layout_rename",
  "layout_delete",
  "layout_set_blueprints",
  "layout_set_default",
  "layout_bind_repo",
  "layout_export",
  "layout_import",
  "ai_config_list",
  "ai_tagging_status",
  "ai_tagging_submit",
  "ai_tagging_run",
];
