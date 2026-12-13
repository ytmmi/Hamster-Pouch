//! `program.icon`：程序图标的三档回落（规划 §5.4）。
//!
//! | 档 | 做法 | 成本 |
//! | --- | --- | --- |
//! | ① 主 exe 的**嵌入图标** | Windows Shell 的 `SHGetFileInfoW`（`SHGFI_ICON`）拿 HICON → 转 RGBA → 编码 WebP | 一个 `windows` crate feature；**离线可用**（版本在本地 registry 里） |
//! | ② 目录里的**图片** | `icon.ico` / `icon.png` / `cover.png` / `folder.*` 按优先级找一个（`image` crate 已在工作区，`ico` 在它的 default-formats 里） | 零新依赖 |
//! | ③ **文字封面** | 由前端画（首字 + 由名字派生的稳定色相，复用图书预览 `textCoverHue` 的 FNV-1a 思路） | 零成本 |
//!
//! 本模块负责 ①② 并把结果落到 `path_for_program_icon`（按 `file_id` 寻址，**不是**内容哈希
//! ——程序没有内容哈希）。③ 完全在前端：后端返回 `path: null` 就是"请画文字封面"。
//!
//! ## 为什么不用 `IShellItemImageFactory`
//!
//! 规划里提的两个 API 都能用。选 `SHGetFileInfoW` 的理由是它**不需要 COM 初始化**：
//! `IShellItemImageFactory` 要先 `CoInitializeEx` + `SHCreateItemFromParsingName`，
//! 多两个可能失败的步骤，而这里只要一个 HICON。`SIIGBF_ICONONLY` 的"更高质量"
//! 对本用途（128 px 的磁贴图标）没有可辨收益。
//!
//! ## 失败不重复尝试
//!
//! `icon_status = -1` 记"试过了、失败了"，不再重复尝试（除非用户点"刷新图标"，
//! 那时传 `refresh: true`）。理由：一个没有嵌入图标的 exe 每打开一次面板就起一次
//! Shell 查询，是白花的；而"刷新"是用户的显式要求，值得重试一次。
//!
//! ## 图像编解码全部走 `hp-media`
//!
//! 本文件**不直接依赖 `image` crate**：`hp-media` 已经持有它并导出了
//! `program_icon_webp` / `open_dir_icon_image` 两个函数。理由与 D19 分区一致——
//! "怎么解图、怎么编码"是媒体能力，桥接层只负责"什么时候要一张图标、放哪、
//! 状态记什么"。这也让图标编码复用缩略图那条**已验证的** WebP 路径（含 libwebp 快路径）。

use std::path::{Path, PathBuf};

use crate::commands::shared::{ApiAsync, api_async, api_from_hp, with_repo, with_repo_mut};
use serde::Serialize;
use tauri::State;

use crate::AppState;

/// `program.icon` 的应答。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProgramIconOutcome {
    /// 缓存文件绝对路径；`null` = 三档都拿不到（前端画文字封面）。
    pub path: Option<String>,
    /// 与 `programs.icon_status` 同一口径：0 未生成 / 1 已生成 / -1 失败。
    pub status: i64,
    /// 这一张图标的**来源档位**（`cache` / `exe` / `dir` / `none`），只用于诊断。
    pub source: String,
}

/// 图标缓存的目标边长（px）。128 与程序预览的缺省 `iconSize` 一致。
const ICON_MAX_DIM: u32 = 128;

/// 目录里找封面图时的**候选文件名**（按优先级，规划 §5.4 第 ② 档）。
///
/// 全部是小写字面量，比对时忽略大小写——`Icon.PNG` 与 `icon.png` 是同一件事。
const DIR_ICON_NAMES: &[&str] = &[
    "icon.ico",
    "icon.png",
    "icon.webp",
    "icon.jpg",
    "cover.png",
    "cover.webp",
    "cover.jpg",
    "cover.jpeg",
    "folder.png",
    "folder.jpg",
    "banner.png",
    "banner.jpg",
    "banner.webp",
    "header.jpg",
    "header.png",
    "title.png",
];

