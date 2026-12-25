//! 启动期 WebView2 GPU 偏好注入（默认独显优先，核显自动回退）。
//!
//! 在 Windows 双显卡（如 Intel Iris Xe + NVIDIA RTX 4060）环境下，WebView2 GPU 子进程
//! 在 `CoreWebView2Environment` 创建时一次性绑定适配器，运行期无法在同一个进程内热切显卡。
//! 因此在 `main()` 最早期（早于 `tauri::Builder::default()` 与任何子线程）只读预读
//! `ui.gpuPreference`，并安全地向 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 拼接对应标志；
//! 纯核显或独显不可用时 Chromium / DXGI 会自动回退核显。

use hp_global::GlobalDb;

const SETTING_KEY_GPU_PREFERENCE: &str = "ui.gpuPreference";
const FLAG_HIGH_PERFORMANCE: &str = "--force_high_performance_gpu";
const FLAG_LOW_POWER: &str = "--force_low_power_gpu";

/// 与 `packages/config/src/settings.ts` 中 `GPU_PREFERENCES` 对齐的启动期偏好。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum GpuPreference {
    HighPerformance,
    System,
    LowPower,
}

pub(crate) fn parse_gpu_preference(raw: Option<&str>) -> GpuPreference {
    match raw.map(str::trim) {
        Some("system") => GpuPreference::System,
        Some("low_power") => GpuPreference::LowPower,
        Some("high_performance") => GpuPreference::HighPerformance,
        _ => GpuPreference::HighPerformance,
    }
}

pub(crate) fn flag_for_preference(pref: GpuPreference) -> Option<&'static str> {
    match pref {
        GpuPreference::HighPerformance => Some(FLAG_HIGH_PERFORMANCE),
        GpuPreference::LowPower => Some(FLAG_LOW_POWER),
        GpuPreference::System => None,
    }
}

/// 合并已有 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 与 GPU 偏好标志。
///
/// - 保留已有参数（绝不覆盖 `--remote-debugging-port=...` 等调试参数）；
/// - 若已有参数已显式包含任一 GPU 强制标志，尊重外部覆写并返回 `None`；
/// - `System` 不追加任何标志，返回 `None`。
pub(crate) fn merge_browser_args(existing: Option<&str>, pref: GpuPreference) -> Option<String> {
    let flag = flag_for_preference(pref)?;
    let trimmed = existing.unwrap_or("").trim();
    if trimmed
        .split_whitespace()
        .any(|token| token == FLAG_HIGH_PERFORMANCE || token == FLAG_LOW_POWER)
    {
        return None;
    }
    if trimmed.is_empty() {
        Some(flag.to_string())
    } else {
        Some(format!("{trimmed} {flag}"))
    }
}

/// 在 Tauri / WebView2 初始化之前应用 GPU 偏好（仅 Windows WebView2 有效）。
pub(crate) fn apply_startup_gpu_preference() {
    #[cfg(windows)]
    {
        let db_path = crate::commands::shared::app_data_root()
            .ok()
            .map(|root| root.join("system").join("hamster-pouch-global.sqlite3"));
        let raw_pref = db_path
            .as_deref()
            .and_then(|p| GlobalDb::peek_setting_readonly(p, SETTING_KEY_GPU_PREFERENCE));
        let pref = parse_gpu_preference(raw_pref.as_deref());
        let existing = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").ok();
        if let Some(merged) = merge_browser_args(existing.as_deref(), pref) {
            // SAFETY: 仅在 `main()` 入口单线程执行，早于 `tauri::Builder::default()`
            // 与任何后台线程或 WebView2 子进程创建。
            unsafe {
                std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", merged);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        FLAG_HIGH_PERFORMANCE, FLAG_LOW_POWER, GpuPreference, flag_for_preference,
        merge_browser_args, parse_gpu_preference,
    };

    #[test]
    fn parse_defaults_to_high_performance() {
        assert_eq!(parse_gpu_preference(None), GpuPreference::HighPerformance);
        assert_eq!(
            parse_gpu_preference(Some("unknown")),
            GpuPreference::HighPerformance
        );
        assert_eq!(
            parse_gpu_preference(Some("high_performance")),
            GpuPreference::HighPerformance
        );
        assert_eq!(parse_gpu_preference(Some("system")), GpuPreference::System);
        assert_eq!(
            parse_gpu_preference(Some("low_power")),
            GpuPreference::LowPower
        );
        assert_eq!(
            parse_gpu_preference(Some("  low_power  ")),
            GpuPreference::LowPower
        );
    }

    #[test]
    fn flags_match_preference() {
        assert_eq!(
            flag_for_preference(GpuPreference::HighPerformance),
            Some(FLAG_HIGH_PERFORMANCE)
        );
        assert_eq!(
            flag_for_preference(GpuPreference::LowPower),
            Some(FLAG_LOW_POWER)
        );
        assert_eq!(flag_for_preference(GpuPreference::System), None);
    }

    #[test]
    fn merge_preserves_existing_and_respects_override() {
        assert_eq!(
            merge_browser_args(None, GpuPreference::HighPerformance),
            Some(FLAG_HIGH_PERFORMANCE.to_string())
        );
        assert_eq!(
            merge_browser_args(
                Some("--remote-debugging-port=9351"),
                GpuPreference::HighPerformance
            ),
            Some(format!(
                "--remote-debugging-port=9351 {FLAG_HIGH_PERFORMANCE}"
            ))
        );
        assert_eq!(
            merge_browser_args(
                Some("--remote-debugging-port=9351"),
                GpuPreference::LowPower
            ),
            Some(format!("--remote-debugging-port=9351 {FLAG_LOW_POWER}"))
        );
        assert_eq!(
            merge_browser_args(Some("--remote-debugging-port=9351"), GpuPreference::System),
            None
        );
        assert_eq!(
            merge_browser_args(
                Some("--remote-debugging-port=9351 --force_low_power_gpu"),
                GpuPreference::HighPerformance
            ),
            None
        );
        assert_eq!(
            merge_browser_args(
                Some("--force_high_performance_gpu"),
                GpuPreference::LowPower
            ),
            None
        );
    }
}
