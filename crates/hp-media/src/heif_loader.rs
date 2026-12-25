//! `hp_heif.dll` 运行时动态加载器（Windows `LoadLibraryW` / `GetProcAddress`）。
//!
//! 桌面主程序与 `hp-media` 默认**不静态链接** `libheif` / `aom` / `libde265`；
//! 运行期按以下顺序定位 `hp_heif.dll`：
//! 1. 环境变量 `HP_HEIF_DLL`；
//! 2. `current_exe()` 同目录；
//! 3. 开发/测试目录回退（`target/release/hp_heif.dll`、`target/debug/hp_heif.dll`）。
//!
//! 若缺失或 ABI 不匹配，记录一次告警并返回 `Err`，上层自动降级到 FFmpeg 解码。

use std::path::Path;
use std::sync::OnceLock;

use hp_core::{HpError, HpResult};
use image::{DynamicImage, RgbImage, RgbaImage};

#[cfg(windows)]
const EXPECTED_ABI: u32 = 1;

#[cfg(windows)]
#[allow(dead_code)]
struct HeifApi {
    _module: isize,
    abi_version: unsafe extern "C" fn() -> u32,
    probe_dims: unsafe extern "C" fn(*const u8, usize, *mut u32, *mut u32) -> i32,
    decode_file: unsafe extern "C" fn(
        *const u8,
        usize,
        *mut u32,
        *mut u32,
        *mut u32,
        *mut *mut u8,
        *mut usize,
    ) -> i32,
    decode_bytes: unsafe extern "C" fn(
        *const u8,
        usize,
        *mut u32,
        *mut u32,
        *mut u32,
        *mut *mut u8,
        *mut usize,
    ) -> i32,
    free_buffer: unsafe extern "C" fn(*mut u8, usize),
}

#[cfg(windows)]
unsafe impl Send for HeifApi {}
#[cfg(windows)]
unsafe impl Sync for HeifApi {}

#[cfg(windows)]
static LOADED: OnceLock<Option<HeifApi>> = OnceLock::new();

#[cfg(windows)]
fn candidate_dll_paths() -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    if let Ok(env_path) = std::env::var("HP_HEIF_DLL")
        && !env_path.trim().is_empty()
    {
        out.push(std::path::PathBuf::from(env_path));
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        out.push(dir.join("hp_heif.dll"));
        // cargo test binaries sit in target/<profile>/deps/
        if dir.file_name().and_then(|n| n.to_str()) == Some("deps")
            && let Some(profile_dir) = dir.parent()
        {
            out.push(profile_dir.join("hp_heif.dll"));
        }
        // Desktop dev/test fallback: climb up to workspace root
        let mut cursor = dir;
        for _ in 0..5 {
            out.push(cursor.join("target").join("release").join("hp_heif.dll"));
            out.push(cursor.join("target").join("debug").join("hp_heif.dll"));
            match cursor.parent() {
                Some(p) => cursor = p,
                None => break,
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        let mut cursor = cwd.as_path();
        for _ in 0..4 {
            out.push(cursor.join("target").join("release").join("hp_heif.dll"));
            out.push(cursor.join("target").join("debug").join("hp_heif.dll"));
            match cursor.parent() {
                Some(p) => cursor = p,
                None => break,
            }
        }
    }
    out
}

#[cfg(windows)]
fn load_api() -> Option<HeifApi> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LoadLibraryW(name: *const u16) -> isize;
        fn GetProcAddress(module: isize, name: *const u8) -> *const core::ffi::c_void;
        fn FreeLibrary(module: isize) -> i32;
    }

    for path in candidate_dll_paths() {
        if !path.is_file() {
            continue;
        }
        let wide: Vec<u16> = OsStr::new(&path)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let module = unsafe { LoadLibraryW(wide.as_ptr()) };
        if module == 0 {
            continue;
        }

        macro_rules! sym {
            ($name:literal, $ty:ty) => {{
                let ptr = unsafe { GetProcAddress(module, concat!($name, "\0").as_ptr()) };
                if ptr.is_null() {
                    unsafe { FreeLibrary(module) };
                    return None;
                }
                unsafe { std::mem::transmute::<*const core::ffi::c_void, $ty>(ptr) }
            }};
        }

        let abi_version = sym!("hp_heif_abi_version", unsafe extern "C" fn() -> u32);
        let actual_abi = unsafe { abi_version() };
        if actual_abi != EXPECTED_ABI {
            eprintln!(
                "[hp-media] hp_heif.dll ABI 不匹配（期望 {EXPECTED_ABI}，实际 {actual_abi}），降级到 FFmpeg"
            );
            unsafe { FreeLibrary(module) };
            return None;
        }

        let probe_dims = sym!(
            "hp_heif_probe_dims",
            unsafe extern "C" fn(*const u8, usize, *mut u32, *mut u32) -> i32
        );
        let decode_file = sym!(
            "hp_heif_decode_file",
            unsafe extern "C" fn(
                *const u8,
                usize,
                *mut u32,
                *mut u32,
                *mut u32,
                *mut *mut u8,
                *mut usize,
            ) -> i32
        );
        let decode_bytes = sym!(
            "hp_heif_decode_bytes",
            unsafe extern "C" fn(
                *const u8,
                usize,
                *mut u32,
                *mut u32,
                *mut u32,
                *mut *mut u8,
                *mut usize,
            ) -> i32
        );
        let free_buffer = sym!("hp_heif_free_buffer", unsafe extern "C" fn(*mut u8, usize));

        return Some(HeifApi {
            _module: module,
            abi_version,
            probe_dims,
            decode_file,
            decode_bytes,
            free_buffer,
        });
    }

    eprintln!("[hp-media] 未找到 hp_heif.dll，HEIC/HEIF/AVIF 将降级到 FFmpeg 解码");
    None
}

