//! 相册与标签 MCP 工具集。

use serde_json::{Value, json};
use tauri::Manager;

use super::jsonrpc::RpcError;
use super::tools::{
    ToolSpec, block_on_async, boolean, flatten, flatten_unit, integer, object, opt_bool, opt_i64,
    opt_str, opt_str_list, opt_u32, req_str, req_str_list, string, string_array, to_json,
};
use crate::AppState;

/// 只读工具（`write: false`）。
pub(super) fn read_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "album_list",
            title: "列出相册",
            description: "列出当前仓库的全部相册（含 ID、名称、类型、父相册、媒体类型与同步规则）。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "album_members",
            title: "列出相册成员",
            description: "游标分页查询指定相册中的文件成员列表。",
            write: false,
            schema: object(
                json!({
                    "albumId": string("相册 ID。"),
                    "cursor": string("上一页返回的 nextCursor。"),
                    "limit": integer("页大小，缺省 200，上限 1000。"),
                }),
                &["albumId"],
            ),
        },
        ToolSpec {
            name: "tag_list",
            title: "列出标签",
            description: "列出当前仓库的全部标签及基础计数。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "tag_tree",
            title: "标签层级树",
            description: "返回当前仓库带父子层级结构的标签树。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "file_tags",
            title: "查询文件标签",
            description: "返回指定文件上的全部标签（人工 + 自动）。",
            write: false,
            schema: object(json!({ "fileId": string("文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "tag_file_with_parents",
            title: "查询对象标签及父级",
            description: "返回对象上的全部标签（人工 + 自动）及各自的层级父标签名，用于父子标签分组展示。",
            write: false,
            schema: object(
                json!({ "fileId": string("对象文件或目录行 ID。") }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "tag_relation_list",
            title: "列出标签关系",
            description: "列出当前仓库中的全部标签关系记录。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "tag_relation_parents",
            title: "查询标签父级",
            description: "返回指定标签的直接父标签列表。",
            write: false,
            schema: object(json!({ "tagId": string("标签 ID。") }), &["tagId"]),
        },
        ToolSpec {
            name: "tag_relation_children",
            title: "查询标签子级",
            description: "返回指定标签的直接子标签列表。",
            write: false,
            schema: object(json!({ "tagId": string("标签 ID。") }), &["tagId"]),
        },
        ToolSpec {
            name: "tag_dict_suggest",
            title: "标签词典联想",
            description: "按关键字查询内置/本地标签词典，返回概念候选。",
            write: false,
            schema: object(
                json!({
                    "query": string("检索词。"),
                    "limit": integer("可选：最多返回条数。"),
                }),
                &["query"],
            ),
        },
        ToolSpec {
            name: "taglib_status",
            title: "标签词典库状态",
            description: "查询本地标签词典库的安装与加载状态。",
            write: false,
            schema: object(json!({}), &[]),
        },
    ]
}

/// 写工具（`write: true`，受 `mcp.allowWrite` 约束）。
pub(super) fn write_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "album_create",
            title: "新建相册",
            description: "新建固定、动态或同步相册。",
            write: true,
            schema: object(
                json!({
                    "name": string("相册名称。"),
                    "kind": string("相册类型（如 fixed / dynamic / sync）。"),
                    "mediaType": string("可选：限定媒体类型。"),
                    "parentAlbumId": string("可选：父相册 ID。"),
                    "sourceId": string("可选：绑定媒体源 ID。"),
                    "syncMode": string("可选：同步模式。"),
                    "includeSubsources": boolean("可选：是否包含子源。"),
                    "filterJson": string("可选：动态筛选规则 JSON。"),
                    "fileIds": string_array("可选：初始成员文件 ID 列表。"),
                }),
                &["name", "kind"],
            ),
        },
        ToolSpec {
            name: "album_create_snapshot",
            title: "新建快照相册",
            description: "按媒体源与相对路径生成固定快照相册。",
            write: true,
            schema: object(
                json!({
                    "name": string("相册名称。"),
                    "sourceId": string("媒体源 ID。"),
                    "mediaType": string("可选：限定媒体类型。"),
                    "parentAlbumId": string("可选：父相册 ID。"),
                    "relativePath": string("可选：子目录相对路径。"),
                    "includeSubsources": boolean("可选：是否包含子源。"),
                }),
                &["name", "sourceId"],
            ),
        },
        ToolSpec {
            name: "album_create_sync",
            title: "新建同步相册",
            description: "创建绑定媒体源目录的自动同步相册。",
            write: true,
            schema: object(
                json!({
                    "name": string("相册名称。"),
                    "sourceId": string("媒体源 ID。"),
                    "mediaType": string("可选：限定媒体类型。"),
                    "parentAlbumId": string("可选：父相册 ID。"),
                    "relativePath": string("可选：子目录相对路径。"),
                }),
                &["name", "sourceId"],
            ),
        },
        ToolSpec {
            name: "album_rename",
            title: "重命名相册",
            description: "修改指定相册的名称。",
            write: true,
            schema: object(
                json!({
                    "albumId": string("相册 ID。"),
                    "name": string("新相册名称。"),
                }),
                &["albumId", "name"],
            ),
        },
        ToolSpec {
            name: "album_delete",
            title: "删除相册",
            description: "删除指定相册（不删除磁盘文件）。高危操作。",
            write: true,
            schema: object(json!({ "albumId": string("相册 ID。") }), &["albumId"]),
        },
        ToolSpec {
            name: "album_move",
            title: "移动或排序相册",
            description: "调整相册的父相册或同级排序位置。",
            write: true,
            schema: object(
                json!({
                    "albumId": string("相册 ID。"),
                    "parentAlbumId": string("可选：新的父相册 ID，缺省置顶层。"),
                    "beforeAlbumId": string("可选：插入到该兄弟相册之前。"),
                }),
                &["albumId"],
            ),
        },
        ToolSpec {
            name: "album_set_media_type",
            title: "设置相册媒体类型",
            description: "设置或清空相册绑定的媒体类型限制。",
            write: true,
            schema: object(
                json!({
                    "albumId": string("相册 ID。"),
                    "mediaType": string("可选：媒体类型；缺省表示不限。"),
                }),
                &["albumId"],
            ),
        },
        ToolSpec {
            name: "album_add_members",
            title: "向相册添加成员",
            description: "批量将文件加入指定相册。",
            write: true,
            schema: object(
                json!({
                    "albumId": string("相册 ID。"),
                    "fileIds": string_array("文件 ID 列表。"),
                }),
                &["albumId", "fileIds"],
            ),
        },
        ToolSpec {
            name: "album_remove_members",
            title: "从相册移除成员",
            description: "批量将文件从指定相册移出（不删磁盘文件）。",
            write: true,
            schema: object(
                json!({
                    "albumId": string("相册 ID。"),
                    "fileIds": string_array("文件 ID 列表。"),
                }),
                &["albumId", "fileIds"],
            ),
        },
        ToolSpec {
            name: "album_sync",
            title: "执行同步相册",
            description: "立即触发同步相册与源目录的对账更新。",
            write: true,
            schema: object(json!({ "albumId": string("相册 ID。") }), &["albumId"]),
        },
        ToolSpec {
            name: "album_unsync",
            title: "解除相册同步绑定",
            description: "将同步相册转为普通固定相册，保留当前成员。",
            write: true,
            schema: object(json!({ "albumId": string("相册 ID。") }), &["albumId"]),
        },
        ToolSpec {
            name: "tag_add",
            title: "添加标签",
            description: "为一组文件添加指定名称的标签（不存在则自动创建）。",
            write: true,
            schema: object(
                json!({
                    "fileIds": string_array("文件 ID 列表。"),
                    "tagName": string("标签名。"),
                }),
                &["fileIds", "tagName"],
            ),
        },
        ToolSpec {
            name: "tag_remove",
            title: "移除标签",
            description: "从一组文件上移除指定名称的标签。",
            write: true,
            schema: object(
                json!({
                    "fileIds": string_array("文件 ID 列表。"),
                    "tagName": string("标签名。"),
                }),
                &["fileIds", "tagName"],
            ),
        },
        ToolSpec {
            name: "tag_add_parent_child",
            title: "添加父子标签",
            description: "为对象添加「父：子1 子2」父子标签，自动创建父/子标签并建立层级关系。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("对象文件或目录行 ID。"),
                    "parentName": string("父标签名，例如 \"作者\"。"),
                    "childNames": string_array("子标签名列表，支持多个。"),
                }),
                &["fileId", "parentName", "childNames"],
            ),
        },
        ToolSpec {
            name: "tag_create_root",
            title: "新建根标签",
            description: "在当前仓库创建顶层根标签。",
            write: true,
            schema: object(json!({ "name": string("标签名。") }), &["name"]),
        },
        ToolSpec {
            name: "tag_create_child",
            title: "新建子标签",
            description: "在指定父标签下创建子标签。",
            write: true,
            schema: object(
                json!({
                    "parentTagId": string("父标签 ID。"),
                    "name": string("子标签名。"),
                }),
                &["parentTagId", "name"],
            ),
        },
        ToolSpec {
            name: "tag_create_sibling",
            title: "新建同级标签",
            description: "在参考标签旁边创建同级标签。",
            write: true,
            schema: object(
                json!({
                    "refTagId": string("参考标签 ID。"),
                    "name": string("新标签名。"),
                }),
                &["refTagId", "name"],
            ),
        },
        ToolSpec {
            name: "tag_rename",
            title: "重命名标签",
            description: "修改指定标签的名称。",
            write: true,
            schema: object(
                json!({
                    "tagId": string("标签 ID。"),
                    "name": string("新标签名。"),
                }),
                &["tagId", "name"],
            ),
        },
        ToolSpec {
            name: "tag_move",
            title: "移动标签层级",
            description: "将指定标签移动到新的父标签下（省略 newParentId 表示提升为根标签）。",
            write: true,
            schema: object(
                json!({
                    "tagId": string("标签 ID。"),
                    "newParentId": string("可选：新父标签 ID。"),
                }),
                &["tagId"],
            ),
        },
        ToolSpec {
            name: "tag_detach",
            title: "脱离父标签",
            description: "解除指定标签与其父标签的层级关系（变为根标签）。",
            write: true,
            schema: object(json!({ "tagId": string("标签 ID。") }), &["tagId"]),
        },
        ToolSpec {
            name: "tag_delete",
            title: "删除标签",
            description: "删除指定标签及其关联关系。高危操作。",
            write: true,
            schema: object(json!({ "tagId": string("标签 ID。") }), &["tagId"]),
        },
        ToolSpec {
            name: "tag_relation_add",
            title: "添加标签关系",
            description: "在两个标签之间建立自定义关系（如 parent / alias / related）。",
            write: true,
            schema: object(
                json!({
                    "fromTagId": string("起始标签 ID。"),
                    "toTagId": string("目标标签 ID。"),
                    "relationKind": string("关系类型。"),
                }),
                &["fromTagId", "toTagId", "relationKind"],
            ),
        },
        ToolSpec {
            name: "tag_relation_remove",
            title: "删除标签关系",
            description: "按 relationId 移除一条标签关系。",
            write: true,
            schema: object(
                json!({ "relationId": string("关系 ID。") }),
                &["relationId"],
            ),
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
        "album_list" => {
            Ok(flatten(crate::commands::album::album_list(repo_id, state)).and_then(to_json))
        }
        "album_members" => (|| {
            let album_id = req_str(args, "albumId")?;
            Ok(flatten(crate::commands::album::album_members(
                repo_id,
                album_id,
                opt_str(args, "cursor"),
                Some(opt_i64(args, "limit").unwrap_or(200).clamp(1, 1000)),
                state,
            ))
            .and_then(to_json))
        })(),
        "tag_list" => Ok(flatten(crate::commands::tag::tag_list(repo_id, state)).and_then(to_json)),
        "tag_tree" => Ok(flatten(crate::commands::tag::tag_tree(repo_id, state)).and_then(to_json)),
        "file_tags" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(
                flatten(crate::commands::tag::tag_for_file(repo_id, file_id, state))
                    .and_then(to_json),
            )
        })(),
        "tag_file_with_parents" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(flatten(crate::commands::tag::tag_file_with_parents(
                repo_id, file_id, state,
            ))
            .and_then(to_json))
        })(),
        "tag_relation_list" => {
            Ok(flatten(crate::commands::tag::tag_relation_list(repo_id, state)).and_then(to_json))
        }
        "tag_relation_parents" => (|| {
            let tag_id = req_str(args, "tagId")?;
            Ok(
                flatten(crate::commands::tag::tag_relation_parents(tag_id, state))
                    .and_then(to_json),
            )
        })(),
        "tag_relation_children" => (|| {
            let tag_id = req_str(args, "tagId")?;
            Ok(
                flatten(crate::commands::tag::tag_relation_children(tag_id, state))
                    .and_then(to_json),
            )
        })(),
        "tag_dict_suggest" => (|| {
            let query = req_str(args, "query")?;
            Ok(flatten(crate::commands::tagdict::tag_dict_suggest(
                query,
                opt_u32(args, "limit"),
                state,
            ))
            .and_then(to_json))
        })(),
        "taglib_status" => {
            Ok(flatten(crate::commands::tagdict::taglib_status(state)).and_then(to_json))
        }
        "album_create" => (|| {
            let album_name = req_str(args, "name")?;
            let kind = req_str(args, "kind")?;
            let file_ids = opt_str_list(args, "fileIds")?;
            Ok(flatten(crate::commands::album::album_create(
                repo_id,
                album_name,
                kind,
                opt_str(args, "mediaType"),
                opt_str(args, "parentAlbumId"),
                opt_str(args, "sourceId"),
                opt_str(args, "syncMode"),
                opt_bool(args, "includeSubsources"),
                opt_str(args, "filterJson"),
                file_ids,
                state,
            ))
            .and_then(to_json))
        })(),
        "album_create_snapshot" => (|| {
            let album_name = req_str(args, "name")?;
            let source_id = req_str(args, "sourceId")?;
            Ok(flatten(crate::commands::album::album_create_snapshot(
                repo_id,
                album_name,
                opt_str(args, "mediaType"),
                opt_str(args, "parentAlbumId"),
                source_id,
                opt_str(args, "relativePath"),
                opt_bool(args, "includeSubsources"),
                state,
            ))
            .and_then(to_json))
        })(),
        "album_create_sync" => (|| {
            let album_name = req_str(args, "name")?;
            let source_id = req_str(args, "sourceId")?;
            Ok(flatten(crate::commands::album::album_create_sync(
                repo_id,
                album_name,
                opt_str(args, "mediaType"),
                opt_str(args, "parentAlbumId"),
                source_id,
                opt_str(args, "relativePath"),
                state,
            ))
            .and_then(to_json))
        })(),
        "album_rename" => (|| {
            let album_id = req_str(args, "albumId")?;
            let new_name = req_str(args, "name")?;
            Ok(flatten_unit(crate::commands::album::album_rename(
                repo_id, album_id, new_name, state,
            ))
            .map(|()| json!({ "ok": true })))
        })(),
        "album_delete" => (|| {
            let album_id = req_str(args, "albumId")?;
            Ok(flatten_unit(crate::commands::album::album_delete(
                repo_id, album_id, state,
            ))
            .map(|()| json!({ "ok": true })))
        })(),
        "album_move" => (|| {
            let album_id = req_str(args, "albumId")?;
            Ok(flatten(crate::commands::album::album_move(
                repo_id,
                album_id,
                opt_str(args, "parentAlbumId"),
                opt_str(args, "beforeAlbumId"),
                state,
            ))
            .and_then(to_json))
        })(),
        "album_set_media_type" => (|| {
            let album_id = req_str(args, "albumId")?;
            Ok(flatten(crate::commands::album::album_set_media_type(
                repo_id,
                album_id,
                opt_str(args, "mediaType"),
                state,
            ))
            .and_then(to_json))
        })(),
        "album_add_members" => (|| {
            let album_id = req_str(args, "albumId")?;
            let file_ids = req_str_list(args, "fileIds")?;
            Ok(flatten(crate::commands::album::album_add_member(
                repo_id, album_id, file_ids, state,
            ))
            .and_then(to_json))
        })(),
        "album_remove_members" => (|| {
            let album_id = req_str(args, "albumId")?;
            let file_ids = req_str_list(args, "fileIds")?;
            Ok(flatten(crate::commands::album::album_remove_member(
                repo_id, album_id, file_ids, state,
            ))
            .and_then(to_json))
        })(),
        "album_sync" => (|| {
            let album_id = req_str(args, "albumId")?;
            Ok(block_on_async(crate::commands::album::album_sync(
                repo_id,
                album_id,
                state,
                app.clone(),
            )))
        })(),
        "album_unsync" => (|| {
            let album_id = req_str(args, "albumId")?;
            Ok(flatten(crate::commands::album::album_unsync(
                repo_id, album_id, state,
            ))
            .and_then(to_json))
        })(),
        "tag_add" => (|| {
            let file_ids = req_str_list(args, "fileIds")?;
            let tag_name = req_str(args, "tagName")?;
            Ok(flatten_unit(crate::commands::tag::tag_add(
                repo_id, file_ids, tag_name, state,
            ))
            .map(|()| json!({ "ok": true })))
        })(),
        "tag_remove" => (|| {
            let file_ids = req_str_list(args, "fileIds")?;
            let tag_name = req_str(args, "tagName")?;
            Ok(flatten_unit(crate::commands::tag::tag_remove(
                repo_id, file_ids, tag_name, state,
            ))
            .map(|()| json!({ "ok": true })))
        })(),
        "tag_add_parent_child" => (|| {
            let file_id = req_str(args, "fileId")?;
            let parent_name = req_str(args, "parentName")?;
            let child_names = req_str_list(args, "childNames")?;
            Ok(flatten(crate::commands::tag::tag_add_parent_child(
                repo_id,
                file_id,
                parent_name,
                child_names,
                state,
            ))
            .and_then(to_json))
        })(),
        "tag_create_root" => (|| {
            let tag_name = req_str(args, "name")?;
            Ok(flatten(crate::commands::tag::tag_create_root(
                repo_id, tag_name, state,
            ))
            .and_then(to_json))
        })(),
        "tag_create_child" => (|| {
            let parent_tag_id = req_str(args, "parentTagId")?;
            let tag_name = req_str(args, "name")?;
            Ok(flatten(crate::commands::tag::tag_create_child(
                repo_id,
                parent_tag_id,
                tag_name,
                state,
            ))
            .and_then(to_json))
        })(),
        "tag_create_sibling" => (|| {
            let ref_tag_id = req_str(args, "refTagId")?;
            let tag_name = req_str(args, "name")?;
            Ok(flatten(crate::commands::tag::tag_create_sibling(
                repo_id, ref_tag_id, tag_name, state,
            ))
            .and_then(to_json))
        })(),
        "tag_rename" => (|| {
            let tag_id = req_str(args, "tagId")?;
            let new_name = req_str(args, "name")?;
            Ok(
                flatten_unit(crate::commands::tag::tag_rename(tag_id, new_name, state))
                    .map(|()| json!({ "ok": true })),
            )
        })(),
        "tag_move" => (|| {
            let tag_id = req_str(args, "tagId")?;
            Ok(flatten_unit(crate::commands::tag::tag_move(
                tag_id,
                opt_str(args, "newParentId"),
                state,
            ))
            .map(|()| json!({ "ok": true })))
        })(),
        "tag_detach" => (|| {
            let tag_id = req_str(args, "tagId")?;
            Ok(
                flatten_unit(crate::commands::tag::tag_detach(tag_id, state))
                    .map(|()| json!({ "ok": true })),
            )
        })(),
        "tag_delete" => (|| {
            let tag_id = req_str(args, "tagId")?;
            Ok(
                flatten_unit(crate::commands::tag::tag_delete(tag_id, state))
                    .map(|()| json!({ "ok": true })),
            )
        })(),
        "tag_relation_add" => (|| {
            let from_tag_id = req_str(args, "fromTagId")?;
            let to_tag_id = req_str(args, "toTagId")?;
            let relation_kind = req_str(args, "relationKind")?;
            Ok(flatten(crate::commands::tag::tag_relation_add(
                repo_id,
                from_tag_id,
                to_tag_id,
                relation_kind,
                state,
            ))
            .and_then(to_json))
        })(),
        "tag_relation_remove" => (|| {
            let relation_id = req_str(args, "relationId")?;
            Ok(flatten_unit(crate::commands::tag::tag_relation_remove(
                relation_id,
                state,
            ))
            .map(|()| json!({ "ok": true })))
        })(),
        _ => return None,
    };
    Some(res)
}
