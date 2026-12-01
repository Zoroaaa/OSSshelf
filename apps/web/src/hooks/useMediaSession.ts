/**
 * useMediaSession.ts
 * 把播放器状态同步到系统媒体控制（锁屏、通知栏、耳机按键）。
 *
 * 纯前端增强：不支持 Media Session 的浏览器直接跳过，不影响播放。
 */

import { useEffect } from 'react';

interface MediaSessionMetadata {
  title: string;
  artist?: string;
  album?: string;
  artwork?: Array<{ src: string; sizes?: string; type?: string }>;
}

export function useMediaSession(
  mediaRef: React.RefObject<HTMLMediaElement | null>,
  metadata: MediaSessionMetadata
) {
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const session = navigator.mediaSession;

    try {
      session.metadata = new MediaMetadata({
        title: metadata.title,
        artist: metadata.artist,
        album: metadata.album,
        artwork: metadata.artwork,
      });
    } catch {
      // 部分环境没有 MediaMetadata，忽略即可
    }

    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler | null]> = [
      [
        'play',
        () => {
          void mediaRef.current?.play().catch(() => {});
        },
      ],
      ['pause', () => mediaRef.current?.pause()],
      ['stop', () => {
        const media = mediaRef.current;
        if (!media) return;
        media.pause();
        media.currentTime = 0;
      }],
      ['seekbackward', (details) => {
        const media = mediaRef.current;
        if (media) media.currentTime = Math.max(media.currentTime - (details.seekOffset ?? 10), 0);
      }],
      ['seekforward', (details) => {
        const media = mediaRef.current;
        if (media) media.currentTime = Math.min(media.currentTime + (details.seekOffset ?? 10), media.duration || Infinity);
      }],
      ['seekto', (details) => {
        const media = mediaRef.current;
        if (media && details.seekTime != null) media.currentTime = details.seekTime;
      }],
    ];

    for (const [action, handler] of handlers) {
      try {
        session.setActionHandler(action, handler);
      } catch {
        // 某些浏览器不支持个别 action，忽略
      }
    }

    return () => {
      for (const [action] of handlers) {
        try {
          session.setActionHandler(action, null);
        } catch {
          // ignore
        }
      }
      session.metadata = null;
    };
  }, [mediaRef, metadata.title, metadata.artist, metadata.album, metadata.artwork]);
}
