/**
 * FilesUploadProgress.tsx
 * 文件页上传进度列表
 *
 * key 由页面用 `${文件名}-${时间戳}-${随机}` 生成，展示时需剥掉后两段还原文件名。
 */

import { decodeFileName } from '@/utils';

interface FilesUploadProgressProps {
  uploads: [string, number][];
}

export function FilesUploadProgress({ uploads }: FilesUploadProgressProps) {
  return (
    <div className="space-y-2">
      {uploads.map(([key, progress]) => (
        <div key={key} className="bg-card border rounded-lg px-4 py-3">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-sm font-medium truncate flex-1 min-w-0">
              {decodeFileName(key.split('-').slice(0, -2).join('-'))}
            </span>
            <span className="text-sm text-muted-foreground ml-2">{progress}%</span>
          </div>
          <div className="h-1.5 bg-secondary rounded-full overflow-hidden">
            <div className="h-full bg-primary transition-all" style={{ width: `${progress}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}