/// `program.icon`：取（或生成）程序图标，返回缓存文件绝对路径。
///
/// 异步命令 + `spawn_blocking`：避免 `SHGetFileInfoW` / 图像编解码 / 读目录阻塞 UI 主线程。
#[tauri::command]
pub(crate) async fn program_icon(
    repo_id: String,
    file_id: String,
    refresh: Option<bool>,
    state: State<'_, AppState>,
) -> ApiAsync<ProgramIconOutcome> {
    let refresh = refresh.unwrap_or(false);
    let st = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        program_icon_blocking(&st, &repo_id, &file_id, refresh)
    })
    .await
    .map_err(|e| hp_core::HpError::Io(format!("图标读取线程异常: {e}")))
    .and_then(|res| res);
    api_async(api_from_hp(outcome))
}

fn program_icon_blocking(
    state: &AppState,
    repo_id: &str,
    file_id: &str,
    refresh: bool,
) -> hp_core::HpResult<ProgramIconOutcome> {
    let cache = (*state.thumb_cache).clone();
    let cached = cache.path_for_program_icon(file_id);

    // 短暂持锁取库记录，随即释放仓库锁再做磁盘与 Shell IO。
    let (icon_status, program_root, exe_rel) = with_repo(state, repo_id, |db| {
        let file = db
            .get_file(file_id)?
            .ok_or_else(|| hp_core::HpError::NotFound(format!("文件不存在: {file_id}")))?;
        if !file.media_type.is_program() {
            return Err(hp_core::HpError::InvalidArgument(format!(
                "该条目不是程序: {file_id}",
            )));
        }
        let ext = db.get_program(file_id)?;
        let source = db
            .get_source(file.source_id.as_str())?
            .ok_or_else(|| hp_core::HpError::NotFound("媒体源不存在".into()))?;
        let root = PathBuf::from(&source.local_path).join(&file.relative_path);
        let exe_rel = ext
            .as_ref()
            .and_then(|e| e.exe_relative_path.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let status = ext.as_ref().map(|e| e.icon_status).unwrap_or(0);
        Ok((status, root, exe_rel))
    })?;

    // **已生成且文件还在** → 直接命中（重扫不变，`file_id` 是 UUID）。
    if !refresh && icon_status == 1 && cached.is_file() {
        return Ok(ProgramIconOutcome {
            path: Some(cached.to_string_lossy().to_string()),
            status: 1,
            source: "cache".into(),
        });
    }
    // `icon_status = -1` 且用户没要求刷新 → 不再重复尝试。
    if !refresh && icon_status == -1 {
        return Ok(ProgramIconOutcome {
            path: None,
            status: -1,
            source: "none".into(),
        });
    }

    // ── ① 主 exe 的嵌入图标 ──
    if let Some(exe_rel) = exe_rel.as_deref()
        && let Some(rgba) = embedded_icon_rgba(&program_root.join(exe_rel))
        && hp_media::program_icon_webp(&rgba.0, rgba.1, rgba.2, &cached).is_ok()
    {
        with_repo_mut(state, repo_id, |db| db.set_program_icon_status(file_id, 1))?;
        return Ok(ProgramIconOutcome {
            path: Some(cached.to_string_lossy().to_string()),
            status: 1,
            source: "exe".into(),
        });
    }

    // ── ② 目录里的图片 ──
    if let Some(found) = find_dir_icon(&program_root)
        && let Some(img) = hp_media::open_dir_icon_image(&found, ICON_MAX_DIM)
        && hp_media::encode_program_icon(&img, &cached).is_ok()
    {
        with_repo_mut(state, repo_id, |db| db.set_program_icon_status(file_id, 1))?;
        return Ok(ProgramIconOutcome {
            path: Some(cached.to_string_lossy().to_string()),
            status: 1,
            source: "dir".into(),
        });
    }

    // ── ③ 都没有：记 -1 并交给前端画文字封面 ──
    with_repo_mut(state, repo_id, |db| db.set_program_icon_status(file_id, -1))?;
    Ok(ProgramIconOutcome {
        path: None,
        status: -1,
        source: "none".into(),
    })
}

/// 找目录里的封面图（按 [`DIR_ICON_NAMES`] 的优先级）。
///
/// 只看**直接子项**（不下探）：`Game_Data\icon.png` 是游戏资源，不是"这个程序的图标"。
fn find_dir_icon(dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    // 先把目录项按小写名收集（只读一次目录），再按优先级挑——
    // 逐条 `dir.join(name).is_file()` 会对每个候选发一次 stat。
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|e| {
            e.metadata()
                .ok()
                .filter(|m| m.is_file())
                .map(|_| e.file_name().to_string_lossy().to_string())
        })
        .collect();
    names.sort_by_key(|n| n.to_ascii_lowercase());
    for want in DIR_ICON_NAMES {
        if let Some(hit) = names.iter().find(|n| n.eq_ignore_ascii_case(want)) {
            return Some(dir.join(hit));
        }
    }
    // Ren'Py 独立游戏常见图标：`renpy/` 存在时回退查找 `game/gui/window_icon.png` 等。
    if dir.join("renpy").is_dir() {
        for rel in [
            "game/gui/window_icon.png",
            "game/icon.png",
            "game/cover.png",
        ] {
            let candidate = dir.join(rel);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

// ============================== Windows Shell 图标提取 ==============================

/// `HICON` → RGBA（`None` = 拿不到）。抽成独立函数是为了让 `embedded_icon_rgba`
/// 只负责"取 HICON + 销毁"，像素搬运自成一段。
#[cfg(windows)]
fn hicon_to_rgba(
    hicon: windows::Win32::UI::WindowsAndMessaging::HICON,
) -> Option<(Vec<u8>, u32, u32)> {
    use windows::Win32::Graphics::Gdi::{
        BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC,
        DeleteObject, GetDIBits, GetObjectW, HBITMAP, HDC,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetIconInfo, ICONINFO};

    let mut ii = ICONINFO::default();
    // SAFETY: `hicon` 由调用方提取且尚未销毁；`GetIconInfo` 只写 `ii`。
    if unsafe { GetIconInfo(hicon, &mut ii) }.is_err() {
        return None;
    }
    // `GetIconInfo` 会**新建**两个位图，用完必须删（否则每次取图标漏两个 GDI 句柄）。
    struct BitmapGuard(HBITMAP);
    impl Drop for BitmapGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                // SAFETY: 这个句柄由 `GetIconInfo` 创建，且只被这里释放一次。
                unsafe {
                    let _ = DeleteObject(self.0.into());
                }
            }
        }
    }
    struct DcGuard(HDC);
    impl Drop for DcGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                // SAFETY: 这个 DC 由 `CreateCompatibleDC` 创建，且只被这里释放一次。
                unsafe {
                    let _ = DeleteDC(self.0);
                }
            }
        }
    }
    let _color = BitmapGuard(ii.hbmColor);
    let _mask = BitmapGuard(ii.hbmMask);

    if ii.hbmColor.is_invalid() {
        return None;
    }

    // `GetDIBits` 在部分 Windows 驱动/主题下传入 NULL HDC 会直接返回 0；
    // 创建一个屏幕兼容的内存 DC 传入，保证稳定取回位图数据。
    let hdc = unsafe { CreateCompatibleDC(None) };
    if hdc.is_invalid() {
        return None;
    }
    let _dc = DcGuard(hdc);

    let mut bmp = BITMAP::default();
    // SAFETY: `ii.hbmColor` 有效；`GetObjectW` 只写 `bmp`。
    let got = unsafe {
        GetObjectW(
            ii.hbmColor.into(),
            std::mem::size_of::<BITMAP>() as i32,
            Some(&mut bmp as *mut _ as *mut _),
        )
    };
    if got == 0 || bmp.bmWidth <= 0 || bmp.bmHeight <= 0 {
        return None;
    }
    let (w, h) = (bmp.bmWidth as u32, bmp.bmHeight as u32);
    let mut header = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: bmp.bmWidth,
            // 负高度 = 自上而下（与 RGBA 的行序一致，省一次翻转）。
            biHeight: -bmp.bmHeight,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut buf = vec![0u8; (w * h * 4) as usize];
    // SAFETY: `buf` 至少 `w*h*4` 字节；`header` 描述的就是这个尺寸；
    // `ii.hbmColor` 在 `_color` 的生命周期内有效；`hdc` 为有效的内存 DC。
    let lines = unsafe {
        GetDIBits(
            hdc,
            ii.hbmColor,
            0,
            h,
            Some(buf.as_mut_ptr() as *mut _),
            &mut header,
            DIB_RGB_COLORS,
        )
    };
    if lines == 0 {
        return None;
    }
    // BGRA → RGBA。若整张 alpha 全 0（常见于 24-bit 或带独立掩码的传统 exe 图标），
    // 用 `ii.hbmMask`（1bpp AND 掩码：0 = 不透明，1 = 透明）恢复透明度，而不是直接丢弃。
    let mut has_alpha = false;
    for px in buf.as_chunks_mut::<4>().0 {
        px.swap(0, 2);
        if px[3] != 0 {
            has_alpha = true;
        }
    }
    if !has_alpha {
        apply_icon_mask(hdc, &mut buf, w, h, ii.hbmMask);
    }
    Some((buf, w, h))
}

