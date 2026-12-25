/**
 * 音乐播放器当前播放态广播通道（`music` → `musicpreview`）。
 *
 * 音乐预览据此在正在播放的曲目卡片 / 列表行上展示播放指示器。
 */

import { useSyncExternalStore } from "react";

import { createStore, type Store } from "./createStore";

export interface MusicPlaybackState {
  fileId: string | null;
  playing: boolean;
}

const store: Store<MusicPlaybackState> = createStore<MusicPlaybackState>({
  fileId: null,
  playing: false,
});

/** 更新当前音乐播放器的播放状态。 */
export function setMusicPlaybackState(fileId: string | null, playing: boolean): void {
  const prev = store.get();
  if (prev.fileId === fileId && prev.playing === playing) return;
  store.set({ fileId, playing });
}

/** 订阅当前音乐播放状态。 */
export function useMusicPlaybackState(): MusicPlaybackState {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
