/**
 * test_ui M4-6：媒体播放类型。
 *
 * 历史：这些类型描述的是 libmpv 子进程通道（`media_play` / `media_pause` /
 * `media_seek` / `media_process_status`）。该通道 2026-09 退役、休眠代码 D163 删除，
 * 对应命令在桥接层已不存在；本文件随之只剩壳、无任何调用方，D242 一并移除。
 *
 * 播放现在走播放器面板的 DOM `<video>`（`MediaPlayerPanel.tsx`）。
 */

/** media_play 返回 */
export interface MediaPlayResult {
  session_id: string;
}

/** media_process_status 返回 */
export interface MediaStatus {
  alive: boolean;
  pipe: string;
}

export interface MediaPlayArgs {
  repoId: string;
  fileId: string;
}

export interface MediaPauseArgs {
  sessionId: string;
  paused?: boolean;
}

export interface MediaSeekArgs {
  sessionId: string;
  positionMs: number;
}

export interface MediaStopArgs {
  sessionId: string;
}
