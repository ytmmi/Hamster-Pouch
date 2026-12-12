//! WebView2 外部文件拖入路径解析桥接（Windows）。
//!
//! 本应用在 `tauri.conf.json` 中保持 `"dragDropEnabled": false` 以确保 Dockview 标签与
//! 面板内 HTML5 DnD（`application/x-hp-files`）正常工作；当用户从 Windows 资源管理器
//! 拖入文件时，前端收到 `DataTransfer.files` 后通过
//! `window.chrome.webview.postMessageWithAdditionalObjects` 把 `File` 对象发给宿主，
//! 本模块从 WebView2 的 `ICoreWebView2WebMessageReceivedEventArgs2::AdditionalObjects()`
//! 取出 `ICoreWebView2File::Path()`，再通过 `program.drop.resolved` 事件回传真实本地路径。

use crate::commands::shared::EmitHp;

#[cfg(windows)]
unsafe fn take_pwstr(pwstr: windows::core::PWSTR) -> String {
    if pwstr.is_null() {
        return String::new();
    }
    let s = unsafe { pwstr.to_string() }.unwrap_or_default();
    unsafe { windows::Win32::System::Com::CoTaskMemFree(Some(pwstr.0 as _)) };
    s
}

#[cfg(windows)]
pub(crate) fn attach(window: &tauri::WebviewWindow, app_handle: tauri::AppHandle) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
    };
    use webview2_com::WebMessageReceivedEventHandler;
    use windows::core::{Interface, PWSTR};

    let _ = window.with_webview(move |platform_webview| {
        let controller = platform_webview.controller();
        let Ok(webview) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };
        let mut token: i64 = 0;
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut json_pwstr = PWSTR::null();
            if unsafe { args.WebMessageAsJson(&mut json_pwstr) }.is_err() {
                return Ok(());
            }
            let json_text = unsafe { take_pwstr(json_pwstr) };
            let Ok(val) = serde_json::from_str::<serde_json::Value>(&json_text) else {
                return Ok(());
            };
            if val.get("hpExternalFileDrop").and_then(|v| v.as_bool()) != Some(true) {
                return Ok(());
            }
            let Some(request_id) = val
                .get("requestId")
                .and_then(|v| v.as_str())
                .map(str::to_string)
            else {
                return Ok(());
            };

            let mut paths = Vec::new();
            if let Ok(args2) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>()
                && let Ok(objects) = unsafe { args2.AdditionalObjects() }
            {
                let mut count = 0u32;
                if unsafe { objects.Count(&mut count) }.is_ok() {
                    for i in 0..count {
                        if let Ok(obj) = unsafe { objects.GetValueAtIndex(i) }
                            && let Ok(file) = obj.cast::<ICoreWebView2File>()
                        {
                            let mut path_pwstr = PWSTR::null();
                            if unsafe { file.Path(&mut path_pwstr) }.is_ok() {
                                let p = unsafe { take_pwstr(path_pwstr) };
                                if !p.trim().is_empty() {
                                    paths.push(p);
                                }
                            }
                        }
                    }
                }
            }

            app_handle.emit_hp(
                "program.drop.resolved",
                hp_dto::ProgramDropResolvedPayload { request_id, paths },
            );
            Ok(())
        }));
        let _ = unsafe { webview.add_WebMessageReceived(&handler, &mut token) };
    });
}

#[cfg(not(windows))]
pub(crate) fn attach(_window: &tauri::WebviewWindow, _app_handle: tauri::AppHandle) {}
