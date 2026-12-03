//! `--apply-update` 最小模式（RFC 0012 决策 7 / 决策 8）。
//!
//! # 为什么这个模式必须最先判断、且早于 Tauri
//!
//! 分流点在 `fn main()` 的**第一行**，早于 `tauri::Builder`、早于 `resolve_data_dir`、
//! 早于任何 `.manage`。原因：apply 模式碰到的目标文件可能正是**别的版本**铺的目录，
//! 任何 `data\` 读写（日志、库、缩略图）都会在"程序文件正在被换掉"的窗口里制造第二个故障点。
//! 本模块因此**只用 std**，不碰 `crate::commands`、不初始化 Tauri。
//!
//! # 流程
//!
//! ```
//! staging\*.part --sha256 ok--> staging\pending.exe + pending.json
//! pending.exe --(target → target.old; pending → target)--> target
//! ```
//!
//! 替换由 **staging 里的新 exe** 执行：旧进程 spawn 它、自己退出，它等父进程结束后动手。
//! 这样不需要单独分发一个 updater 二进制，也不用让旧 exe 认识新参数。

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// helper 的参数（从 `argv` 解析）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ApplyArgs {
    pub parent_pid: u32,
    pub source: PathBuf,
    pub target: PathBuf,
}

/// 等父进程退出的上限（决策 7 第 1 条：30 s 仍活着则放弃并退出，**不强制杀父进程**）。
const PARENT_WAIT: Duration = Duration::from_secs(30);
/// 改名退避重试（决策 7 第 3 条）。
const RENAME_RETRIES: [Duration; 3] = [
    Duration::from_millis(200),
    Duration::from_millis(500),
    Duration::from_millis(1000),
];
/// 新 exe 写 `apply-ok.json` 的等待上限（决策 8）。
const WATCHDOG: Duration = Duration::from_secs(60);

/// 解析 `--apply-update --parent-pid <n> --source <p> --target <p>`。
///
/// 返回 `None` 表示"这次启动不是 apply 模式"——调用方据此决定走正常路径。
/// **参数不全就是 `None` 而不是报错**：正常启动的 `argv` 里本来就没有这些参数，
/// 把"没带参数"当成错误会让双击图标起不来。
pub(crate) fn parse_args(args: &[String]) -> Option<ApplyArgs> {
    if args.first().map(|s| s.as_str()) != Some("--apply-update") {
        return None;
    }
    let mut parent_pid = None;
    let mut source = None;
    let mut target = None;
    let mut it = args.iter().skip(1);
    while let Some(flag) = it.next() {
        let value = it.next()?;
        match flag.as_str() {
            "--parent-pid" => parent_pid = value.parse::<u32>().ok(),
            "--source" => source = Some(PathBuf::from(value)),
            "--target" => target = Some(PathBuf::from(value)),
            _ => return None,
        }
    }
    Some(ApplyArgs {
        parent_pid: parent_pid?,
        source: source?,
        target: target?,
    })
}

/// 替换 `target`，必要时还原。返回进程退出码（决策 7 的 helper 序列）。
///
/// 只在 **Windows 之外的单元测试**里被直接调用；生产路径由 `run_helper` 走完整序列。
pub(crate) fn replace_exe(args: &ApplyArgs) -> Result<(), String> {
    let old = old_path(&args.target);
    // 第 2 步：删掉上一轮的 target.old，再把当前 target 改名成 target.old。
    let _ = std::fs::remove_file(&old);
    retry(&RENAME_RETRIES, || std::fs::rename(&args.target, &old))
        .map_err(|e| format!("改名 target → target.old 失败：{e}"))?;

    // 第 3 步：pending → target（退避重试 3 次）。
    if let Err(e) = retry(&RENAME_RETRIES, || {
        std::fs::rename(&args.source, &args.target)
    }) {
        // 第 4 步：任一步失败 ⇒ 还原、写 last-error.txt、拉起旧 exe。
        let _ = std::fs::rename(&old, &args.target);
        write_last_error(&format!("替换失败，已还原：{e}"));
        return Err(format!("pending → target 失败：{e}"));
    }
    Ok(())
}

fn retry(times: &[Duration], mut op: impl FnMut() -> std::io::Result<()>) -> std::io::Result<()> {
    let mut last = None;
    for wait in times {
        match op() {
            Ok(()) => return Ok(()),
            Err(e) => {
                last = Some(e);
                std::thread::sleep(*wait);
            }
        }
    }
    // 最后一次尝试（避免"只重试 N 次却少做一次"这种边界错误）。
    match op() {
        Ok(()) => Ok(()),
        Err(e) => Err(last.unwrap_or(e)),
    }
}

