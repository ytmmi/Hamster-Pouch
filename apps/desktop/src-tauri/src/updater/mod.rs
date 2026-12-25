//! 程序自更新（RFC 0012 / D152）——决策 1、2、3、4、5 的纯逻辑。
//!
//! 本模块只做「不碰网络、不碰文件系统」的判定：
//!
//! - 解析线上 manifest（`latest.json`）并逐项校验；
//! - URL 白名单（只接受 https + `github.com` + 固定路径前缀）；
//! - 版本比较（只比 `X.Y.Z`，后缀与第四段不参与，与 D230 / D140 口径一致）；
//! - `assets_rev` 内容指纹的计算与比较；
//! - 把上面几项收敛成一条**唯一的**决策。
//!
//! # 为什么判定必须在这里、而不在命令里
//!
//! 决策 5 要求「前端不得提供 URL 与哈希」：`csp: null` 下一次 XSS 就能调任意命令，
//! 若 `update.download` 接受前端传入的地址与哈希，攻击者传一份自洽的 (url, sha256)
//! 就能让应用下载并安装任意 exe。所以白名单与哈希**来源**全部写死在 Rust。
//! 把这些判据做成纯函数，才能在没有任何网络的环境里逐条断言。

use std::fmt;

pub(crate) mod apply;
pub(crate) mod download;

/// 线上 manifest 的固定地址（决策 2：仓库根 `latest.json`，走 raw.githubusercontent.com）。
pub(crate) const MANIFEST_URL: &str =
    "https://raw.githubusercontent.com/ytmmi/Hamster-Pouch/main/latest.json";

/// 允许下载的主机（决策 3 第 1 条）。
pub(crate) const ALLOWED_HOST: &str = "github.com";

/// 允许下载的路径前缀（决策 3 第 1 条）。
pub(crate) const ALLOWED_PATH_PREFIX: &str = "/ytmmi/Hamster-Pouch/releases/download/";

/// 下载前要求的最小剩余空间（决策 6）。
pub(crate) const MIN_FREE_BYTES: u64 = 25 * 1024 * 1024;

/// 更新判定失败的原因。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum UpdateError {
    /// manifest 拉不到 / 非 2xx / JSON 不合法。
    ManifestUnavailable(String),
    /// manifest 字段不合法（schema、版本串、哈希形状、URL 白名单）。
    ManifestInvalid(String),
    /// 下载或校验失败。
    Download(String),
    /// 落地（替换 exe）失败。
    ///
    /// **本批尚未产生**：`update.apply` / `update.rollback` 属 RFC 0012 的下一批
    /// （契约 §3.20 标「契约先行」）。错误码与文案先定下来，是因为它与
    /// `Download` 同属「已经在更新流程里」的失败，前端要按它渲染不同的引导文案；
    /// 等落地侧接上时这里是唯一需要改的地方。
    #[allow(dead_code)]
    Apply(String),
}

impl fmt::Display for UpdateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ManifestUnavailable(m) => write!(f, "检查更新失败：{m}"),
            Self::ManifestInvalid(m) => write!(f, "更新清单不合法：{m}"),
            Self::Download(m) => write!(f, "下载更新失败：{m}"),
            Self::Apply(m) => write!(f, "安装更新失败：{m}"),
        }
    }
}

impl UpdateError {
    /// 前端按 `code` 走 i18n 的闭集码（D27 / D76）。
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::ManifestUnavailable(_) => "update_unavailable",
            Self::ManifestInvalid(_) => "update_invalid_manifest",
            Self::Download(_) => "update_download_failed",
            Self::Apply(_) => "update_apply_failed",
        }
    }
}

/// 线上 manifest 的一条下载资产。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ManifestAsset {
    pub url: String,
    pub size: Option<u64>,
    pub sha256: String,
}

/// 允许随自更新差异替换的附属核心组件白名单（防止路径穿越）。
pub(crate) const ALLOWED_COMPONENTS: [&str; 2] = ["hp-doc-worker.exe", "hp_heif.dll"];

