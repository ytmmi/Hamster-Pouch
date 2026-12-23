/**
 * 前端解码能力预判：使用 `navigator.mediaCapabilities.decodingInfo()` 预判
 * WebView2 原生硬解是否支持当前视频轨（例如 H.264 10-bit Hi10P 会提前判定为不支持）。
 */

import type { PlayerVideoTrack } from "../../shared/api/player";

export interface DecodeCapabilityResult {
  supported: boolean;
  powerEfficient: boolean;
  codecString: string | null;
}

/** 根据 ffprobe 视频轨信息构造 RFC 6381 codec string。 */
export function buildCodecString(track: PlayerVideoTrack): string | null {
  const codec = track.codec.toLowerCase();
  const depth = track.bit_depth ?? 8;
  const profile = (track.profile ?? "").toLowerCase();

  if (codec === "h264") {
    if (depth > 8 || profile.includes("high 10")) {
      return "avc1.6e0033"; // High 10 Profile
    }
    if (profile.includes("main")) return "avc1.4d4028";
    if (profile.includes("baseline")) return "avc1.42e01e";
    return "avc1.640028"; // High Profile
  }
  if (codec === "hevc" || codec === "h265") {
    return depth > 8 ? "hvc1.2.4.L153.B0" : "hvc1.1.6.L150.B0";
  }
  if (codec === "av1") {
    return depth > 8 ? "av01.0.12M.10" : "av01.0.08M.08";
  }
  if (codec === "vp9") {
    return depth > 8 ? "vp09.02.51.10" : "vp09.00.41.08";
  }
  if (codec === "vp8") {
    return "vp8";
  }
  return null;
}

/** 预判当前 WebView2 是否可原生/硬解播放指定视频轨。 */
export async function probeBrowserDecodeCapability(
  track: PlayerVideoTrack | null | undefined,
): Promise<DecodeCapabilityResult> {
  if (!track) {
    return { supported: true, powerEfficient: true, codecString: null };
  }
  const codecString = buildCodecString(track);
  // H.264 10-bit (Hi10P) 在 Chromium/WebView2 上普遍无硬解支持
  if (track.codec.toLowerCase() === "h264" && (track.bit_depth ?? 8) > 8) {
    return { supported: false, powerEfficient: false, codecString };
  }
  const mc = (navigator as Navigator & { mediaCapabilities?: MediaCapabilities }).mediaCapabilities;
  if (!mc || !codecString || !track.width || !track.height) {
    return { supported: true, powerEfficient: true, codecString };
  }
  try {
    const res = await mc.decodingInfo({
      type: "file",
      video: {
        contentType: `video/mp4; codecs="${codecString}"`,
        width: track.width,
        height: track.height,
        bitrate: Math.max(500_000, track.bit_rate ?? 4_000_000),
        framerate: Math.max(1, track.fps ?? 24),
      },
    });
    return {
      supported: res.supported,
      powerEfficient: res.powerEfficient,
      codecString,
    };
  } catch {
    return { supported: true, powerEfficient: true, codecString };
  }
}
