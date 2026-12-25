use super::*;

/// 工具名必须唯一：重名会让 `tools/call` 只能命中一个，另一个永久不可达。
#[test]
fn tool_names_are_unique() {
    let mut names: Vec<&str> = list().iter().map(|spec| spec.name).collect();
    let total = names.len();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), total, "工具名有重复");
}

/// 每个工具都必须是合法的 snake_case 方法名（MCP 客户端按名字分派）。
#[test]
fn tool_names_are_snake_case() {
    for spec in list() {
        assert!(
            spec.name
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_'),
            "工具名 {} 不是 snake_case",
            spec.name
        );
        assert!(!spec.name.is_empty());
    }
}

/// 每个工具都必须写清 title 与 description：
/// 模型靠 description 决定何时调用，空说明等于不可用。
#[test]
fn every_tool_documents_itself() {
    for spec in list() {
        assert!(!spec.title.is_empty(), "工具 {} 缺 title", spec.name);
        assert!(
            spec.description.len() >= 8,
            "工具 {} 的 description 太短（模型无法判断何时调用）",
            spec.name
        );
    }
}

/// 入参声明必须是 `type: object`，且 `required` 里的键都在 `properties` 中
/// （否则客户端会认为必填参数无法提供）。
#[test]
fn input_schemas_are_self_consistent() {
    for spec in list() {
        assert_eq!(spec.schema["type"], json!("object"), "工具 {}", spec.name);
        let properties = spec.schema["properties"]
            .as_object()
            .unwrap_or_else(|| panic!("工具 {} 缺 properties", spec.name));
        let required = spec.schema["required"]
            .as_array()
            .unwrap_or_else(|| panic!("工具 {} 缺 required", spec.name));
        for key in required {
            let key = key.as_str().expect("required 必须是字符串");
            assert!(
                properties.contains_key(key),
                "工具 {} 的必填参数 {key} 不在 properties 里",
                spec.name
            );
        }
        assert_eq!(
            spec.schema["additionalProperties"],
            json!(false),
            "工具 {} 必须关闭 additionalProperties",
            spec.name
        );
    }
}

/// 写工具必须**显式**标注（`write: true`），只读工具不许误标。
#[test]
fn write_tools_are_explicitly_flagged() {
    let write_names: Vec<&str> = list()
        .iter()
        .filter(|spec| spec.write)
        .map(|spec| spec.name)
        .collect();
    for expected in [
        "repo_open",
        "repo_close",
        "source_mount",
        "source_unmount",
        "source_relocate",
        "file_rename",
        "file_trash",
        "file_set_marks",
        "file_mark_folder",
        "file_copy",
        "file_move",
        "file_reveal",
        "tag_add",
        "tag_remove",
        "tag_delete",
        "rating_set",
        "album_add_members",
        "album_remove_members",
        "album_delete",
        "work_profile_update",
        "work_reading_record",
        "work_reveal",
        "music_play",
        "music_control",
        "program_launch",
        "program_unregister",
        "program_reveal",
        "plugin_enable",
        "plugin_disable",
        "python_runtime_enable",
        "python_runtime_disable",
        "blueprint_create",
        "blueprint_save",
        "blueprint_delete",
        "blueprint_set_default",
        "blueprint_template_install",
        "blueprint_current_layer_set",
        "blueprint_export",
        "layout_save",
        "layout_rename",
        "layout_delete",
        "layout_set_blueprints",
        "layout_set_default",
        "layout_bind_repo",
        "layout_export",
        "layout_import",
        "setting_set",
        "setting_reset",
        "player_close_session",
        "player_capture_frame",
        "player_play",
        "player_control",
        "panel_focus",
        "viewer_open",
        "book_reader_open",
        "manga_reader_open",
    ] {
        assert!(
            write_names.contains(&expected),
            "{expected} 会改数据或触发动作，必须标为写工具"
        );
    }
    for spec in list().iter().filter(|spec| !spec.write) {
        assert!(
            !spec.name.starts_with("file_trash") && spec.name != "tag_add",
            "只读工具 {} 看起来会改数据",
            spec.name
        );
    }
}

