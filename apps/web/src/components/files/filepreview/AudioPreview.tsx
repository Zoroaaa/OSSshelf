/**
 * AudioPreview.tsx
 * 音频预览组件
 *
 * 与视频共用播放进度能力：打开续播、播放中节流保存、播完清零。
 */

import { useEffect, useRef } from 'react';
import { Volume2 } from 'lucide-react';
import { decodeFileName } from '@/utils';
import { useMediaSession } from '@/hooks/useMediaSession';
import { filesApi } from '@/services/api';

interface AudioPreviewProps {
  resolvedUrl: string;
  fileName: string;
  fileId?: string;
  onLoadError: () => void;
}

const SAVE_INTERVAL_MS = 10_000;

export function AudioPreview({ resolvedUrl, fileName, fileId, onLoadError }: AudioPreviewProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastSavedAt = useRef(0);
  const title = decodeFileName(fileName);
  useMediaSession(audioRef, { title, artist: 'OSSshelf' });

  useEffect(() => {
    if (!fileId) return;
    let cancelled = false;
    filesApi
      .getProgress(fileId)
      .then((progress) => {
        if (cancelled || !progress || progress.position <= 5) return;
        const audio = audioRef.current;
        if (!audio) return;
        const apply = () => {
          if (audio.duration && progress.position < audio.duration - 5) {
            audio.currentTime = progress.position;
          }
        };
        if (audio.readyState >= 1) apply();
        else audio.addEventListener('loadedmetadata', apply, { once: true });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [fileId, resolvedUrl]);

  const saveProgress = (force: boolean) => {
    const audio = audioRef.current;
    if (!fileId || !audio || !Number.isFinite(audio.currentTime)) return;
    const now = Date.now();
    if (!force && now - lastSavedAt.current < SAVE_INTERVAL_MS) return;
    lastSavedAt.current = now;
    filesApi
      .saveProgress(fileId, audio.currentTime, Number.isFinite(audio.duration) ? audio.duration : undefined)
      .catch(() => {});
  };

  return (
    <div className="flex items-center justify-center h-full">
      <div className="p-8 w-full max-w-md space-y-4">
        <div className="flex items-center justify-center">
          <div className="w-20 h-20 rounded-full bg-primary/10 flex items-center justify-center">
            <Volume2 className="h-10 w-10 text-primary" />
          </div>
        </div>
        <p className="text-center font-medium">{title}</p>
        <audio
          ref={audioRef}
          src={resolvedUrl}
          controls
          preload="metadata"
          className="w-full"
          onError={onLoadError}
          onTimeUpdate={() => saveProgress(false)}
          onPause={() => saveProgress(true)}
          onEnded={() => {
            if (fileId) filesApi.saveProgress(fileId, 0).catch(() => {});
          }}
        />
      </div>
    </div>
  );
}
