//! **数据格式**检查与归一（D256）。
//!
//! 「格式陈旧」在真实开发数据里的样子（2026-12-04 实测，
//! `target/release/data/user/repos/00c37ce8…sqlite3`，1 124 行）：
//!
//! | 迹象 | 实测 | 处理 |
//! | --- | --- | --- |
//! | `color_refs.color_json` 无 `version` 字段（v1，6 色时代） | 14 行 | 删缓存，下次扫描 / 按需重算成 v2 |
//! | `files.subtype` 仍有值（D102 起该列废弃） | `book` 22 行 + `document` 14 行 | `book` 折算成标记，整列清空 |
//! | `thumb_status` 越界 | 0 行 | 归 0 |
//! | `mtime` 不是纳秒整数（早期 RFC 3339 文本） | 0 行 | 解析成纳秒 |
//! | `repo_meta.data_format_version` 缺席 | 是 | 跑完归一后盖章 |
//!
//! ## 为什么必须有一个总版本号
//!
//! 逐项判据（"有 `subtype` 就折算"）会**永远**在每次启动扫一遍全表。总版本号让"已经收敛过的库"
//! 在开仓时只付一次 `repo_meta` 查询：相等就整段跳过。版本只在**判据本身变了**（新增一项归一、
//! 或推迟的归一被实现）时才 +1——它描述的是"这些行经过哪些改写"，不是应用版本。
//!
//! ## 幂等与失败
//!
//! 每一步都写成"没有旧数据时什么都不做"，因此版本戳丢了（从旧备份恢复）也只是重跑一次空转。
//! 单步失败**不中断**其余步骤，但**整体不盖章**：下一次开仓会再来一遍，
//! 用户不会永久停在一个"一半新一半旧"的库上。

use std::path::Path;

use hp_core::HpResult;
use hp_media::PALETTE_FORMAT_VERSION;
use hp_repo::RepoDb;

/// 索引行数据格式的当前版本（`repo_meta.data_format_version`）。
///
/// **每新增一条归一判据就 +1**。历史：
/// - 1（2026-12-04）：`mtime` 形状 → 纳秒整数、旧调色板缓存清理、`subtype` 折算与清空、
///   `thumb_status` 归域。
pub const DATA_FORMAT_VERSION: i64 = 1;

/// 一次格式检查的结果（只用于日志与前端状态栏文案，不进命令返回值）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DataFormatReport {
    /// 开仓前库里记录的格式版本（`None` = 从没归一过）。
    pub previous_version: Option<i64>,
    /// 本轮归一后写入的版本。
    pub version: i64,
    /// 本轮是否真的执行了归一（`false` = 版本已是最新，整段跳过）。
    pub normalized: bool,
    /// 改写的时间戳行数。
    pub mtimes: u64,
    /// 丢弃的旧调色板缓存行数。
    pub palettes: u64,
    /// 从废弃 `subtype` 折算出的标记行数。
    pub subtype_marks: u64,
    /// 清空的废弃 `subtype` 列数。
    pub subtype_cleared: u64,
    /// 归域的 `thumb_status` 行数。
    pub thumb_status: u64,
    /// 归一过程中遇到的非致命错误（有值 ⇒ **不盖章**，下次开仓重试）。
    pub errors: Vec<String>,
}

impl DataFormatReport {
    /// 是否有任何一行被改写过（用于"什么都没变就别打扰用户"）。
    pub fn changed_rows(&self) -> u64 {
        self.mtimes + self.palettes + self.subtype_marks + self.subtype_cleared + self.thumb_status
    }
}

