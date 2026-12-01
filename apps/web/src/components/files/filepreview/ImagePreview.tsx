/**
 * ImagePreview.tsx
 * 图片预览组件
 */

import { decodeFileName } from '@/utils';

interface ImagePreviewProps {
  resolvedUrl: string;
  fileName: string;
  zoomLevel: number;
  onLoadError: () => void;
  /** 点击图片回调（Phase 3 - 用于移动端切换底部栏） */
  onTap?: () => void;
}

export function ImagePreview({ resolvedUrl, fileName, zoomLevel, onLoadError, onTap }: ImagePreviewProps) {
  return (
    <div className="relative flex items-center justify-center h-full overflow-auto p-4">
      <img
        src={resolvedUrl}
        alt={decodeFileName(fileName)}
        className="max-w-full max-h-full object-contain"
        style={{ transform: `scale(${zoomLevel / 100})` }}
        onError={onLoadError}
        onClick={onTap}
      />
    </div>
  );
}