#[cfg(windows)]
fn apply_icon_mask(
    hdc: windows::Win32::Graphics::Gdi::HDC,
    rgba: &mut [u8],
    w: u32,
    h: u32,
    hbm_mask: windows::Win32::Graphics::Gdi::HBITMAP,
) {
    use windows::Win32::Graphics::Gdi::{
        BI_RGB, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, GetDIBits,
    };

    if hbm_mask.is_invalid() {
        for px in rgba.as_chunks_mut::<4>().0 {
            px[3] = 255;
        }
        return;
    }

    // 1bpp DIB 每行按 4 字节对齐
    let stride = (w.div_ceil(32) * 4) as usize;
    let mut mask_buf = vec![0u8; stride * (h as usize)];
    #[repr(C)]
    struct MaskBitmapInfo {
        header: BITMAPINFOHEADER,
        colors: [u32; 2],
    }
    let mut mask_info = MaskBitmapInfo {
        header: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w as i32,
            biHeight: -(h as i32),
            biPlanes: 1,
            biBitCount: 1,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        colors: [0x0000_0000, 0x00FF_FFFF],
    };
    let lines = unsafe {
        GetDIBits(
            hdc,
            hbm_mask,
            0,
            h,
            Some(mask_buf.as_mut_ptr() as *mut _),
            &mut mask_info as *mut _ as *mut BITMAPINFO,
            DIB_RGB_COLORS,
        )
    };
    if lines == 0 {
        for px in rgba.as_chunks_mut::<4>().0 {
            px[3] = 255;
        }
        return;
    }
    for y in 0..(h as usize) {
        let row = &mask_buf[y * stride..(y + 1) * stride];
        for x in 0..(w as usize) {
            let bit = (row[x >> 3] >> (7 - (x & 7))) & 1;
            let idx = (y * (w as usize) + x) * 4 + 3;
            rgba[idx] = if bit == 0 { 255 } else { 0 };
        }
    }
}