/// 线上 manifest 中的一条附属组件（`hp-doc-worker.exe` / `hp_heif.dll`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ManifestComponent {
    pub name: String,
    pub url: String,
    pub size: Option<u64>,
    pub sha256: String,
}

/// 线上 `latest.json`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Manifest {
    pub schema: u32,
    pub version: String,
    pub published_at: String,
    pub exe: ManifestAsset,
    pub full_package: ManifestAsset,
    pub lite_package: Option<ManifestAsset>,
    pub components: Vec<ManifestComponent>,
    pub assets_rev: String,
    pub migrations: bool,
    pub notes_url: Option<String>,
}

impl Manifest {
    /// 解析并**逐项**校验。
    ///
    /// 解析与校验合在一起：任何一项不过都不该产生一个"部分可用"的 manifest，
    /// 否则后续每一步都要重新怀疑字段。
    pub(crate) fn parse(raw: &str) -> Result<Self, UpdateError> {
        let v: serde_json::Value = serde_json::from_str(raw)
            .map_err(|e| UpdateError::ManifestInvalid(format!("JSON 解析失败：{e}")))?;

        let schema = v.get("schema").and_then(|x| x.as_u64()).unwrap_or(0);
        if schema != 1 {
            return Err(UpdateError::ManifestInvalid(format!(
                "schema 必须是 1，实际 {schema}"
            )));
        }

        let version = require_str(&v, "version")?;
        parse_version_triplet(&version)
            .map_err(|e| UpdateError::ManifestInvalid(format!("version：{e}")))?;

        let published_at = require_str(&v, "published_at")?;
        let assets_rev = require_str(&v, "assets_rev")?;
        validate_assets_rev(&assets_rev)?;

        let exe = parse_asset(v.get("exe"), "exe")?;
        let full_package = parse_asset(v.get("full_package"), "full_package")?;

        // 决策 3 第 1 条：下载用的地址必须过白名单。
        validate_download_url(&exe.url)?;
        validate_download_url(&full_package.url)?;

        let lite_package = match v.get("lite_package") {
            Some(val) if !val.is_null() => {
                let asset = parse_asset(Some(val), "lite_package")?;
                validate_download_url(&asset.url)?;
                Some(asset)
            }
            _ => None,
        };

        let mut components = Vec::new();
        if let Some(arr) = v.get("components").and_then(|x| x.as_array()) {
            for (idx, item) in arr.iter().enumerate() {
                let label = format!("components[{idx}]");
                let name = item
                    .get("name")
                    .and_then(|x| x.as_str())
                    .ok_or_else(|| UpdateError::ManifestInvalid(format!("{label}.name 缺失")))?
                    .to_string();
                if !ALLOWED_COMPONENTS.contains(&name.as_str()) {
                    return Err(UpdateError::ManifestInvalid(format!(
                        "{label}.name 不在允许列表中：{name}"
                    )));
                }
                let asset = parse_asset(Some(item), &label)?;
                validate_download_url(&asset.url)?;
                components.push(ManifestComponent {
                    name,
                    url: asset.url,
                    size: asset.size,
                    sha256: asset.sha256,
                });
            }
        }

        let migrations = v
            .get("migrations")
            .and_then(|x| x.as_bool())
            .unwrap_or(false);
        let notes_url = v
            .get("notes_url")
            .and_then(|x| x.as_str())
            .map(|s| s.to_string());

        Ok(Self {
            schema: schema as u32,
            version,
            published_at,
            exe,
            full_package,
            lite_package,
            components,
            assets_rev,
            migrations,
            notes_url,
        })
    }
}

fn require_str(v: &serde_json::Value, key: &str) -> Result<String, UpdateError> {
    match v.get(key).and_then(|x| x.as_str()) {
        Some(s) if !s.trim().is_empty() => Ok(s.to_string()),
        _ => Err(UpdateError::ManifestInvalid(format!("缺少字段 {key}"))),
    }
}