/// 检查并（必要时）归一仓库库的索引行格式；**在 `repo.open` 之后、任何后台任务之前调用**。
///
/// 返回的报告里 `errors` 非空表示有步骤失败——调用方只记日志，**不阻断开仓**：
/// 格式归一是卫生工作，不该让用户打不开库。
pub fn normalize_data_format(repo_path: &Path) -> HpResult<DataFormatReport> {
    let mut db = RepoDb::open(repo_path)?;
    let current = db.data_format_version()?;
    let mut report = DataFormatReport {
        previous_version: current,
        version: DATA_FORMAT_VERSION,
        ..DataFormatReport::default()
    };
    if current == Some(DATA_FORMAT_VERSION) {
        return Ok(report);
    }

    report.normalized = true;

    // ① 时间戳形状：早期实现写的是 RFC 3339 文本，现在的口径是 epoch 纳秒整数
    //    （`file_stat` 与遍历期的 `DirEntry::metadata` 都产出它）。认不出的形状原样保留——
    //    我们只改"确实知道该改成什么"的行。
    if let Err(e) = normalize_mtimes(&mut db, &mut report) {
        report.errors.push(format!("时间戳形状: {e}"));
    }

    // ② 调色板缓存：旧缓存是"6 色、无 version 字段"的产物。**锁定的色板是用户的判定权**
    //    （D82），不解析、不删、不动——与扫描路径同一条口径。
    if let Err(e) = normalize_palettes(&mut db, &mut report) {
        report.errors.push(format!("调色板缓存格式: {e}"));
    }

    // ③ 已废弃的 `files.subtype`：`book` 折算成 `file_marks`，整列清空（口径同迁移 0010）。
    if let Err(e) = normalize_subtype(&mut db, &mut report) {
        report.errors.push(format!("废弃 subtype 列: {e}"));
    }

    // ④ `thumb_status` 的取值域（0 / 1 / -1）。
    if let Err(e) = normalize_thumb_status(&mut db, &mut report) {
        report.errors.push(format!("缩略图状态取值域: {e}"));
    }

    // 只有全部步骤都成功才盖章：失败就留在旧版本上，下次开仓重来。
    if report.errors.is_empty() {
        db.set_data_format_version(DATA_FORMAT_VERSION)?;
    }
    Ok(report)
}

fn normalize_mtimes(db: &mut RepoDb, report: &mut DataFormatReport) -> HpResult<()> {
    let mut updates: Vec<(String, String)> = Vec::new();
    for (id, mtime) in db.list_indexed_mtimes()? {
        if let Some(nanos) = mtime_to_nanos(&mtime) {
            updates.push((id, nanos));
        }
    }
    report.mtimes = db.update_file_mtimes(&updates)?;
    Ok(())
}

fn normalize_palettes(db: &mut RepoDb, report: &mut DataFormatReport) -> HpResult<()> {
    let mut stale: Vec<String> = Vec::new();
    for (file_id, color_json) in db.list_color_ref_rows()? {
        if hp_media::palette_is_locked(&color_json) {
            continue;
        }
        if palette_version(&color_json) != Some(PALETTE_FORMAT_VERSION) {
            stale.push(file_id);
        }
    }
    report.palettes = db.delete_color_refs(&stale)?;
    Ok(())
}

fn normalize_subtype(db: &mut RepoDb, report: &mut DataFormatReport) -> HpResult<()> {
    let (marks, cleared) = db.normalize_legacy_subtype(hp_core::BOOK_MARK)?;
    report.subtype_marks = marks;
    report.subtype_cleared = cleared;
    Ok(())
}

fn normalize_thumb_status(db: &mut RepoDb, report: &mut DataFormatReport) -> HpResult<()> {
    report.thumb_status = db.normalize_thumb_status()?;
    Ok(())
}

/// 把索引里的时间文本换成 **epoch 纳秒十进制字符串**；已经是对的形式返回 `None`（不改写），
/// 认不出的形状也返回 `None`。
///
/// 判定顺序很关键：先按"全是 ASCII 数字"认纳秒，再尝试 RFC 3339。反过来会把
/// `2026-01-01T00:00:00Z` 里的数字片段误当成纳秒。
pub(crate) fn mtime_to_nanos(raw: &str) -> Option<String> {
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    if text.bytes().all(|b| b.is_ascii_digit()) {
        // 已经是纳秒整数：不改写。
        return None;
    }
    rfc3339_to_unix_nanos(text).map(|nanos| nanos.to_string())
}

