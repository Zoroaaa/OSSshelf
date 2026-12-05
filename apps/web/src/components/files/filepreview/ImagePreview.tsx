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
  const isZoomedIn = zoomLevel > 100;

  return (
    <div className="relative h-full w-full overflow-auto p-4">
      <div className="flex min-h-full min-w-full items-center justify-center">
        <img
          src={resolvedUrl}
          alt={decodeFileName(fileName)}
          className={isZoomedIn ? 'object-contain flex-shrink-0' : 'max-w-full max-h-full object-contain'}
          style={
            isZoomedIn
              ? { width: `${zoomLevel}%`, maxWidth: 'none', maxHeight: 'none' }
              : { transform: `scale(${zoomLevel / 100})` }
          }
          onError={onLoadError}
          onClick={onTap}
        />
      </div>
    </div>
  );
}