pub(crate) fn old_path(target: &Path) -> PathBuf {
    let mut s = target.as_os_str().to_os_string();
    s.push(".old");
    PathBuf::from(s)
}

pub(crate) fn broken_path(target: &Path) -> PathBuf {
    let mut s = target.as_os_str().to_os_string();
    s.push(".broken");
    PathBuf::from(s)
}

fn updates_dir() -> PathBuf {
    // 注意：这里**不能**调 `commands::shared::app_data_root`——那是 Tauri 侧模块，
    // 而 apply 模式要求「不初始化 Tauri」。同样的推导再写一遍是刻意的。
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_default()
        .join("data")
        .join("updates")
}

/// 写 `data\updates\last-error.txt`（决策 7 第 4 步）。
pub(crate) fn write_last_error(message: &str) {
    let dir = updates_dir();
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(dir.join("last-error.txt"), message);
}

/// 读回上一次的失败（关于页要能告诉用户"上次为什么没更新成"）。
pub(crate) fn read_last_error() -> Option<String> {
    std::fs::read_to_string(updates_dir().join("last-error.txt")).ok()
}

/// 看护新进程（决策 8）：`apply-ok.json` 出现即成功，超时则回滚。
///
/// **这不是健康探测**：不查库、不查网络、不等窗口起来，只证明「新 exe 跑到了 main()」。
/// 误判代价小（回滚到已知可用版本，用户再点一次更新即可）；不做它的代价大——
/// 发一个起不来的版本，用户面对的是一个闪退的程序和一个没人知道该改回名的 `.old` 文件。
pub(crate) fn watchdog_ok(deadline: Duration) -> bool {
    let ok = updates_dir().join("apply-ok.json");
    let start = Instant::now();
    while start.elapsed() < deadline {
        if ok.exists() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    false
}

/// 回滚（决策 8 / 决策 9）：把 `target` 挪成 `target.broken`，再把 `target.old` 换回来。
pub(crate) fn rollback(target: &Path) -> Result<(), String> {
    let old = old_path(target);
    let broken = broken_path(target);
    let _ = std::fs::remove_file(&broken);
    retry(&RENAME_RETRIES, || std::fs::rename(target, &broken))
        .map_err(|e| format!("改名 target → target.broken 失败：{e}"))?;
    retry(&RENAME_RETRIES, || std::fs::rename(&old, target))
        .map_err(|e| format!("改名 target.old → target 失败：{e}"))?;
    Ok(())
}

/// 等父进程退出。返回 `false` = 30 s 后父进程还活着（决策 7 第 1 条：放弃、不强制杀）。
pub(crate) fn wait_for_parent(pid: u32, timeout: Duration) -> bool {
    #[cfg(windows)]
    {
        // 只用 Win32 的 OpenProcess + WaitForSingleObject，不引 Tauri。
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut core::ffi::c_void;
            fn WaitForSingleObject(handle: *mut core::ffi::c_void, ms: u32) -> u32;
            fn CloseHandle(handle: *mut core::ffi::c_void) -> i32;
        }
        const SYNCHRONIZE: u32 = 0x0010_0000;
        const WAIT_OBJECT_0: u32 = 0;
        let handle = unsafe { OpenProcess(SYNCHRONIZE, 0, pid) };
        if handle.is_null() {
            // 打不开（进程已退出 / 权限不足）⇒ 视为已退出，继续。
            return true;
        }
        let ms = timeout.as_millis().min(u32::MAX as u128) as u32;
        let rc = unsafe { WaitForSingleObject(handle, ms) };
        unsafe { CloseHandle(handle) };
        rc == WAIT_OBJECT_0
    }
    #[cfg(not(windows))]
    {
        let _ = (pid, timeout);
        true
    }
}

