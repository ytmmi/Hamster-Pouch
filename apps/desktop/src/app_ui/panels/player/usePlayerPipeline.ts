/**
 * 媒体播放器 WebGPU 视频管线 React 接线 Hook：
 * 负责将 `VideoPipelineController` 挂载到舞台容器、同步参数与可见性、并在不可用时回退 DOM `<video>`。
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  createVideoPipeline,
  type VideoPipelineController,
} from "../../render/video/videoPipeline";
import {
  EMPTY_VIDEO_TELEMETRY,
  type VideoPipelineConfig,
  type VideoPipelineTelemetry,
} from "../../render/video/types";

export interface UsePlayerPipelineOptions {
  hostRef: RefObject<HTMLDivElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  active: boolean;
  visible: boolean;
  videoKey: string | null;
  config: VideoPipelineConfig;
}

export function usePlayerPipeline({
  hostRef,
  videoRef,
  active,
  visible,
  videoKey,
  config,
}: UsePlayerPipelineOptions) {
  const controllerRef = useRef<VideoPipelineController | null>(null);
  const configRef = useRef(config);
  configRef.current = config;

  const [telemetry, setTelemetry] = useState<VideoPipelineTelemetry>(EMPTY_VIDEO_TELEMETRY);
  const [gpuActive, setGpuActive] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    const video = videoRef.current;
    if (!active || !host || !video) {
      controllerRef.current?.destroy();
      controllerRef.current = null;
      setGpuActive(false);
      setTelemetry(EMPTY_VIDEO_TELEMETRY);
      return;
    }

    const controller = createVideoPipeline(host, video, configRef.current, {
      onTelemetry: (next) => {
        setTelemetry(next);
        setGpuActive(next.backend === "webgpu");
      },
      onFallbackToDom: () => {
        setGpuActive(false);
      },
    });
    controllerRef.current = controller;
    controller.setVisible(visible);

    return () => {
      controller.destroy();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
      setGpuActive(false);
    };
  }, [active, hostRef, videoRef]);

  // 换源 / Seek 重建 URL 时清空帧节拍历史并仅触发单帧重绘，不销毁重建 GPUDevice 与管线
  useEffect(() => {
    if (active && videoKey) {
      controllerRef.current?.resetTemporalHistory();
      controllerRef.current?.redrawPaused();
    }
  }, [active, videoKey]);

  useEffect(() => {
    controllerRef.current?.updateConfig(config);
  }, [config]);

  useEffect(() => {
    controllerRef.current?.setVisible(visible);
  }, [visible]);

  const redrawPaused = useCallback(() => {
    controllerRef.current?.redrawPaused();
  }, []);

  const resetTemporalHistory = useCallback(() => {
    controllerRef.current?.resetTemporalHistory();
  }, []);

  const captureGpuFrame = useCallback(async (): Promise<HTMLCanvasElement | null> => {
    if (!controllerRef.current) return null;
    return controllerRef.current.captureFrameToCanvas();
  }, []);

  return {
    telemetry,
    gpuActive,
    redrawPaused,
    resetTemporalHistory,
    captureGpuFrame,
  };
}