fn parse_asset(
    value: Option<&serde_json::Value>,
    label: &str,
) -> Result<ManifestAsset, UpdateError> {
    let v = value.ok_or_else(|| UpdateError::ManifestInvalid(format!("缺少字段 {label}")))?;
    let url = v
        .get("url")
        .and_then(|x| x.as_str())
        .ok_or_else(|| UpdateError::ManifestInvalid(format!("{label}.url 缺失")))?
        .to_string();
    let sha256 = v
        .get("sha256")
        .and_then(|x| x.as_str())
        .ok_or_else(|| UpdateError::ManifestInvalid(format!("{label}.sha256 缺失")))?
        .to_string();
    if !is_sha256_hex(&sha256) {
        return Err(UpdateError::ManifestInvalid(format!(
            "{label}.sha256 必须是 64 位小写十六进制"
        )));
    }
    let size = v.get("size").and_then(|x| x.as_u64());
    Ok(ManifestAsset { url, size, sha256 })
}

/// `sha256` 形状：64 位小写十六进制。
pub(crate) fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// `assets_rev` 形状：16 位小写十六进制（决策 4）。
pub(crate) fn validate_assets_rev(s: &str) -> Result<(), UpdateError> {
    if s.len() == 16 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        Ok(())
    } else {
        Err(UpdateError::ManifestInvalid(
            "assets_rev 必须是 16 位小写十六进制".to_string(),
        ))
    }
}

/// 决策 3 第 1 条的白名单，按**字符串**判定（不解析成 URL 对象）。
///
/// 逐字符比对前缀是**最容易审计**的写法：任何不以 `https://github.com/` 开头的串
/// 一律拒绝。`github.com.evil.com` 会被拦下，因为要求主机名后**紧跟** `/`。
pub(crate) fn validate_download_url(url: &str) -> Result<(), UpdateError> {
    let rest = url
        .strip_prefix("https://")
        .ok_or_else(|| UpdateError::ManifestInvalid("下载地址必须是 https".to_string()))?;
    let (host, path) = rest
        .split_once('/')
        .ok_or_else(|| UpdateError::ManifestInvalid("下载地址缺少路径".to_string()))?;
    if !host.eq_ignore_ascii_case(ALLOWED_HOST) {
        return Err(UpdateError::ManifestInvalid(format!(
            "下载地址主机必须是 {ALLOWED_HOST}，实际 {host}"
        )));
    }
    let path = format!("/{path}");
    if !path.starts_with(ALLOWED_PATH_PREFIX) {
        return Err(UpdateError::ManifestInvalid(format!(
            "下载地址路径必须以 {ALLOWED_PATH_PREFIX} 开头"
        )));
    }
    Ok(())
}

/// 版本比较只看 `X.Y.Z`；预发布后缀与第四段一律不参与（D230 / D140）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct VersionTriplet {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
}

/// 解析 `X.Y.Z` / `X.Y.Z.A` / `X.Y.Z-beta` / `X.Y.Z.A-Alpha` 的数字三段。
///
/// 第四段与后缀都被接受但**丢弃**：线上永远没有第四段对应的产物。
pub(crate) fn parse_version_triplet(raw: &str) -> Result<VersionTriplet, String> {
    let s = raw.trim();
    if s.is_empty() {
        return Err("版本串为空".to_string());
    }
    let core = s.split('+').next().unwrap_or(s);
    let core = core.split('-').next().unwrap_or(core);
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() < 3 {
        return Err(format!("版本串至少需要三段数字：{s}"));
    }
    let mut nums = Vec::with_capacity(3);
    for p in parts.iter().take(3) {
        let n = p
            .parse::<u64>()
            .map_err(|_| format!("版本段不是数字：{p}"))?;
        nums.push(n);
    }
    // 第四段若存在必须是数字（形状校验），但不参与比较。
    if let Some(fourth) = parts.get(3) {
        fourth
            .parse::<u64>()
            .map_err(|_| format!("第四段不是数字：{fourth}"))?;
    }
    Ok(VersionTriplet {
        major: nums[0],
        minor: nums[1],
        patch: nums[2],
    })
}