/// RFC 3339（`2026-01-01T00:00:00Z` / 带小数秒 / 带 `+08:00` 偏移）→ epoch 纳秒。
///
/// 只实现这一种形状，不引 `time` 的解析特性：`hp-core` 的 `time` 依赖刻意只开 `formatting`
/// （D214 的口径），为一条启动期归一给它加 `parsing` 会把解析器带进每一处链接。
fn rfc3339_to_unix_nanos(text: &str) -> Option<i128> {
    if text.len() < 20 {
        return None;
    }
    if text.get(4..5)? != "-" || text.get(7..8)? != "-" || text.get(10..11)? != "T" {
        return None;
    }
    if text.get(13..14)? != ":" || text.get(16..17)? != ":" {
        return None;
    }
    let year: i128 = text.get(0..4)?.parse().ok()?;
    let month: i128 = text.get(5..7)?.parse().ok()?;
    let day: i128 = text.get(8..10)?.parse().ok()?;
    let hour: i128 = text.get(11..13)?.parse().ok()?;
    let minute: i128 = text.get(14..16)?.parse().ok()?;
    let second: i128 = text.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }

    // 小数秒（`.123456789`）：只认到纳秒，多余位数截断。
    let mut rest = text.get(19..)?;
    let mut nanos: i128 = 0;
    if let Some(fraction) = rest.strip_prefix('.') {
        let digits: String = fraction
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if digits.is_empty() {
            return None;
        }
        let mut padded = digits.clone();
        while padded.len() < 9 {
            padded.push('0');
        }
        nanos = padded.get(0..9)?.parse().ok()?;
        rest = fraction.get(digits.len()..)?;
    }

    // 时区：`Z` / `z` / `+HH:MM` / `-HH:MM`。
    let offset_minutes: i128 = match rest {
        "Z" | "z" => 0,
        other => {
            let sign: i128 = match other.get(0..1)? {
                "+" => 1,
                "-" => -1,
                _ => return None,
            };
            let offset_hours: i128 = other.get(1..3)?.parse().ok()?;
            let offset_mins: i128 = other.get(4..6)?.parse().ok()?;
            sign * (offset_hours * 60 + offset_mins)
        }
    };

    let days = days_from_civil(year, month, day);
    let seconds = days * 86_400 + hour * 3_600 + minute * 60 + second - offset_minutes * 60;
    Some(seconds * 1_000_000_000 + nanos)
}

/// 公历日期 → 自 1970-01-01 起的天数（Howard Hinnant 的 `days_from_civil`，无分支无表）。
fn days_from_civil(year: i128, month: i128, day: i128) -> i128 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// 调色板缓存 JSON 的 `version` 字段；没有该字段（v1）或解析失败返回 `None`。
pub(crate) fn palette_version(color_json: &str) -> Option<u32> {
    serde_json::from_str::<serde_json::Value>(color_json)
        .ok()?
        .get("version")?
        .as_u64()
        .and_then(|v| u32::try_from(v).ok())
}

#[cfg(test)]
mod tests {
    use super::{DATA_FORMAT_VERSION, mtime_to_nanos, palette_version};
    use hp_media::PALETTE_FORMAT_VERSION;

    #[test]
    fn epoch_nanos_text_is_left_alone_and_rfc3339_is_converted() {
        assert_eq!(
            mtime_to_nanos("1700000000000000000"),
            None,
            "已经是纳秒整数：不改写"
        );
        // 2026-01-01T00:00:00Z = 1767225600 秒。
        assert_eq!(
            mtime_to_nanos("2026-01-01T00:00:00Z").as_deref(),
            Some("1767225600000000000")
        );
        assert_eq!(
            mtime_to_nanos("2026-01-01T00:00:00.5Z").as_deref(),
            Some("1767225600500000000")
        );
        // 东八区 08:00 = UTC 00:00。
        assert_eq!(
            mtime_to_nanos("2026-01-01T08:00:00+08:00").as_deref(),
            Some("1767225600000000000")
        );
        // 认不出的形状保持原样（返回 None = 不改写）。
        assert_eq!(mtime_to_nanos("2026-01-01 00:00:00"), None);
        assert_eq!(mtime_to_nanos(""), None);
        assert_eq!(mtime_to_nanos("不是时间"), None);
    }

    #[test]
    fn palette_version_is_read_from_json() {
        assert_eq!(
            palette_version(
                &serde_json::json!({
                    "version": PALETTE_FORMAT_VERSION,
                    "colors": [],
                    "locked": false
                })
                .to_string()
            ),
            Some(PALETTE_FORMAT_VERSION)
        );
        assert_eq!(
            palette_version(&serde_json::json!({"colors": ["#ffffff"]}).to_string()),
            None,
            "v1 没有 version 字段"
        );
        assert_eq!(palette_version("坏数据"), None);
    }

    /// `repo_meta` 缺席时读到的是 `None`，但即便有人把戳写成 0 也不该被当成"已归一"。
    /// 版本必须从 1 起——这条在**编译期**钉住（写成运行期断言会因为操作数是常量而被 clippy 拒）。
    const _: () = assert!(DATA_FORMAT_VERSION > 0);
}
