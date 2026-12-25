//! 统计、插件、Python 运行时与 AI 打标任务 MCP 工具集。

use serde_json::{Value, json};
use tauri::Manager;

use super::jsonrpc::RpcError;
use super::tools::{
    ToolSpec, boolean, flatten, flatten_unit, integer, object, opt_i64, opt_str, opt_str_list,
    req_bool, req_i64, req_str, req_str_list, string, string_array, to_json,
};
use crate::AppState;

/// 只读工具（`write: false`）。
pub(super) fn read_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "stats_overview",
            title: "仓库统计总览",
            description: "返回当前仓库的文件总量、分类计数、总体积与近期活动概览。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "stats_timeseries",
            title: "统计时间序列",
            description: "按类别与粒度（day/week/month）查询活动时间序列统计。",
            write: false,
            schema: object(
                json!({
                    "category": string("统计类别。"),
                    "granularity": string("可选：时间粒度，默认 day。"),
                    "startDate": string("可选：起始日期（YYYY-MM-DD）。"),
                    "endDate": string("可选：结束日期（YYYY-MM-DD）。"),
                    "mediaTypes": string_array("可选：限定媒体类型集合。"),
                }),
                &["category"],
            ),
        },
        ToolSpec {
            name: "stats_calendar",
            title: "统计日历视图",
            description: "按日期区间返回每日活动热度计数。",
            write: false,
            schema: object(
                json!({
                    "category": string("可选：统计类别，默认 all。"),
                    "startDate": string("可选：起始日期（YYYY-MM-DD）。"),
                    "endDate": string("可选：结束日期（YYYY-MM-DD）。"),
                }),
                &[],
            ),
        },
        ToolSpec {
            name: "stats_heatmap",
            title: "统计星期/小时热力图",
            description: "返回星期 × 小时维度的活动热力分布矩阵。",
            write: false,
            schema: object(
                json!({
                    "category": string("可选：统计类别，默认 all。"),
                    "startDate": string("可选：起始日期（YYYY-MM-DD）。"),
                    "endDate": string("可选：结束日期（YYYY-MM-DD）。"),
                }),
                &[],
            ),
        },
        ToolSpec {
            name: "stats_day_detail",
            title: "单日统计详情",
            description: "查询指定日期的活动明细。",
            write: false,
            schema: object(json!({ "date": string("日期（YYYY-MM-DD）。") }), &["date"]),
        },
        ToolSpec {
            name: "stats_ranking",
            title: "统计排行榜",
            description: "按类型查询播放/阅读/运行排行列表。",
            write: false,
            schema: object(
                json!({
                    "kind": string("排行类别。"),
                    "startDate": string("可选：起始日期（YYYY-MM-DD）。"),
                    "endDate": string("可选：结束日期（YYYY-MM-DD）。"),
                    "limit": integer("可选：最多返回条数。"),
                }),
                &["kind"],
            ),
        },
        ToolSpec {
            name: "plugin_list",
            title: "列出已安装插件",
            description: "列出应用全局已安装的插件清单及版本信息。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "plugin_discover",
            title: "探测目录中的插件",
            description: "扫描指定本地目录，发现符合清单规范的可安装插件。",
            write: false,
            schema: object(json!({ "dir": string("本地目录绝对路径。") }), &["dir"]),
        },
        ToolSpec {
            name: "plugin_state",
            title: "查询插件启用状态",
            description: "查询指定插件在当前仓库中的启用状态与授权能力。",
            write: false,
            schema: object(json!({ "pluginId": string("插件 ID。") }), &["pluginId"]),
        },
        ToolSpec {
            name: "plugin_catalog",
            title: "查询仓库插件目录",
            description: "返回当前仓库视角下全部插件的安装状态、启用状态与元数据。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "plugin_contributions",
            title: "查询插件扩展贡献",
            description: "返回当前仓库已启用插件注册的面板、节点类型、设置与命令贡献。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "plugin_versions",
            title: "查询插件历史版本",
            description: "列出指定插件在本地保存的全部可用版本号。",
            write: false,
            schema: object(json!({ "pluginId": string("插件 ID。") }), &["pluginId"]),
        },
        ToolSpec {
            name: "python_runtime_status",
            title: "Python 运行时状态",
            description: "查询随包 python-core 插件的安装、启用与启动器存在状态。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "python_runtime_selftest",
            title: "Python 运行时自检",
            description: "运行 python-core.exe --selftest 并返回解释器版本信息（停用时拒绝执行）。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "ai_config_list",
            title: "列出 AI 打标配置",
            description: "列出已保存的 AI 图像打标提供方配置。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "ai_tagging_status",
            title: "查询 AI 打标任务状态",
            description: "按 taskId 查询 AI 打标任务状态与结果。",
            write: false,
            schema: object(json!({ "taskId": string("任务 ID。") }), &["taskId"]),
        },
    ]
}

