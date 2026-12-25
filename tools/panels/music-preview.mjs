/**
 * 面板门禁分节 · 音乐预览面板（`musicpreview`）与跨面板联动断言。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { check, eqList } from "./harness.mjs";
import { ROOT, config } from "./shared.mjs";

export default async function run() {
  const viewMod = await import(
    pathToFileURL(
      join(ROOT, "apps/desktop/src/app_ui/panels/musicpreview/musicPreviewView.ts"),
    ).href
  );

  const spec = config.panelSpec("musicpreview");
  const coverSrc = readFileSync(
    join(ROOT, "apps/desktop/src/app_ui/panels/musicpreview/MusicCoverArt.tsx"),
    "utf8",
  );
  const cssSrc = readFileSync(
    join(ROOT, "apps/desktop/src/app_ui/panels/musicpreview/musicPreview.css"),
    "utf8",
  );
  const panelSrc = readFileSync(
    join(ROOT, "apps/desktop/src/app_ui/panels/musicpreview/MusicPreviewPanel.tsx"),
    "utf8",
  );
  const menuSrc = readFileSync(
    join(ROOT, "apps/desktop/src/app_ui/panels/musicpreview/MusicContextMenu.tsx"),
    "utf8",
  );
  const toolbarSrc = readFileSync(
    join(ROOT, "apps/desktop/src/app_ui/panels/musicpreview/MusicPreviewToolbar.tsx"),
    "utf8",
  );
  const mediaSelSrc = readFileSync(
    join(ROOT, "apps/desktop/src/app_ui/panels/mediaPreviewSelection.ts"),
    "utf8",
  );
  const executorSrc = readFileSync(
    join(ROOT, "apps/desktop/src/app_ui/core/blueprintExecutor.ts"),
    "utf8",
  );

  check(
    "musicpreview：已注册、hasClass=true、默认视图为 card 且支持 card/cover/list 三视图",
    (() => {
      const viewDecl = spec?.settings?.find((s) => s.key === "view");
      const vals = (viewDecl?.options ?? []).map((o) => o.value);
      return (
        config.BUILTIN_PANEL_IDS.includes("musicpreview") &&
        spec?.category === "media" &&
        spec?.hasClass === true &&
        viewDecl?.default === "card" &&
        eqList(vals, ["card", "cover", "list"])
      );
    })(),
  );

  check(
    "musicpreview：默认蓝图 v12 已接入 c_musicpreview / 双击播放音乐播放器 / 相册 music 标记联动",
    (() => {
      const bp = config.DEFAULT_BLUEPRINT;
      const hasNode = (key) => bp.nodes.some((n) => n.key === key);
      return (
        bp.default_version >= 12 &&
        hasNode("c_musicpreview") &&
        hasNode("k_mp_audio") &&
        hasNode("a_mp_play_music") &&
        hasNode("o_1_music") &&
        hasNode("o_1_music_show")
      );
    })(),
  );

  check(
    "musicpreview：封面容器采用 1:1 正方形比例（aspect-ratio: 1 / 1）",
    /aspect-ratio:\s*1\s*\/\s*1/.test(cssSrc) && /mup-cover/.test(coverSrc),
  );

  check(
    "musicpreview：蓝图事件上报带 panelId（musicpreview 与 media 不串线），executor 按 targetPanelId 分流",
    panelSrc.includes('panelId: "musicpreview"') &&
      mediaSelSrc.includes('panelId: "media"') &&
      executorSrc.includes('targetPanelId === "player"') &&
      executorSrc.includes('targetPanelId === "music"'),
  );

  check(
    "musicpreview：推送当前可见队列至 musicQueueStore，右键菜单与工具条使用 useDismissableLayer",
    panelSrc.includes("publishMusicQueue") &&
      menuSrc.includes("useDismissableLayer") &&
      toolbarSrc.includes("PreviewIconMenuButton"),
  );

  check(
    "musicpreview：纯逻辑（默认视图/时长格式化/范围自动跟随）",
    viewMod.normalizeMusicView(undefined) === "card" &&
      viewMod.formatMusicDuration(125_000) === "02:05" &&
      viewMod.formatMusicDuration(null) === "--:--" &&
      viewMod.resolveMusicEffectiveScope("auto", {
        albumId: "a1",
        sourceId: "s1",
        dirPath: "d",
      }) === "album" &&
      viewMod.resolveMusicEffectiveScope("auto", {
        albumId: null,
        sourceId: "s1",
        dirPath: "d",
      }) === "dir",
  );
}
