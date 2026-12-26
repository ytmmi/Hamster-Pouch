/**
 * 程序图标的**三档回落**画面（D262 / 规划 §5.4）。
 *
 * | 档 | 来源 | 本文件的角色 |
 * | --- | --- | --- |
 * | ① 主 exe 的嵌入图标 | `program.icon` 返回的缓存文件路径 | 直接 `<img src={assetUrl(path)}>` |
 * | ② 目录里的图片 | 同上（后端已把它编码进同一份缓存） | 同上 |
 * | ③ **文字封面** | 前端画：程序名首字 + 由名字派生的稳定色相 | [`TextCover`] |
 *
 * **加载期绝不空白**：`path` 还没回来时立刻画第 ③ 档（文字封面），图片到了再替换。
 * 若先渲染一个灰块或空格子，用户在网络盘 / 大目录上会看到一片闪烁的洞——那正是
 * 规划 R2 明确否掉的现象（"图标缺失时有确定的回落画面，不是灰块"）。
 *
 * 色相复用图书预览 `textCoverHue` 的 FNV-1a 思路：**同名恒同色**，因此同一个程序
 * 在任何面板、任何会话里都是同一种颜色（不会每次刷新换一个色）。
 */

import { memo, useEffect, useState, type JSX } from "react";

import { patchProgramItem } from "../../core/programStore";
import { assetUrl } from "../../shared/assetUrl";
import { peekProgramIconPath, resolveProgramIconPath } from "../useProgramIcons";
import { PROGRAM_PLACEHOLDER } from "./programView";

/**
 * 由名字派生**稳定色相**（0–359）。
 *
 * FNV-1a 32 位：同名恒同色、异名大概率异色，且不需要持久化。与图书预览
 * `textCoverHue` 同一算法（那是本项目的既有口径，不另立一套）。
 */
export function textCoverHue(name: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i += 1) {
    hash ^= name.charCodeAt(i);
    // 乘 16777619 的 32 位截断写法（JS 的 `*` 会落到浮点，必须用 `Math.imul`）。
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 360;
}

/**
 * 文字封面（第 ③ 档）：首字 + 稳定色相的渐变底。
 *
 * 为什么取"首字"而不是"前两个字"：程序名里大量英文与日文，取两个字在窄图标的
 * 字号下会挤成一条；首字在任何语言下都读得出来。空白名回落 `—`（与全应用缺值同款）。
 */
export const TextCover = memo(function TextCover({
  name,
  size,
}: {
  name: string;
  size: number;
}): JSX.Element {
  const trimmed = name.trim();
  const letter = trimmed.length > 0 ? [...trimmed][0] : PROGRAM_PLACEHOLDER;
  const hue = textCoverHue(trimmed || PROGRAM_PLACEHOLDER);
  // 字号按边长取 42%：128 px 的图标上首字约 54 px，视觉重量与真实图标相当。
  const fontSize = Math.max(14, Math.round(size * 0.42));
  return (
    <span
      className="pp-icon-text"
      aria-hidden="true"
      style={{
        fontSize,
        color: `hsl(${hue} 92% 92%)`,
        background: `linear-gradient(140deg, hsl(${hue} 58% 42%), hsl(${(hue + 28) % 360} 62% 26%))`,
      }}
    >
      {letter}
    </span>
  );
});

/**
 * 程序图标：先画文字封面，取到缓存路径后换成真图。
 *
 * ## `refreshToken` 是**计数**，不是布尔
 *
 * 用户在右键菜单每点一次「刷新图标」，面板就把它那一格的 `refreshToken` 加一。
 * 因此这里必须把 token **原样**放进 `useEffect` 的依赖里——**不能**先折成
 * `(refreshToken ?? 0) > 0` 这样的布尔：
 *
 * | 做法 | 第 1 次刷新 | 第 2 次刷新 | 第 3 次刷新 |
 * | --- | --- | --- | --- |
 * | 依赖 `refreshToken`（正确） | 变化 → 重取 | 变化 → 重取 | 变化 → 重取 |
 * | 依赖布尔（D266 修掉的那版） | `false→true` 变化 → 重取 | **不变 → 不重取** | **不变 → 不重取** |
 *
 * 布尔版的症状是"第一次点有效、后面点都没反应"——它不报错，只是**静默失效**，
 * 而且恰好落在"图标生成失败（`icon_status = -1`）之后想再试一次"这个最需要它的场景里。
 *
 * `refresh` 只用来告诉**后端**"这次是用户显式要求的"（打破 `-1` 的不重试口径），
 * 它是布尔是因为命令参数就是布尔；依赖数组用的是 token 本身。
 */
export const ProgramIcon = memo(function ProgramIcon({
  repoId,
  fileId,
  name,
  size,
  showName,
  status,
  refreshToken,
}: {
  repoId: string;
  fileId: string;
  name: string;
  size: number;
  showName: boolean;
  /** `programs.icon_status`：`0` 未生成 / `1` 已生成 / `-1` 失败。 */
  status: number;
  /** 递增计数：**每次**变化都重取一次（见上面的表）。 */
  refreshToken?: number;
}): JSX.Element {
  const token = refreshToken ?? 0;
  // 后端参数是布尔（"这次是不是用户显式要求"），但**依赖用 token**。
  const refresh = token > 0;

  const [path, setPath] = useState<string | null>(() => {
    if (token === 0 && status === -1) return null;
    return peekProgramIconPath(repoId, fileId, token) ?? null;
  });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    // `-1` 且用户没要求刷新 → 不必再问后端（它也不重试）。直接画文字封面。
    if (token === 0 && status === -1) {
      setPath(null);
      setFailed(false);
      return;
    }
    let cancelled = false;
    setFailed(false);
    void (async () => {
      try {
        const nextPath = await resolveProgramIconPath(repoId, fileId, token);
        if (cancelled) return;
        setPath(nextPath);
        if (refresh && nextPath !== null && status !== 1) {
          patchProgramItem(fileId, { icon_status: 1 });
        }
      } catch {
        // 取图标失败**不是**面板的错误：它在回落链里，第 ③ 档恒可画。
        if (!cancelled) setPath(null);
      }
    })();
    return () => {
      cancelled = true;
    };
    // `token` 在依赖里：**每一次**递增都要重取（布尔会让第 2 次起全部失效）。
  }, [repoId, fileId, status, token, refresh]);

  const showImage = path !== null && !failed;
  const imgSrc = path !== null ? (token > 0 ? `${assetUrl(path)}?v=${token}` : assetUrl(path)) : "";
  return (
    <span className="pp-icon" style={{ width: size, height: size }}>
      {/* 图片与文字封面**同时存在**、用可见性切换：图片解码失败时立刻看见文字封面，
          不必等一次 state 更新（那会闪一帧空白）。 */}
      <span style={{ display: showImage ? "none" : "contents" }}>
        <TextCover name={name} size={size} />
      </span>
      {showImage && (
        <img
          className="pp-icon-img"
          src={imgSrc}
          alt=""
          width={size}
          height={size}
          decoding="async"
          draggable={false}
          onError={() => setFailed(true)}
        />
      )}
      {showName && (
        <span className="pp-icon-name" title={name}>
          {name}
        </span>
      )}
    </span>
  );
});
