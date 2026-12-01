/**
 * VideoPreview.tsx
 * 视频预览组件
 *
 * 在原生播放器之上补两件事：
 * - 字幕：后端返回的 WebVTT 文本已转成 blob URL，挂到 <track>；
 * - 续播：打开时读取 KV 中的播放位置，播放中每 10 秒保存一次。
 */

import { useEffect, useRef } from 'react';
import { decodeFileName } from '@/utils';
import { useMediaSession } from '@/hooks/useMediaSession';
import { filesApi } from '@/services/api';

interface VideoPreviewProps {
  resolvedUrl: string;
  fileName?: string;
  fileId?: string;
  subtitleUrl?: string;
  onLoadError: () => void;
}

const SAVE_INTERVAL_MS = 10_000;

export function VideoPreview({ resolvedUrl, fileName, fileId, subtitleUrl, onLoadError }: VideoPreviewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastSavedAt = useRef(0);
  useMediaSession(videoRef, { title: fileName ? decodeFileName(fileName) : '视频', artist: 'OSSshelf' });

  // 续播：位置落在 5 秒后、结尾 5 秒前才恢复，避免几乎看完时又跳回去
  useEffect(() => {
    if (!fileId) return;
    let cancelled = false;
    filesApi
      .getProgress(fileId)
      .then((progress) => {
        if (cancelled || !progress || progress.position <= 5) return;
        const video = videoRef.current;
        if (!video) return;
        const apply = () => {
          if (video.duration && progress.position < video.duration - 5) {
            video.currentTime = progress.position;
          }
        };
        if (video.readyState >= 1) apply();
        else video.addEventListener('loadedmetadata', apply, { once: true });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [fileId, resolvedUrl]);

  const saveProgress = (force: boolean) => {
    const video = videoRef.current;
    if (!fileId || !video || !Number.isFinite(video.currentTime)) return;
    const now = Date.now();
    if (!force && now - lastSavedAt.current < SAVE_INTERVAL_MS) return;
    lastSavedAt.current = now;
    filesApi
      .saveProgress(fileId, video.currentTime, Number.isFinite(video.duration) ? video.duration : undefined)
      .catch(() => {});
  };

  return (
    <div className="flex items-center justify-center h-full">
      <video
        ref={videoRef}
        src={resolvedUrl}
        controls
        playsInline
        preload="metadata"
        className="max-w-full max-h-full"
        onError={onLoadError}
        onTimeUpdate={() => saveProgress(false)}
        onPause={() => saveProgress(true)}
        onEnded={() => {
          if (fileId) filesApi.saveProgress(fileId, 0).catch(() => {});
        }}
      >
        {subtitleUrl && (
          <track key={subtitleUrl} kind="subtitles" src={subtitleUrl} srcLang="zh" label="字幕" default />
        )}
      </video>
    </div>
  );
}