/// `assets_rev` 的内容指纹（决策 4）。
///
/// 只纳入路径、字节数、内容哈希；**不纳入 mtime、不纳入 BUILD-INFO.txt**
/// （那两样每次构建都变，会让「资产没变」被误判成「资产变了」）。
pub(crate) fn compute_assets_rev(entries: &[(String, u64, String)]) -> String {
    let mut lines: Vec<String> = entries
        .iter()
        .map(|(path, size, hash)| format!("{path}:{size}:{hash}\n"))
        .collect();
    lines.sort();
    let joined = lines.concat();
    let digest = sha256_hex(joined.as_bytes());
    digest[..16].to_string()
}

/// 单文件的 sha256（小写十六进制）。
pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(bytes);
    let out = h.finalize();
    let mut s = String::with_capacity(64);
    for b in out {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

/// 更新走哪条路（决策 1 的**唯一**判定规则）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum UpdateAction {
    /// 已是最新（manifest 版本 ≤ 当前版本）。
    Latest,
    /// exe 原地更新。
    ExeOnly,
    /// 资产变了 ⇒ 只能整包（只给 Release 页链接，不下载 exe）。
    FullPackageRequired,
}

/// 本地资产指纹的读取结果（决策 4 的三种状态）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum LocalAssetsRev {
    /// 读到了指纹（随包 `data/system/assets-rev.txt`）。
    Known(String),
    /// 没有该文件：开发构建没跑过 package-build ⇒ 跳过比对、不误报整包。
    Unknown,
}

/// 把 manifest 与本地状态收敛成**一条**决策（决策 1）。
///
/// 顺序不可交换：先比版本（不高就没必要看资产），再比资产指纹。
/// 资产指纹**不等即提示**，不分新旧方向。
pub(crate) fn decide(
    manifest: &Manifest,
    current_version: &str,
    local_assets: &LocalAssetsRev,
) -> UpdateAction {
    let remote = match parse_version_triplet(&manifest.version) {
        Ok(v) => v,
        Err(_) => return UpdateAction::Latest,
    };
    let local = match parse_version_triplet(current_version) {
        Ok(v) => v,
        Err(_) => return UpdateAction::Latest,
    };
    if remote <= local {
        return UpdateAction::Latest;
    }
    match local_assets {
        LocalAssetsRev::Unknown => UpdateAction::ExeOnly,
        LocalAssetsRev::Known(rev) => {
            if rev == &manifest.assets_rev {
                UpdateAction::ExeOnly
            } else {
                UpdateAction::FullPackageRequired
            }
        }
    }
}

// ── 网络（决策 2 / 决策 3）：唯一允许发请求的地方 ──

/// 拉取并解析线上 manifest。
///
/// 用 ureq（阻塞 + 系统证书库）而不是 reqwest：本仓连 tokio 都没有，
/// 不能为了一次开机检查把整个异步运行时拖进一个纯桌面应用（决策 3）。
/// **允许 302 跳转且不校验跳转目标**——真实资产落在 objects.githubusercontent.com，
/// 而哈希是钉死的，跳到别处也拿不到能过校验的字节。
pub(crate) fn fetch_manifest() -> Result<Manifest, UpdateError> {
    fetch_manifest_from(MANIFEST_URL)
}

/// 可注入地址的版本（只为让端到端用例能指向本地假服务，生产一律走 MANIFEST_URL）。
///
/// 安全边界不变：**最终下载地址仍要过 validate_download_url 白名单**，
/// 这里放宽的只是「去哪儿读清单」，而那一段由写死的常量喂给生产路径。
pub(crate) fn fetch_manifest_from(url: &str) -> Result<Manifest, UpdateError> {
    let agent = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(20)))
        .build()
        .new_agent();
    let raw = match agent.get(url).call() {
        Ok(mut resp) => {
            let status = resp.status();
            if !status.is_success() {
                return Err(UpdateError::ManifestUnavailable(format!("HTTP {status}")));
            }
            resp.body_mut()
                .read_to_string()
                .map_err(|e| UpdateError::ManifestUnavailable(format!("读取响应失败：{e}")))?
        }
        Err(e) => return Err(UpdateError::ManifestUnavailable(e.to_string())),
    };
    Manifest::parse(&raw)
}
#[cfg(test)]
mod tests {
    use super::*;

