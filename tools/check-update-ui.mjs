/**
 * 「关于」页自更新状态机的**源码级门禁**（RFC 0012 决策 11 / 12）。
 *
 * # 为什么这条要单独存在
 *
 * 真机验证（tools/real-about-update-verify.mjs）能证明的只是"网络不通时界面显示失败"，
 * 它**覆盖不到** `phaseFromStatus` 的 default 分支——因为调用链上后端在失败时根本不返回
 * status，前端 `catch` 直接落 error。我实测过：把 default 从 `"error"` 改成
 * `"latest"`，真机 7/7 照样全绿。
 *
 * 这条门禁补的正是那个洞：**未知状态绝不折叠成「已是最新」**。这不是风格问题——
 * 把「查不到」显示成「您已是最新」是在替用户做一个我们并不知道的断言，
 * 而用户会因此认为自己在最新版上，永远不去检查。
 *
 * 用法：node tools/check-update-ui.mjs
 * 退出码：0 通过 / 1 失败。
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const cases = [];
const check = (name, ok, detail) => cases.push({ name, ok, detail });

function read(rel) {
  return readFileSync(join(ROOT, rel), "utf8");
}

/** 取某个函数体（按大括号配平），够用即可，不做完整解析。 */
function bodyOf(src, signature) {
  const start = src.indexOf(signature);
  if (start < 0) return null;
  const open = src.indexOf("{", start);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  return null;
}

const about = read("apps/desktop/src/app_ui/settings/aboutUpdate.ts");
const panel = read("apps/desktop/src/app_ui/settings/AboutPanel.tsx");
const api = read("apps/desktop/src/app_ui/shared/api/update.ts");

// ① 未知状态落 error，不落 latest
const phaseBody = bodyOf(about, "export function phaseFromStatus");
check("phaseFromStatus 存在", phaseBody !== null);
if (phaseBody !== null) {
  const defaultBranch = /default:\s*return\s+"([a-z-]+)"/.exec(phaseBody);
  check(
    "未知 state 落到 error（绝不折叠成 latest）",
    defaultBranch !== null && defaultBranch[1] === "error",
    defaultBranch ? `default → ${defaultBranch[1]}` : "找不到 default 分支",
  );
  check("latest 只由后端的 latest 显式映射", /case\s+"latest":\s*return\s+"latest"/.test(phaseBody));
}

// ② 失败不写成已是最新：catch 分支必须落 error
const checkBody = bodyOf(panel, "const runCheck = useCallback");
check("runCheck 的 catch 落 error 态", checkBody !== null && /catch[\s\S]{0,400}setPhase\("error"\)/.test(checkBody));

// ③ 参数里没有地址与哈希（决策 5）
for (const fn of ["updateCheck", "updateStatus", "updateDownload", "updateApply", "updateRollback"]) {
  const call = new RegExp(`invokeApi<[^>]*>\\(` + '"' + fn.replace("update", "update_").toLowerCase() + '"' + "\\)");
  check(`${fn} 不传任何参数（决策 5：前端不得提供 URL 与哈希）`, call.test(api));
}

// ④ 回滚必须被 migrations 挡住（决策 8）
// 注意：canRollback 的返回类型里也带花括号（`{ migrations: boolean; ... }`），
// 用 bodyOf 按大括号配平会切在类型标注上。这里直接对**函数签名之后**的窗口断言，
// 判据仍然是"migrations 为真必须提前返回 false"这一条，不依赖切片精度。
const rbAt = about.indexOf("export function canRollback");
const rbWindow = rbAt < 0 ? "" : about.slice(rbAt, rbAt + 400);
check(
  "canRollback 在 migrations 为真时返回 false",
  /if\s*\(status\.migrations\)\s*return\s+false;/.test(rbWindow),
);

// ⑤ 主按钮语义（决策 11）
const paBody = bodyOf(about, "export function primaryAction");
check(
  "primaryAction：outdated→download、ready→apply、整包→open-release",
  paBody !== null &&
    /case\s+"outdated":\s*return\s+"download"/.test(paBody) &&
    /case\s+"ready":\s*return\s+"apply"/.test(paBody) &&
    /case\s+"full-package-required":\s*return\s+"open-release"/.test(paBody),
);

// ⑥ 决策 12 退役：不再从 GitHub API 挑版本
check(
  "旧 GitHub Releases 路径已不再被界面调用（决策 12 退役）",
  !panel.includes("checkForUpdate(") && !panel.includes("parseReleasesJson("),
);

for (const c of cases) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.detail ? " — " + c.detail : ""}`);
const failed = cases.filter((c) => !c.ok).length;
console.log(`\n[check-update-ui] ${cases.length - failed}/${cases.length} 通过`);
process.exit(failed ? 1 : 0);