#[cfg(windows)]
fn api() -> Option<&'static HeifApi> {
    LOADED.get_or_init(load_api).as_ref()
}

/// 当前运行时是否已成功加载 `hp_heif.dll`。
pub fn is_available() -> bool {
    #[cfg(windows)]
    {
        api().is_some()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// 经 `hp_heif.dll` 读取 HEIC/HEIF/AVIF 头部尺寸。
pub fn probe_heif_dims(path: &Path) -> HpResult<(u32, u32)> {
    #[cfg(windows)]
    {
        let api = api().ok_or_else(|| HpError::Io("hp_heif.dll 不可用".into()))?;
        let s = path
            .to_str()
            .ok_or_else(|| HpError::InvalidArgument("路径包含非 UTF-8 字符".into()))?;
        let mut w: u32 = 0;
        let mut h: u32 = 0;
        let rc = unsafe { (api.probe_dims)(s.as_ptr(), s.len(), &mut w, &mut h) };
        if rc != 0 {
            return Err(HpError::Io(format!("hp_heif_probe_dims 失败 (code={rc})")));
        }
        Ok((w, h))
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Err(HpError::Io("当前平台不支持 hp_heif.dll 动态加载".into()))
    }
}

/// 经 `hp_heif.dll` 解码文件为 `DynamicImage`。
pub fn decode_heif_file(path: &Path) -> HpResult<DynamicImage> {
    #[cfg(windows)]
    {
        let api = api().ok_or_else(|| HpError::Io("hp_heif.dll 不可用".into()))?;
        let s = path
            .to_str()
            .ok_or_else(|| HpError::InvalidArgument("路径包含非 UTF-8 字符".into()))?;
        let mut w: u32 = 0;
        let mut h: u32 = 0;
        let mut channels: u32 = 0;
        let mut ptr: *mut u8 = std::ptr::null_mut();
        let mut len: usize = 0;
        let rc = unsafe {
            (api.decode_file)(
                s.as_ptr(),
                s.len(),
                &mut w,
                &mut h,
                &mut channels,
                &mut ptr,
                &mut len,
            )
        };
        if rc != 0 || ptr.is_null() {
            return Err(HpError::Io(format!("hp_heif_decode_file 失败 (code={rc})")));
        }
        let owned = unsafe { std::slice::from_raw_parts(ptr, len).to_vec() };
        unsafe { (api.free_buffer)(ptr, len) };
        build_image(w, h, channels, owned)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Err(HpError::Io("当前平台不支持 hp_heif.dll 动态加载".into()))
    }
}

/// 经 `hp_heif.dll` 解码内存字节为 `DynamicImage`。
pub fn decode_heif_bytes(bytes: &[u8]) -> HpResult<DynamicImage> {
    #[cfg(windows)]
    {
        let api = api().ok_or_else(|| HpError::Io("hp_heif.dll 不可用".into()))?;
        let mut w: u32 = 0;
        let mut h: u32 = 0;
        let mut channels: u32 = 0;
        let mut ptr: *mut u8 = std::ptr::null_mut();
        let mut len: usize = 0;
        let rc = unsafe {
            (api.decode_bytes)(
                bytes.as_ptr(),
                bytes.len(),
                &mut w,
                &mut h,
                &mut channels,
                &mut ptr,
                &mut len,
            )
        };
        if rc != 0 || ptr.is_null() {
            return Err(HpError::Io(format!(
                "hp_heif_decode_bytes 失败 (code={rc})"
            )));
        }
        let owned = unsafe { std::slice::from_raw_parts(ptr, len).to_vec() };
        unsafe { (api.free_buffer)(ptr, len) };
        build_image(w, h, channels, owned)
    }
    #[cfg(not(windows))]
    {
        let _ = bytes;
        Err(HpError::Io("当前平台不支持 hp_heif.dll 动态加载".into()))
    }
}

#[cfg(windows)]
fn build_image(w: u32, h: u32, channels: u32, raw: Vec<u8>) -> HpResult<DynamicImage> {
    match channels {
        3 => RgbImage::from_raw(w, h, raw)
            .map(DynamicImage::ImageRgb8)
            .ok_or_else(|| HpError::Io("hp_heif RGB8 缓冲区尺寸不匹配".into())),
        4 => RgbaImage::from_raw(w, h, raw)
            .map(DynamicImage::ImageRgba8)
            .ok_or_else(|| HpError::Io("hp_heif RGBA8 缓冲区尺寸不匹配".into())),
        other => Err(HpError::Io(format!("hp_heif 返回未知通道数: {other}"))),
    }
}