/// 写工具（`write: true`，受 `mcp.allowWrite` 约束）。
pub(super) fn write_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "stats_record_playback",
            title: "记录播放统计",
            description: "向统计库写入一条音视频播放会话记录。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("文件 ID。"),
                    "mediaType": string("媒体类型（audio / video）。"),
                    "startedAt": string("开始时间（ISO8601）。"),
                    "endedAt": string("结束时间（ISO8601）。"),
                    "durationSeconds": integer("播放时长（秒）。"),
                    "completed": boolean("是否播放完成。"),
                }),
                &[
                    "fileId",
                    "mediaType",
                    "startedAt",
                    "endedAt",
                    "durationSeconds",
                    "completed",
                ],
            ),
        },
        ToolSpec {
            name: "plugin_enable",
            title: "启用插件",
            description: "在当前仓库启用指定插件并授予指定能力集（广播 plugin.changed）。",
            write: true,
            schema: object(
                json!({
                    "pluginId": string("插件 ID。"),
                    "grants": string_array("可选：授予的能力列表，缺省空数组。"),
                }),
                &["pluginId"],
            ),
        },
        ToolSpec {
            name: "plugin_disable",
            title: "停用插件",
            description: "在当前仓库停用指定插件（广播 plugin.changed）。高危操作。",
            write: true,
            schema: object(json!({ "pluginId": string("插件 ID。") }), &["pluginId"]),
        },
        ToolSpec {
            name: "python_runtime_enable",
            title: "启用 Python 运行时",
            description: "在当前仓库启用随包 python-core 插件。",
            write: true,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "python_runtime_disable",
            title: "停用 Python 运行时",
            description: "在当前仓库停用随包 python-core 插件。高危操作。",
            write: true,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "ai_tagging_submit",
            title: "提交 AI 打标任务",
            description: "为一组文件提交 AI 自动打标任务。",
            write: true,
            schema: object(
                json!({
                    "fileIds": string_array("文件 ID 列表。"),
                    "providerConfigId": string("提供方配置 ID（来自 ai_config_list）。"),
                    "options": string("可选：附加 JSON 选项字符串。"),
                }),
                &["fileIds", "providerConfigId"],
            ),
        },
        ToolSpec {
            name: "ai_tagging_run",
            title: "执行待处理 AI 打标队列",
            description: "运行当前排队中的 AI 自动打标任务并返回执行摘要。",
            write: true,
            schema: object(json!({}), &[]),
        },
    ]
}