/// 完整走一遍 helper 序列（决策 7）。
///
/// 返回进程退出码：成功 0、失败 1。
pub(crate) fn run_helper(args: &ApplyArgs) -> i32 {
    // 第 1 步：等父进程退出。
    if !wait_for_parent(args.parent_pid, PARENT_WAIT) {
        write_last_error("父进程 30 s 内未退出，放弃本次更新（未强制结束父进程）");
        return 1;
    }
    // 第 2–4 步。
    if let Err(e) = replace_exe(args) {
        // 失败时把旧 exe 拉起来，用户至少还能用。
        let _ = hp_media::hidden_command(&args.target).spawn();
        eprintln!("[apply-update] {e}");
        return 1;
    }
    // 第 5 步：拉起新 exe 并看护。工作目录 = 程序目录。
    let workdir = args
        .target
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_default();
    let spawned = hp_media::hidden_command(&args.target)
        .current_dir(&workdir)
        .spawn();
    let Ok(mut child) = spawned else {
        // 连启动都失败 ⇒ 立即回滚，别把用户留在"exe 换了但起不来"的状态。
        let _ = rollback(&args.target);
        write_last_error("新版本无法启动，已自动回滚");
        let _ = hp_media::hidden_command(&args.target).spawn();
        return 1;
    };
    if watchdog_ok(WATCHDOG) {
        // 成功：清掉回滚材料与暂存（此刻更新才算完成）。
        let _ = std::fs::remove_file(old_path(&args.target));
        let dir = updates_dir();
        let _ = std::fs::remove_file(dir.join("staging").join("pending.json"));
        let _ = std::fs::remove_file(dir.join("staging").join("pending.exe"));
        let _ = std::fs::remove_file(dir.join("apply-ok.json"));
        0
    } else {
        // 超时 ⇒ 杀掉刚拉起的进程，回滚，再拉旧版本。
        let _ = child.kill();
        let _ = child.wait();
        let _ = rollback(&args.target);
        write_last_error("新版本 60 s 内未报告启动成功，已自动回滚");
        let _ = hp_media::hidden_command(&args.target).spawn();
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn only_the_exact_flag_starts_helper_mode() {
        assert!(parse_args(&args(&["--version"])).is_none());
        assert!(parse_args(&args(&[])).is_none());
        // 正常启动没有参数
        assert!(parse_args(&args(&["--remote-debugging-port=1"])).is_none());
    }

    #[test]
    fn helper_args_parse_fully() {
        let a = parse_args(&args(&[
            "--apply-update",
            "--parent-pid",
            "4242",
            "--source",
            "C:/x/pending.exe",
            "--target",
            "C:/x/app.exe",
        ]))
        .expect("参数齐全时必须解析成功");
        assert_eq!(a.parent_pid, 4242);
        assert!(a.source.ends_with("pending.exe"));
        assert!(a.target.ends_with("app.exe"));
    }

    #[test]
    fn incomplete_helper_args_do_not_start_helper_mode() {
        // 少一个 --target：宁可回落正常启动，也不在半套参数下动用户的 exe。
        assert!(
            parse_args(&args(&[
                "--apply-update",
                "--parent-pid",
                "1",
                "--source",
                "s",
            ]))
            .is_none()
        );
        assert!(
            parse_args(&args(&[
                "--apply-update",
                "--parent-pid",
                "notanumber",
                "--source",
                "s",
                "--target",
                "t"
            ]))
            .is_none()
        );
        assert!(parse_args(&args(&["--apply-update", "--bogus", "1"])).is_none());
    }

    #[test]
    fn old_and_broken_paths_are_siblings() {
        let t = Path::new("C:/app/hamster-pouch-desktop.exe");
        assert!(
            old_path(t)
                .to_string_lossy()
                .ends_with("hamster-pouch-desktop.exe.old")
        );
        assert!(
            broken_path(t)
                .to_string_lossy()
                .ends_with("hamster-pouch-desktop.exe.broken")
        );
    }

    #[test]
    fn replace_and_rollback_move_files_atomically() {
        let dir = std::env::temp_dir().join("hp-apply-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("app.exe");
        let source = dir.join("pending.exe");
        std::fs::write(&target, b"OLD").unwrap();
        std::fs::write(&source, b"NEW").unwrap();

        let a = ApplyArgs {
            parent_pid: 0,
            source: source.clone(),
            target: target.clone(),
        };
        replace_exe(&a).expect("替换必须成功");
        assert_eq!(std::fs::read(&target).unwrap(), b"NEW");
        assert!(old_path(&target).exists(), "必须留下回滚材料");

        rollback(&target).expect("回滚必须成功");
        assert_eq!(
            std::fs::read(&target).unwrap(),
            b"OLD",
            "回滚后必须回到旧内容"
        );
        assert!(broken_path(&target).exists(), "残骸保留在 .broken");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
