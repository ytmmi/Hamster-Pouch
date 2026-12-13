//! 文件原生系统拖拽（Windows OLE `DoDragDrop` + `CF_HDROP`）。
//!
//! 允许从媒体预览面板直接将文件拖拽到系统资源管理器（支持移动与复制）或其它桌面应用，
//! 同时通过前端共享状态保持应用内向相册/标签/文件夹卡片的拖放兼容。

use std::path::PathBuf;

use hp_core::HpError;
use serde::Serialize;
use tauri::State;

use crate::AppState;
use crate::commands::shared::{ApiAsync, api_async, api_from_hp, resolve_file_path, with_repo};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileDragResult {
    /// `"copy"` | `"move"` | `"cancel"` | `"none"`
    effect: String,
    /// 当 `effect == "move"` 时，原路径已不存在的文件 ID 列表（已被资源管理器移走）。
    moved_file_ids: Vec<String>,
}

/// file.startDrag：发起系统原生文件拖拽（Windows OLE `DoDragDrop`）。
#[tauri::command]
pub(crate) async fn file_start_drag(
    repo_id: String,
    file_ids: Vec<String>,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> ApiAsync<FileDragResult> {
    let resolved = with_repo(&state, &repo_id, |db| {
        let mut items: Vec<(String, PathBuf)> = Vec::new();
        for id in &file_ids {
            let Some(file) = db.get_file(id)? else {
                continue;
            };
            if let Ok(path) = resolve_file_path(db, &file)
                && path.exists()
            {
                items.push((id.clone(), path));
            }
        }
        Ok(items)
    });

    let items = match resolved {
        Ok(list) if !list.is_empty() => list,
        Ok(_) => {
            return api_async(api_from_hp(Err(HpError::NotFound(
                "没有可拖拽的本地文件".into(),
            ))));
        }
        Err(err) => return api_async(api_from_hp(Err(err))),
    };

    let paths: Vec<PathBuf> = items.iter().map(|(_, p)| p.clone()).collect();
    let outcome = run_native_drag(window, paths).await;

    let result = outcome.map(|effect| {
        let moved_file_ids = if effect == "move" {
            items
                .iter()
                .filter(|(_, p)| !p.exists())
                .map(|(id, _)| id.clone())
                .collect()
        } else {
            Vec::new()
        };
        FileDragResult {
            effect,
            moved_file_ids,
        }
    });

    api_async(api_from_hp(result))
}

#[cfg(windows)]
async fn run_native_drag(
    window: tauri::WebviewWindow,
    paths: Vec<PathBuf>,
) -> hp_core::HpResult<String> {
    let (tx, rx) = std::sync::mpsc::channel::<hp_core::HpResult<String>>();
    window
        .run_on_main_thread(move || {
            let res = do_ole_drag(&paths);
            let _ = tx.send(res);
        })
        .map_err(|e| HpError::Io(format!("调度主线程拖拽失败: {e}")))?;

    tauri::async_runtime::spawn_blocking(move || {
        rx.recv()
            .map_err(|e| HpError::Io(format!("接收拖拽结果失败: {e}")))?
    })
    .await
    .map_err(|e| HpError::Io(format!("等待拖拽线程异常: {e}")))?
}

#[cfg(not(windows))]
async fn run_native_drag(
    _window: tauri::WebviewWindow,
    _paths: Vec<PathBuf>,
) -> hp_core::HpResult<String> {
    Ok("none".to_string())
}

#[cfg(windows)]
fn do_ole_drag(paths: &[PathBuf]) -> hp_core::HpResult<String> {
    use windows::Win32::Foundation::{
        DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, DV_E_FORMATETC,
        E_NOTIMPL, HGLOBAL, POINT, S_OK,
    };
    use windows::Win32::System::Com::{
        DVASPECT_CONTENT, FORMATETC, IAdviseSink, IDataObject, IDataObject_Impl, IEnumFORMATETC,
        IEnumSTATDATA, STGMEDIUM, STGMEDIUM_0, TYMED_HGLOBAL,
    };
    use windows::Win32::System::Memory::{
        GMEM_MOVEABLE, GMEM_ZEROINIT, GlobalAlloc, GlobalLock, GlobalUnlock,
    };
    use windows::Win32::System::Ole::{
        DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_MOVE, DROPEFFECT_NONE, DoDragDrop, IDropSource,
        IDropSource_Impl, OleInitialize,
    };
    use windows::Win32::System::SystemServices::MK_LBUTTON;
    use windows::Win32::UI::Shell::{DROPFILES, SHCreateStdEnumFmtEtc};
    use windows::core::{BOOL, HRESULT, Ref, implement};

    const CF_HDROP: u16 = 15;
    const DATADIR_GET: u32 = 1;

    fn build_hdrop(paths: &[PathBuf]) -> windows::core::Result<HGLOBAL> {
        let mut wide_chars: Vec<u16> = Vec::new();
        for p in paths {
            use std::os::windows::ffi::OsStrExt;
            wide_chars.extend(p.as_os_str().encode_wide());
            wide_chars.push(0);
        }
        wide_chars.push(0);

        let header_size = std::mem::size_of::<DROPFILES>();
        let data_bytes = wide_chars.len() * std::mem::size_of::<u16>();
        let total = header_size + data_bytes;

        unsafe {
            let hglobal = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, total)?;
            let ptr = GlobalLock(hglobal);
            if ptr.is_null() {
                return Err(windows::core::Error::from_thread());
            }
            let dropfiles = DROPFILES {
                pFiles: header_size as u32,
                pt: POINT { x: 0, y: 0 },
                fNC: BOOL(0),
                fWide: BOOL(1),
            };
            std::ptr::copy_nonoverlapping(&dropfiles, ptr as *mut DROPFILES, 1);
            let dst = (ptr as *mut u8).add(header_size) as *mut u16;
            std::ptr::copy_nonoverlapping(wide_chars.as_ptr(), dst, wide_chars.len());
            let _ = GlobalUnlock(hglobal);
            Ok(hglobal)
        }
    }

    #[implement(IDataObject)]
    struct FileDataObject {
        paths: Vec<PathBuf>,
    }

    impl IDataObject_Impl for FileDataObject_Impl {
        fn GetData(&self, pformatetc: *const FORMATETC) -> windows::core::Result<STGMEDIUM> {
            let fmt = unsafe { &*pformatetc };
            if fmt.cfFormat != CF_HDROP || (fmt.tymed & (TYMED_HGLOBAL.0 as u32)) == 0 {
                return Err(windows::core::Error::from(DV_E_FORMATETC));
            }
            let hglobal = build_hdrop(&self.paths)?;
            Ok(STGMEDIUM {
                tymed: TYMED_HGLOBAL.0 as u32,
                u: STGMEDIUM_0 { hGlobal: hglobal },
                pUnkForRelease: std::mem::ManuallyDrop::new(None),
            })
        }

        fn GetDataHere(&self, _: *const FORMATETC, _: *mut STGMEDIUM) -> windows::core::Result<()> {
            Err(windows::core::Error::from(E_NOTIMPL))
        }

        fn QueryGetData(&self, pformatetc: *const FORMATETC) -> HRESULT {
            if pformatetc.is_null() {
                return DV_E_FORMATETC;
            }
            let fmt = unsafe { &*pformatetc };
            if fmt.cfFormat == CF_HDROP
                && (fmt.tymed & (TYMED_HGLOBAL.0 as u32)) != 0
                && fmt.dwAspect == DVASPECT_CONTENT.0
            {
                S_OK
            } else {
                DV_E_FORMATETC
            }
        }

        fn GetCanonicalFormatEtc(
            &self,
            _: *const FORMATETC,
            pformatetcout: *mut FORMATETC,
        ) -> HRESULT {
            if !pformatetcout.is_null() {
                unsafe { (*pformatetcout).ptd = std::ptr::null_mut() };
            }
            E_NOTIMPL
        }

        fn SetData(
            &self,
            _: *const FORMATETC,
            _: *const STGMEDIUM,
            _: BOOL,
        ) -> windows::core::Result<()> {
            Err(windows::core::Error::from(E_NOTIMPL))
        }

        fn EnumFormatEtc(&self, dwdirection: u32) -> windows::core::Result<IEnumFORMATETC> {
            if dwdirection != DATADIR_GET {
                return Err(windows::core::Error::from(E_NOTIMPL));
            }
            let fmt = FORMATETC {
                cfFormat: CF_HDROP,
                ptd: std::ptr::null_mut(),
                dwAspect: DVASPECT_CONTENT.0,
                lindex: -1,
                tymed: TYMED_HGLOBAL.0 as u32,
            };
            unsafe { SHCreateStdEnumFmtEtc(&[fmt]) }
        }

        fn DAdvise(
            &self,
            _: *const FORMATETC,
            _: u32,
            _: Ref<'_, IAdviseSink>,
        ) -> windows::core::Result<u32> {
            Err(windows::core::Error::from(E_NOTIMPL))
        }

        fn DUnadvise(&self, _: u32) -> windows::core::Result<()> {
            Err(windows::core::Error::from(E_NOTIMPL))
        }

        fn EnumDAdvise(&self) -> windows::core::Result<IEnumSTATDATA> {
            Err(windows::core::Error::from(E_NOTIMPL))
        }
    }

    #[implement(IDropSource)]
    struct FileDropSource;

    impl IDropSource_Impl for FileDropSource_Impl {
        fn QueryContinueDrag(
            &self,
            f_escape_pressed: BOOL,
            grf_key_state: windows::Win32::System::SystemServices::MODIFIERKEYS_FLAGS,
        ) -> HRESULT {
            if f_escape_pressed.as_bool() {
                return DRAGDROP_S_CANCEL;
            }
            if (grf_key_state.0 & MK_LBUTTON.0) == 0 {
                return DRAGDROP_S_DROP;
            }
            S_OK
        }

        fn GiveFeedback(&self, _dw_effect: DROPEFFECT) -> HRESULT {
            DRAGDROP_S_USEDEFAULTCURSORS
        }
    }

    unsafe {
        let _ = OleInitialize(None);
        let data_obj: IDataObject = FileDataObject {
            paths: paths.to_vec(),
        }
        .into();
        let drop_src: IDropSource = FileDropSource.into();
        let mut effect = DROPEFFECT_NONE;
        let hr = DoDragDrop(
            &data_obj,
            &drop_src,
            DROPEFFECT_COPY | DROPEFFECT_MOVE,
            &mut effect,
        );
        if hr == DRAGDROP_S_DROP {
            if (effect.0 & DROPEFFECT_MOVE.0) != 0 {
                Ok("move".to_string())
            } else if (effect.0 & DROPEFFECT_COPY.0) != 0 {
                Ok("copy".to_string())
            } else {
                Ok("none".to_string())
            }
        } else {
            Ok("cancel".to_string())
        }
    }
}