/// 分发执行；非本模块工具返回 `None`。
pub(super) fn call(
    app: &tauri::AppHandle,
    repo_id: String,
    name: &str,
    args: &Value,
) -> Option<Result<Result<Value, String>, RpcError>> {
    let state = app.state::<AppState>();
    let res: Result<Result<Value, String>, RpcError> = match name {
        "stats_overview" => {
            Ok(flatten(crate::commands::stats::stats_overview(repo_id, state)).and_then(to_json))
        }
        "stats_timeseries" => (|| {
            let category = req_str(args, "category")?;
            let media_types = opt_str_list(args, "mediaTypes")?;
            Ok(flatten(crate::commands::stats::stats_timeseries(
                repo_id,
                category,
                opt_str(args, "granularity").unwrap_or_else(|| "day".to_string()),
                opt_str(args, "startDate"),
                opt_str(args, "endDate"),
                media_types,
                state,
            ))
            .and_then(to_json))
        })(),
        "stats_calendar" => Ok(flatten(crate::commands::stats::stats_calendar(
            repo_id,
            opt_str(args, "category").unwrap_or_else(|| "all".to_string()),
            opt_str(args, "startDate"),
            opt_str(args, "endDate"),
            state,
        ))
        .and_then(to_json)),
        "stats_heatmap" => Ok(flatten(crate::commands::stats::stats_heatmap(
            repo_id,
            opt_str(args, "category").unwrap_or_else(|| "all".to_string()),
            opt_str(args, "startDate"),
            opt_str(args, "endDate"),
            state,
        ))
        .and_then(to_json)),
        "stats_day_detail" => (|| {
            let date = req_str(args, "date")?;
            Ok(flatten(crate::commands::stats::stats_day_detail(
                repo_id, date, state,
            ))
            .and_then(to_json))
        })(),
        "stats_ranking" => (|| {
            let kind = req_str(args, "kind")?;
            Ok(flatten(crate::commands::stats::stats_ranking(
                repo_id,
                kind,
                opt_str(args, "startDate"),
                opt_str(args, "endDate"),
                opt_i64(args, "limit"),
                state,
            ))
            .and_then(to_json))
        })(),
        "stats_record_playback" => (|| {
            let file_id = req_str(args, "fileId")?;
            let media_type = req_str(args, "mediaType")?;
            let started_at = req_str(args, "startedAt")?;
            let ended_at = req_str(args, "endedAt")?;
            let duration_seconds = req_i64(args, "durationSeconds")?;
            let completed = req_bool(args, "completed")?;
            Ok(flatten(crate::commands::stats::stats_record_playback(
                repo_id,
                file_id,
                media_type,
                started_at,
                ended_at,
                duration_seconds,
                completed,
                state,
            ))
            .and_then(to_json))
        })(),
        "plugin_list" => Ok(flatten(crate::commands::plugin::plugin_list(state)).and_then(to_json)),
        "plugin_discover" => (|| {
            let dir = req_str(args, "dir")?;
            Ok(flatten(crate::commands::plugin::plugin_discover(dir)).and_then(to_json))
        })(),
        "plugin_state" => (|| {
            let plugin_id = req_str(args, "pluginId")?;
            Ok(flatten(crate::commands::plugin_lifecycle::plugin_state(
                repo_id, plugin_id, state,
            ))
            .and_then(to_json))
        })(),
        "plugin_catalog" => Ok(flatten(crate::commands::plugin_catalog::plugin_catalog(
            repo_id, state,
        ))
        .and_then(to_json)),
        "plugin_contributions" => Ok(flatten(
            crate::commands::plugin_contributions::plugin_contributions(repo_id, state),
        )
        .and_then(to_json)),
        "plugin_versions" => (|| {
            let plugin_id = req_str(args, "pluginId")?;
            Ok(
                flatten(crate::commands::plugin::plugin_versions(plugin_id, state))
                    .and_then(to_json),
            )
        })(),
        "plugin_enable" => (|| {
            let plugin_id = req_str(args, "pluginId")?;
            let grants = opt_str_list(args, "grants")?.unwrap_or_default();
            Ok(flatten(crate::commands::plugin_lifecycle::plugin_enable(
                repo_id,
                plugin_id,
                grants,
                state,
                app.clone(),
            ))
            .and_then(to_json))
        })(),
        "plugin_disable" => (|| {
            let plugin_id = req_str(args, "pluginId")?;
            Ok(
                flatten_unit(crate::commands::plugin_lifecycle::plugin_disable(
                    repo_id,
                    plugin_id,
                    state,
                    app.clone(),
                ))
                .map(|()| json!({ "ok": true })),
            )
        })(),
        "python_runtime_status" => Ok(flatten(
            crate::commands::python_runtime::plugin_python_runtime_status(repo_id, state),
        )
        .and_then(to_json)),
        "python_runtime_selftest" => Ok(flatten(
            crate::commands::python_runtime::plugin_python_runtime_selftest(repo_id, state),
        )
        .and_then(to_json)),
        "python_runtime_enable" => Ok(flatten(crate::commands::plugin_lifecycle::plugin_enable(
            repo_id,
            hp_plugin_host::PYTHON_CORE_PLUGIN_ID.to_string(),
            vec![],
            state,
            app.clone(),
        ))
        .and_then(to_json)),
        "python_runtime_disable" => Ok(flatten_unit(
            crate::commands::plugin_lifecycle::plugin_disable(
                repo_id,
                hp_plugin_host::PYTHON_CORE_PLUGIN_ID.to_string(),
                state,
                app.clone(),
            ),
        )
        .map(|()| json!({ "ok": true }))),
        "ai_config_list" => {
            Ok(flatten(crate::commands::ai::ai_config_list(state)).and_then(to_json))
        }
        "ai_tagging_status" => (|| {
            let task_id = req_str(args, "taskId")?;
            Ok(flatten(crate::commands::ai::ai_tagging_status(task_id, state)).and_then(to_json))
        })(),
        "ai_tagging_submit" => (|| {
            let file_ids = req_str_list(args, "fileIds")?;
            let provider_config_id = req_str(args, "providerConfigId")?;
            Ok(flatten(crate::commands::ai::ai_tagging_submit(
                repo_id,
                file_ids,
                provider_config_id,
                opt_str(args, "options"),
                state,
            ))
            .and_then(to_json))
        })(),
        "ai_tagging_run" => {
            Ok(flatten(crate::commands::ai::ai_tagging_run(state)).and_then(to_json))
        }
        _ => return None,
    };
    Some(res)
}