/// 蓝图工具的读写权限标记校验：6 个只读、7 个写操作。
#[test]
fn blueprint_tools_are_registered_with_correct_write_flags() {
    let specs = list();
    let find = |name: &str| {
        specs
            .iter()
            .find(|spec| spec.name == name)
            .unwrap_or_else(|| panic!("MCP 工具表缺少 {name}"))
    };
    for name in [
        "blueprint_list",
        "blueprint_get",
        "blueprint_get_default",
        "blueprint_validate",
        "blueprint_template_list",
        "blueprint_current_layer_get",
    ] {
        assert!(!find(name).write, "{name} 应为只读工具");
    }
    for name in [
        "blueprint_create",
        "blueprint_save",
        "blueprint_delete",
        "blueprint_set_default",
        "blueprint_template_install",
        "blueprint_current_layer_set",
        "blueprint_export",
    ] {
        assert!(find(name).write, "{name} 应为写工具");
    }
}

/// 布局工具的读写权限标记校验：4 个只读、8 个写操作。
#[test]
fn layout_tools_are_registered_with_correct_write_flags() {
    let specs = list();
    let find = |name: &str| {
        specs
            .iter()
            .find(|spec| spec.name == name)
            .unwrap_or_else(|| panic!("MCP 工具表缺少 {name}"))
    };
    for name in [
        "layout_list",
        "layout_get",
        "layout_get_default",
        "layout_blueprints",
    ] {
        assert!(!find(name).write, "{name} 应为只读工具");
    }
    for name in [
        "layout_save",
        "layout_set_blueprints",
        "layout_set_default",
        "layout_bind_repo",
        "layout_rename",
        "layout_delete",
        "layout_export",
        "layout_import",
    ] {
        assert!(find(name).write, "{name} 应为写工具");
    }
}

/// 播放器、音乐与实时 UI 控制工具的读写标记校验。
#[test]
fn player_music_and_ui_tools_have_correct_write_flags() {
    let specs = list();
    let find = |name: &str| {
        specs
            .iter()
            .find(|spec| spec.name == name)
            .unwrap_or_else(|| panic!("MCP 工具表缺少 {name}"))
    };
    for name in [
        "player_probe_tracks",
        "player_open_session",
        "player_load_subtitle",
        "player_media",
        "music_favorites",
        "music_meta_batch",
        "music_cover",
    ] {
        assert!(!find(name).write, "{name} 应为只读工具");
    }
    for name in [
        "player_close_session",
        "player_capture_frame",
        "player_play",
        "player_control",
        "music_set_favorite",
        "music_set_favorites_batch",
        "music_set_cover",
        "music_clear_cover",
        "music_play",
        "music_control",
        "panel_focus",
        "viewer_open",
        "book_reader_open",
        "manga_reader_open",
    ] {
        assert!(find(name).write, "{name} 应为写工具");
    }
}

/// 作品/漫画工具的读写标记校验。
#[test]
fn work_tools_have_correct_write_flags() {
    let specs = list();
    let find = |name: &str| {
        specs
            .iter()
            .find(|spec| spec.name == name)
            .unwrap_or_else(|| panic!("MCP 工具表缺少 {name}"))
    };
    for name in [
        "manga_list",
        "manga_meta",
        "manga_pages",
        "manga_cover",
        "work_profile_get",
        "work_reading_sessions",
        "work_reading_stats_batch",
        "work_related",
    ] {
        assert!(!find(name).write, "{name} 应为只读工具");
    }
    for name in [
        "manga_set_cover",
        "manga_clear_cover",
        "manga_set_cover_from_page",
        "work_profile_update",
        "work_reading_record",
        "work_reveal",
    ] {
        assert!(find(name).write, "{name} 应为写工具");
    }
}