    fn sha(ch: char) -> String {
        std::iter::repeat_n(ch, 64).collect()
    }

    fn sample_json() -> String {
        format!(
            r#"{{"schema":1,"version":"0.1.14-beta","published_at":"2026-11-10T12:00:00Z",
            "exe":{{"url":"https://github.com/ytmmi/Hamster-Pouch/releases/download/v0.1.14-beta/hamster-pouch-desktop.exe","size":49016832,"sha256":"{}"}},
            "full_package":{{"url":"https://github.com/ytmmi/Hamster-Pouch/releases/download/v0.1.14-beta/game.zip","sha256":"{}"}},
            "assets_rev":"0123456789abcdef","migrations":true,
            "notes_url":"https://github.com/ytmmi/Hamster-Pouch/releases/tag/v0.1.14-beta"}}"#,
            sha('a'),
            sha('b')
        )
    }

    #[test]
    fn manifest_parses_the_documented_shape() {
        let m = Manifest::parse(&sample_json()).expect("样例必须能解析");
        assert_eq!(m.schema, 1);
        assert_eq!(m.version, "0.1.14-beta");
        assert_eq!(m.exe.size, Some(49016832));
        assert!(m.migrations);
        assert_eq!(m.assets_rev, "0123456789abcdef");
    }

    #[test]
    fn manifest_rejects_bad_schema_and_shapes() {
        let raw = sample_json().replace(r#""schema":1"#, r#""schema":2"#);
        assert!(Manifest::parse(&raw).is_err(), "schema 只接受 1");

        let raw = sample_json().replace("0123456789abcdef", "0123456789ABCDEF");
        assert!(Manifest::parse(&raw).is_err(), "assets_rev 必须小写");

        let raw = sample_json().replace(&sha('a'), &"A".repeat(64));
        assert!(Manifest::parse(&raw).is_err(), "sha256 必须小写");

        let raw = sample_json().replace("0.1.14-beta", "0.1");
        assert!(Manifest::parse(&raw).is_err(), "版本必须至少三段");
    }

    #[test]
    fn download_url_whitelist_blocks_lookalikes() {
        assert!(
            validate_download_url(
                "https://github.com/ytmmi/Hamster-Pouch/releases/download/v1/x.exe"
            )
            .is_ok()
        );
        assert!(
            validate_download_url(
                "https://github.com.evil.example/ytmmi/Hamster-Pouch/releases/download/v1/x.exe"
            )
            .is_err(),
            "github.com.evil.example 必须被拦下"
        );
        assert!(
            validate_download_url(
                "http://github.com/ytmmi/Hamster-Pouch/releases/download/v1/x.exe"
            )
            .is_err()
        );
        assert!(
            validate_download_url("https://github.com/other/repo/releases/download/v1/x.exe")
                .is_err()
        );
        assert!(
            validate_download_url("https://github.com/ytmmi/Hamster-Pouch/raw/main/x.exe").is_err()
        );
    }

    #[test]
    fn version_triplet_ignores_fourth_segment_and_suffix() {
        let a = parse_version_triplet("0.1.1.15-Alpha").unwrap();
        let b = parse_version_triplet("0.1.1-beta").unwrap();
        assert_eq!(a, b, "第四段与后缀不参与比较");
        assert!(parse_version_triplet("0.1.2").unwrap() > b);
        assert!(parse_version_triplet("1.0.0").is_ok());
        assert!(parse_version_triplet("0.1").is_err());
        assert!(parse_version_triplet("0.1.x").is_err());
        assert!(parse_version_triplet("0.1.1.notanumber").is_err());
    }

    #[test]
    fn decide_is_the_single_rule() {
        let m = Manifest::parse(&sample_json()).unwrap();
        assert_eq!(
            decide(
                &m,
                "0.1.20.1-Alpha",
                &LocalAssetsRev::Known("ffffffffffffffff".into())
            ),
            UpdateAction::Latest
        );
        assert_eq!(
            decide(&m, "0.1.1-beta", &LocalAssetsRev::Unknown),
            UpdateAction::ExeOnly
        );
        assert_eq!(
            decide(
                &m,
                "0.1.1-beta",
                &LocalAssetsRev::Known("0123456789abcdef".into())
            ),
            UpdateAction::ExeOnly
        );
        assert_eq!(
            decide(
                &m,
                "0.1.1-beta",
                &LocalAssetsRev::Known("fedcba9876543210".into())
            ),
            UpdateAction::FullPackageRequired
        );
    }

    #[test]
    fn assets_rev_is_order_insensitive_and_content_addressed() {
        let a = vec![
            ("external-cli/ffmpeg/a.exe".to_string(), 10u64, sha('1')),
            (
                "plugins/system/b/plugin.manifest".to_string(),
                20u64,
                sha('2'),
            ),
        ];
        let mut b = a.clone();
        b.reverse();
        assert_eq!(
            compute_assets_rev(&a),
            compute_assets_rev(&b),
            "排序后必须与输入顺序无关"
        );

        let mut c = a.clone();
        c[0].1 = 11;
        assert_ne!(compute_assets_rev(&a), compute_assets_rev(&c));

        let rev = compute_assets_rev(&a);
        assert_eq!(rev.len(), 16);
        assert!(rev.bytes().all(|x| matches!(x, b'0'..=b'9' | b'a'..=b'f')));
    }

    #[test]
    fn manifest_parses_components_and_lite_package_and_rejects_bad_names() {
        let base = "https://github.com/ytmmi/Hamster-Pouch/releases/download/v0.1.2-beta";
        let valid = serde_json::json!({
            "schema": 1,
            "version": "0.1.2-beta",
            "published_at": "2026-12-25T00:00:00Z",
            "exe": { "url": format!("{base}/hamster-pouch-desktop.exe"), "size": 100, "sha256": sha('a') },
            "full_package": { "url": format!("{base}/Hamster-Pouch-v0.1.2-beta-Windows-x64-Portable-Full.zip"), "sha256": sha('b') },
            "lite_package": { "url": format!("{base}/Hamster-Pouch-v0.1.2-beta-Windows-x64-Portable-Lite.zip"), "sha256": sha('c') },
            "components": [
                { "name": "hp-doc-worker.exe", "url": format!("{base}/hp-doc-worker.exe"), "size": 50, "sha256": sha('d') },
                { "name": "hp_heif.dll", "url": format!("{base}/hp_heif.dll"), "size": 60, "sha256": sha('e') }
            ],
            "assets_rev": "0123456789abcdef",
            "migrations": false
        });
        let parsed = Manifest::parse(&valid.to_string()).expect("valid manifest must parse");
        assert_eq!(parsed.components.len(), 2);
        assert!(parsed.lite_package.is_some());

        let evil = serde_json::json!({
            "schema": 1,
            "version": "0.1.2-beta",
            "published_at": "2026-12-25T00:00:00Z",
            "exe": { "url": format!("{base}/hamster-pouch-desktop.exe"), "size": 100, "sha256": sha('a') },
            "full_package": { "url": format!("{base}/Hamster-Pouch-v0.1.2-beta-Windows-x64-Portable-Full.zip"), "sha256": sha('b') },
            "components": [
                { "name": "../evil.dll", "url": format!("{base}/evil.dll"), "size": 10, "sha256": sha('f') }
            ],
            "assets_rev": "0123456789abcdef"
        });
        assert!(Manifest::parse(&evil.to_string()).is_err());
    }
}
