/**
 * Starred.tsx
 * 收藏文件页面（独立路由 /starred）
 */

import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { filesApi } from '@/services/api';
import { FileIcon } from '@/components/files/FileIcon';
import { StarButton } from '@/components/files/StarButton';
import { useToast } from '@/components/ui/useToast';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/AsyncState';
import { formatBytes, formatDate, getErrorMessage } from '@/utils';
import type { FileItem } from '@osshelf/shared';
import { Star, FolderOpen } from 'lucide-react';

export default function Starred() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data: files = [], isLoading, isError, error, refetch } = useQuery<FileItem[]>({
    queryKey: ['files', 'starred'],
    queryFn: () => filesApi.list({ starred: 'true' }).then((r) => r.data.data ?? []),
    staleTime: 30000,
  });

  const handleFileClick = (file: FileItem) => {
    if (file.isFolder) {
      navigate(`/files/${file.id}`);
    } else {
      navigate(`/files?preview=${file.id}`);
    }
  };

  const handleStarToggle = (_fileId: string, isStarred: boolean) => {
    if (!isStarred) {
      queryClient.invalidateQueries({ queryKey: ['files', 'starred'] });
      toast({ title: '已取消收藏' });
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-xl lg:text-2xl font-bold flex items-center gap-2">
          <Star className="h-5 w-5 lg:h-6 lg:w-6 text-yellow-500 fill-yellow-500" />
          收藏
        </h1>
        <p className="text-muted-foreground text-sm mt-0.5">
          {isLoading ? '加载中…' : isError ? '加载失败' : `${files.length} 个收藏文件`}
        </p>
      </div>

      {/* Content */}
      {isLoading ? (
        <LoadingState label="正在加载收藏..." />
      ) : isError ? (
        <ErrorState title="收藏列表加载失败" message={getErrorMessage(error)} onRetry={() => void refetch()} />
      ) : files.length === 0 ? (
        <EmptyState title="暂无收藏文件" description="在文件列表中点击 ☆ 即可收藏" />
      ) : (
        <div className="grid gap-2">
          {files.map((file) => (
            <div
              key={file.id}
              className="flex items-center gap-3 p-3 rounded-lg border bg-card hover:bg-accent/40 transition-colors cursor-pointer group overflow-hidden"
              onClick={() => handleFileClick(file)}
            >
              <FileIcon mimeType={file.mimeType} isFolder={file.isFolder} size="md" />

              <div className="flex-1 min-w-0 overflow-hidden">
                <p className="font-medium truncate text-sm">{file.name}</p>
                <div className="text-xs text-muted-foreground mt-0.5 space-y-0.5">
                  <p className="flex items-center gap-1.5 overflow-hidden">
                    {!file.isFolder && <span className="flex-shrink-0">{formatBytes(file.size)}</span>}
                    {!file.isFolder && <span className="flex-shrink-0">·</span>}
                    <span className="flex-shrink-0 truncate">{formatDate(file.updatedAt)}</span>
                  </p>
                  {file.path && (
                    <p className="flex items-center gap-1 overflow-hidden">
                      <FolderOpen className="h-3 w-3 flex-shrink-0" />
                      <span className="truncate">{file.path}</span>
                    </p>
                  )}
                </div>
              </div>

              <div
                className="flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity touch-visible"
                onClick={(e) => e.stopPropagation()}
              >
                <StarButton
                  fileId={file.id}
                  isStarred={true}
                  size="sm"
                  onToggle={(isStarred) => handleStarToggle(file.id, isStarred)}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
