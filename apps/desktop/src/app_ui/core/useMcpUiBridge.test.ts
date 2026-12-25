import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  metadataToFileItem,
  normalizeViewerPanelId,
  parseMusicControlPayload,
  resolveRepoChangedId,
} from "./mcpUiBridgeHelpers.ts";

describe("useMcpUiBridge 纯函数", () => {
  it("normalizeViewerPanelId 仅接受 viewer 或回落 imageviewer", () => {
    assert.equal(normalizeViewerPanelId("viewer"), "viewer");
    assert.equal(normalizeViewerPanelId("imageviewer"), "imageviewer");
    assert.equal(normalizeViewerPanelId(undefined), "imageviewer");
    assert.equal(normalizeViewerPanelId("other"), "imageviewer");
  });

  it("resolveRepoChangedId 将空串或空白归一化为 null", () => {
    assert.equal(resolveRepoChangedId(""), null);
    assert.equal(resolveRepoChangedId("   "), null);
    assert.equal(resolveRepoChangedId(null), null);
    assert.equal(resolveRepoChangedId("repo-123"), "repo-123");
  });

  it("parseMusicControlPayload 校验合法动作与可选 timeSec", () => {
    assert.deepEqual(parseMusicControlPayload({ action: "play" }), { action: "play" });
    assert.deepEqual(parseMusicControlPayload({ action: "seek", timeSec: 42.5 }), {
      action: "seek",
      timeSec: 42.5,
    });
    assert.deepEqual(parseMusicControlPayload({ action: "next" }), { action: "next" });
    assert.deepEqual(parseMusicControlPayload({ action: "prev" }), { action: "prev" });
    assert.equal(parseMusicControlPayload({ action: "stop" }), null);
    assert.equal(parseMusicControlPayload(null), null);
  });

  it("metadataToFileItem 保留核心字段并提供默认空数组与 null 宽高", () => {
    const item = metadataToFileItem({
      id: "f1",
      source_id: "s1",
      relative_path: "a/b.png",
      media_type: "image",
      marks: ["book"],
      content_hash: null,
      size: 1024,
      mtime: "2026-12-25T00:00:00Z",
      verify_status: "ok",
      media_info_json: null,
      exif_json: null,
      width: null,
      height: null,
    });
    assert.equal(item.id, "f1");
    assert.deepEqual(item.marks, ["book"]);
    assert.equal(item.width, null);
    assert.equal(item.height, null);
  });
});