/// 蓝图 JSON 入参同时兼容字符串与对象两种形态。
#[test]
fn blueprint_json_arg_accepts_string_and_object() {
    use super::super::blueprint_tools::{opt_json_str, req_json_str};

    let s = req_json_str(
        &json!({ "blueprintJson": "{\"nodes\":[]}" }),
        "blueprintJson",
    )
    .expect("字符串应通过");
    assert_eq!(s, "{\"nodes\":[]}");

    let obj = req_json_str(
        &json!({ "blueprintJson": { "nodes": [] } }),
        "blueprintJson",
    )
    .expect("对象应自动序列化");
    assert_eq!(obj, "{\"nodes\":[]}");

    assert!(
        req_json_str(&json!({ "blueprintJson": 123 }), "blueprintJson").is_err(),
        "非字符串/对象应报错"
    );
    assert_eq!(
        opt_json_str(&json!({}), "blueprintJson").expect("缺省应为 None"),
        None
    );
    assert_eq!(
        opt_json_str(&json!({ "blueprintJson": "  " }), "blueprintJson")
            .expect("空白串应视为 None"),
        None
    );
}

/// `opt_str_keep_empty` 必须保留显式空串以支持清空语义，`req_bool` 与 `req_str_list` 严格校验。
#[test]
fn strict_arg_helpers_behave_as_expected() {
    assert_eq!(
        opt_str_keep_empty(&json!({ "description": "" }), "description"),
        Some(String::new())
    );
    assert_eq!(opt_str_keep_empty(&json!({}), "description"), None);
    assert_eq!(
        opt_str_keep_empty(&json!({ "description": null }), "description"),
        None
    );

    assert_eq!(
        req_bool(&json!({ "enabled": true }), "enabled").ok(),
        Some(true)
    );
    assert!(req_bool(&json!({}), "enabled").is_err());
    assert!(req_bool(&json!({ "enabled": "true" }), "enabled").is_err());

    assert_eq!(
        req_str_list(&json!({ "items": ["a", "b"] }), "items").ok(),
        Some(vec!["a".to_string(), "b".to_string()])
    );
    assert!(req_str_list(&json!({ "items": ["a", 1] }), "items").is_err());
}

/// `repo_current` 必须是无参工具。
#[test]
fn repo_current_takes_no_arguments() {
    let spec = list()
        .into_iter()
        .find(|spec| spec.name == "repo_current")
        .expect("必须有 repo_current");
    assert_eq!(spec.schema["required"], json!([]));
    assert_eq!(spec.schema["properties"], json!({}));
}

/// `file_query` 的媒体类型枚举必须覆盖全部 8 种 `MediaType`。
#[test]
fn file_query_media_types_match_the_domain_enum() {
    let spec = list()
        .into_iter()
        .find(|spec| spec.name == "file_query")
        .expect("必须有 file_query");
    let enum_values = spec.schema["properties"]["mediaTypes"]["items"]["enum"]
        .as_array()
        .expect("mediaTypes 必须有 enum");
    let actual: Vec<&str> = enum_values.iter().filter_map(Value::as_str).collect();
    assert_eq!(
        actual,
        vec![
            "image", "video", "audio", "text", "pdf", "program", "archive", "folder"
        ]
    );
}

/// 工具执行结果统一包成 MCP 的 `content` 形状，失败标 `isError`。
#[test]
fn results_use_the_mcp_content_shape() {
    let ok = ok_result(&json!({"a": 1}));
    assert_eq!(ok["isError"], json!(false));
    assert_eq!(ok["content"][0]["type"], json!("text"));
    assert!(ok["content"][0]["text"].as_str().unwrap().contains("\"a\""));

    let err = err_result("出错了");
    assert_eq!(err["isError"], json!(true));
    assert_eq!(err["content"][0]["text"], json!("出错了"));
}

/// `file_color_tools::query_filter` 形状校验。
#[test]
fn query_filter_validates_shape() {
    use super::super::file_color_tools::query_filter;

    assert!(query_filter(&json!({})).expect("空对象应合法").is_none());
    assert!(
        query_filter(&json!({"mediaTypes": null}))
            .expect("null 视为未提供")
            .is_none()
    );
    assert!(
        query_filter(&json!({"mediaTypes": ["image", "program"]}))
            .expect("应可构造")
            .is_some()
    );
    for bad in [
        json!({"mediaTypes": "image"}),
        json!({"mediaTypes": [1, 2]}),
    ] {
        match query_filter(&bad) {
            Err(err) => assert!(err.contains("查询条件不合法"), "错误串应说明原因: {err}"),
            Ok(_) => panic!("形状不对的条件必须被拒绝: {bad}"),
        }
    }
}
