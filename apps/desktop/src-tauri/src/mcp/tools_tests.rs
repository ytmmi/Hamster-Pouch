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
///
/// 这条断言盯的是安全边界：漏标一个写工具 = 用户没开写操作也能改数据。
#[test]
fn write_tools_are_explicitly_flagged() {
    let write_names: Vec<&str> = list()
        .iter()
        .filter(|spec| spec.write)
        .map(|spec| spec.name)
        .collect();
    // 这些工具会改数据，必须全部在写档里。
    for expected in [
        "file_rename",
        "file_trash",
        "file_set_marks",
        "file_copy",
        "file_move",
        "tag_add",
        "tag_remove",
        "rating_set",
        "album_add_members",
        "album_remove_members",
        "python_runtime_enable",
        "python_runtime_disable",
        "blueprint_create",
        "blueprint_save",
        "blueprint_delete",
        "blueprint_set_default",
        "blueprint_template_install",
        "blueprint_current_layer_set",
        "layout_save",
        "layout_set_blueprints",
        "layout_set_default",
        "layout_bind_repo",
        "setting_set",
        "setting_reset",
        "player_close_session",
        "player_capture_frame",
        "player_play",
        "player_control",
    ] {
        assert!(
            write_names.contains(&expected),
            "{expected} 会改数据，必须标为写工具"
        );
    }
    // 反过来：只读工具不得出现在写档里。
    for spec in list().iter().filter(|spec| !spec.write) {
        assert!(
            !spec.name.starts_with("file_trash") && spec.name != "tag_add",
            "只读工具 {} 看起来会改数据",
            spec.name
        );
    }
}

/// Python 运行时的四个工具（issues/0040）：状态 / 自检只读，启用 / 停用是写操作。
/// 这条断言钉住 MCP 工具表确实暴露了 py 运行时，且写边界没标错。
#[test]
fn python_runtime_tools_are_registered_with_correct_write_flags() {
    let specs = list();
    let find = |name: &str| {
        specs
            .iter()
            .find(|spec| spec.name == name)
            .unwrap_or_else(|| panic!("MCP 工具表缺少 {name}"))
    };
    assert!(!find("python_runtime_status").write);
    assert!(!find("python_runtime_selftest").write);
    assert!(find("python_runtime_enable").write);
    assert!(find("python_runtime_disable").write);
}

/// 蓝图工具的读写权限标记校验：6 个只读、6 个写操作。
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
        "setting_set",
        "setting_reset",
        "player_close_session",
        "player_capture_frame",
        "player_play",
        "player_control",
    ] {
        assert!(find(name).write, "{name} 应为写工具");
    }
}

/// 布局工具的读写权限标记校验：4 个只读、4 个写操作。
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
    ] {
        assert!(find(name).write, "{name} 应为写工具");
    }
}

/// 播放器与设置工具的读写权限标记校验：3 个只读、6 个写操作。
#[test]
fn player_tools_are_registered_with_correct_write_flags() {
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
    ] {
        assert!(!find(name).write, "{name} 应为只读工具");
    }
    for name in [
        "setting_set",
        "setting_reset",
        "player_close_session",
        "player_capture_frame",
        "player_play",
        "player_control",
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

/// `repo_current` 必须是无参工具（模型第一步就要调它，不该先问参数）。
#[test]
fn repo_current_takes_no_arguments() {
    let spec = list()
        .into_iter()
        .find(|spec| spec.name == "repo_current")
        .expect("必须有 repo_current");
    assert_eq!(spec.schema["required"], json!([]));
    assert_eq!(spec.schema["properties"], json!({}));
}

/// `file_query` 的媒体类型枚举必须与 `MediaType::as_str` 的五个值一致
/// （多一个或少一个都会让模型给出无法执行的条件）。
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
    assert_eq!(actual, vec!["image", "video", "audio", "text", "pdf"]);
}

/// 数组参数助手与 `str_vec` 的配合：非字符串项被丢弃，不 panic。
#[test]
fn str_vec_drops_non_strings() {
    let items = vec![json!("a"), json!(1), json!("b"), json!(null)];
    assert_eq!(str_vec(&items), vec!["a".to_string(), "b".to_string()]);
    assert!(str_vec(&[]).is_empty());
}

/// 工具执行结果统一包成 MCP 的 `content` 形状，失败标 `isError`
/// （业务失败不是协议错误：模型要能看到原因并继续）。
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

/// 空过滤条件 → `None`（不筛），不是"筛出空集"。
#[test]
fn empty_query_filter_means_no_filter() {
    assert!(query_filter(&json!({})).expect("空对象应合法").is_none());
    assert!(
        query_filter(&json!({"mediaTypes": null}))
            .expect("null 视为未提供")
            .is_none()
    );
    // 只有未知键（一个都不是过滤条件）同样等于不筛。
    assert!(
        query_filter(&json!({"unknown": 1}))
            .expect("未知键应被忽略")
            .is_none()
    );
    // 有真条件时必须给出过滤体，否则会把整库当成筛选结果返回。
    assert!(
        query_filter(&json!({"mediaTypes": ["image"]}))
            .expect("应可构造")
            .is_some()
    );
    assert!(
        query_filter(&json!({"dirPrefix": "a/b"}))
            .expect("应可构造")
            .is_some()
    );
}

/// 条件形状不对（媒体类型不是字符串数组）必须报错，不能静默降级成"不筛"。
#[test]
fn malformed_query_filter_is_rejected() {
    // 用 match 而非 expect_err：`FileQueryFilterArgs` 没实现 Debug，
    // 而这里要断言的是"它被拒绝"，不是它的内容。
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