/// 从 exe 里取**嵌入图标**的像素：`(RGBA, 宽, 高)`；`None` = 拿不到 → 回落到第 ②③ 档。
///
/// 非 Windows 平台恒返回 `None`——本项目目标平台是 Windows，但不给别的平台留一个
/// "编译不过"的分支。
#[cfg(windows)]
fn embedded_icon_rgba(exe: &Path) -> Option<(Vec<u8>, u32, u32)> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL;
    use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};
    use windows::Win32::UI::Shell::{SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SHGetFileInfoW};
    use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, HICON, PrivateExtractIconsW};

    if !exe.is_file() {
        return None;
    }

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }
    let com_hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    let _com = ComGuard(com_hr.is_ok());

    // Windows Shell API 不接受正斜杠 `/` 与 `\\?\` 逐字前缀，统一清洗。
    let raw = exe.to_string_lossy();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    let normalized = stripped.replace('/', "\\");
    // 路径 → 宽字符 + NUL 结尾。
    let wide: Vec<u16> = std::ffi::OsStr::new(&normalized)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let is_exe = exe
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("exe"));

    let mut has_pe_icons = true;
    if wide.len() <= 260 {
        let mut path_buf = [0u16; 260];
        path_buf[..wide.len()].copy_from_slice(&wide);
        let total = unsafe { PrivateExtractIconsW(&path_buf, 0, 0, 0, None, None, 0) };
        if total == 0 {
            has_pe_icons = false;
        } else {
            let mut hicon = HICON::default();
            let extracted = unsafe {
                PrivateExtractIconsW(
                    &path_buf,
                    0,
                    ICON_MAX_DIM as i32,
                    ICON_MAX_DIM as i32,
                    Some(std::slice::from_mut(&mut hicon)),
                    None,
                    0,
                )
            };
            if extracted > 0 && !hicon.is_invalid() {
                let rgba = hicon_to_rgba(hicon);
                unsafe {
                    let _ = DestroyIcon(hicon);
                }
                if rgba.is_some() {
                    return rgba;
                }
            }
        }
    }

    // `.exe` 明确没有任何嵌入图标资源时，不回落到 `SHGetFileInfoW`（否则拿到系统默认的
    // 通用空白 exe 图标，挡住了第 ② 档目录封面与第 ③ 档文字封面）。
    if is_exe && !has_pe_icons {
        return None;
    }

    let mut info = SHFILEINFOW::default();
    // SAFETY: `wide` 以 NUL 结尾且在本调用期间存活；`info` 是栈上的有效结构体；
    // `SHGetFileInfoW` 只写 `info`，不保留指针。
    let ok = unsafe {
        SHGetFileInfoW(
            windows::core::PCWSTR(wide.as_ptr()),
            FILE_ATTRIBUTE_NORMAL,
            Some(&mut info),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        )
    };
    if ok == 0 || info.hIcon.is_invalid() {
        return None;
    }
    let rgba = hicon_to_rgba(info.hIcon);
    // HICON 由 Shell 分配，必须显式销毁。
    // SAFETY: `info.hIcon` 来自上面成功的 `SHGetFileInfoW`，且尚未销毁。
    unsafe {
        let _ = DestroyIcon(info.hIcon);
    }
    rgba
}

#[cfg(not(windows))]
fn embedded_icon_rgba(_exe: &Path) -> Option<(Vec<u8>, u32, u32)> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dir_icon_lookup_honours_priority_and_case() {
        let dir = tempfile::tempdir().expect("临时目录");
        let p = dir.path();
        std::fs::write(p.join("readme.txt"), b"x").unwrap();
        std::fs::write(p.join("cover.png"), b"not really a png").unwrap();
        let got = find_dir_icon(p).expect("应命中 cover.png");
        assert_eq!(got.file_name().unwrap(), "cover.png");

        // 有 `icon.ico` 时它优先于 cover（候选表里的顺序）。
        std::fs::write(p.join("ICON.ICO"), b"x").unwrap();
        let got = find_dir_icon(p).expect("应命中 icon");
        assert!(
            got.file_name()
                .unwrap()
                .to_string_lossy()
                .eq_ignore_ascii_case("icon.ico"),
            "icon.ico 必须优先于 cover.png，实际 {:?}",
            got.file_name()
        );
    }

    #[test]
    fn dir_icon_lookup_does_not_descend() {
        // `Game_Data/icon.png` 是游戏资源，不是"这个程序的图标"。
        let dir = tempfile::tempdir().expect("临时目录");
        let sub = dir.path().join("Game_Data");
        std::fs::create_dir(&sub).unwrap();
        std::fs::write(sub.join("icon.png"), b"x").unwrap();
        assert!(find_dir_icon(dir.path()).is_none());
    }

    #[test]
    fn empty_directory_has_no_dir_icon() {
        // 空目录 → 没有任何目录图；前端据此画文字封面（第 ③ 档）。
        let dir = tempfile::tempdir().expect("临时目录");
        assert!(find_dir_icon(dir.path()).is_none());
    }

    #[test]
    fn renpy_dir_icon_falls_back_to_window_icon() {
        let dir = tempfile::tempdir().expect("临时目录");
        std::fs::create_dir_all(dir.path().join("renpy")).unwrap();
        std::fs::create_dir_all(dir.path().join("game").join("gui")).unwrap();
        let icon = dir.path().join("game").join("gui").join("window_icon.png");
        std::fs::write(&icon, b"x").unwrap();
        let got = find_dir_icon(dir.path()).expect("Ren'Py 应命中 window_icon.png");
        assert_eq!(got, icon);
    }

    #[cfg(windows)]
    #[test]
    fn extracts_embedded_icon_from_windows_system_exe() {
        let candidates = [
            r"C:\Windows\System32\notepad.exe",
            r"C:\Windows\explorer.exe",
            r"C:\Windows\System32\cmd.exe",
        ];
        let exe = candidates
            .iter()
            .map(Path::new)
            .find(|p| p.is_file())
            .expect("应至少存在一个系统 exe");
        let (rgba, w, h) = embedded_icon_rgba(exe).expect("系统 exe 应能提取出嵌入图标");
        assert!(w > 0 && h > 0, "图标尺寸必须大于 0");
        assert_eq!(rgba.len(), (w * h * 4) as usize);
        assert!(
            rgba.as_chunks::<4>().0.iter().any(|px| px[3] > 0),
            "图标不应全透明"
        );
    }
}
