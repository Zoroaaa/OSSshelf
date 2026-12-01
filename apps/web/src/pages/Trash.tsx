/**
 * Trash.tsx
 * 回收站页面
 *
 * 功能:
 * - 查看已删除文件（支持分页）
 * - 恢复文件
 * - 永久删除文件
 * - 清空回收站
 */

import { useState, useCallback, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { filesApi } from '@/services/api';
import { Button } from '@/components/ui/Button';
import { FileIcon } from '@/components/files/FileIcon';
import { MobileDialog, MobileDialogFooter, MobileDialogAction } from '@/components/ui/MobileDialog';
import { useToast } from '@/components/ui/useToast';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/AsyncState';
import { formatBytes, formatDate, decodeFileName, getErrorMessage } from '@/utils';
import { Trash2, RotateCcw, AlertTriangle } from 'lucide-react';
import type { FileItem } from '@osshelf/shared';

const TRASH_PAGE_SIZE = 50;

export default function Trash() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);

  const { data: trashData, isLoading, isError, error, refetch } = useQuery<{
    items: FileItem[];
    total: number;
  }>({
    queryKey: ['trash', page],
    queryFn: async () => {
      const res = await filesApi.listTrash({ page, limit: TRASH_PAGE_SIZE });
      return { items: res.data.data ?? [], total: res.data.total ?? 0 };
    },
  });
  const items = trashData?.items ?? [];
  const total = trashData?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / TRASH_PAGE_SIZE));

  // 删空当前页后自动回退到上一页，避免停留在空白页
  useEffect(() => {
    // 只在请求成功且确实为空时回退，避免加载失败被误判成“删空”
    if (!isLoading && !isError && page > 1 && items.length === 0) {
      setPage((p) => Math.max(1, p - 1));
    }
  }, [isLoading, isError, page, items.length]);

  // 确认对话框状态
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    action: () => void;
    danger?: boolean;
  }>({ open: false, title: '', message: '', action: () => {} });

  const askConfirm = useCallback((title: string, message: string, action: () => void, danger = true) => {
    setConfirmState({ open: true, title, message, action, danger });
  }, []);

  const restoreMutation = useMutation({
    mutationFn: (id: string) => filesApi.restoreTrash(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['trash'] });
      queryClient.invalidateQueries({ queryKey: ['files'] });
      // 恢复后文件重新计入配额，统计需要同步刷新
      queryClient.invalidateQueries({ queryKey: ['stats'] });
      toast({ title: '已恢复文件' });
    },
    onError: (e) => toast({ title: '恢复失败', description: getErrorMessage(e), variant: 'destructive' }),
  });

  const deleteOneMutation = useMutation({
    mutationFn: (id: string) => filesApi.deleteTrash(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['trash'] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
      toast({ title: '已永久删除' });
    },
    onError: (e) => toast({ title: '删除失败', description: getErrorMessage(e), variant: 'destructive' }),
  });

  const emptyMutation = useMutation({
    mutationFn: () => filesApi.emptyTrash(),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['trash'] });
      queryClient.invalidateQueries({ queryKey: ['files'] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
      toast({ title: res.data.data?.message ?? '已清空回收站' });
    },
    onError: (e) => toast({ title: '清空失败', description: getErrorMessage(e), variant: 'destructive' }),
  });

  const handleEmpty = () => {
    askConfirm('清空回收站', `确定要永久删除回收站中所有文件吗？此操作不可撤销。`, () => emptyMutation.mutate());
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-xl lg:text-2xl font-bold">回收站</h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          {/* C-17 修复：展示查询返回的全量 total，而非仅当前页条数 */}
          {total > 0 ? `${total} 个文件等待清理` : '回收站是空的'}
        </p>
      </div>

      {/* Actions */}
      {items.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap justify-end">
          <Button variant="destructive" size="sm" onClick={handleEmpty} disabled={emptyMutation.isPending}>
            <Trash2 className="h-4 w-4 mr-1.5" />
            清空回收站
          </Button>
        </div>
      )}

      {/* Warning banner */}
      {items.length > 0 && (
        <div className="flex items-start gap-3 px-4 py-3 bg-amber-500/10 border border-amber-500/20 rounded-lg text-sm text-amber-700 dark:text-amber-400">
          <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" />
          <span>回收站中的文件不占用您的存储配额，但在永久删除前仍保留在服务器上。</span>
        </div>
      )}

      {/* List */}
      {isLoading ? (
        <LoadingState label="正在加载回收站..." />
      ) : isError ? (
        <ErrorState title="回收站加载失败" message={getErrorMessage(error)} onRetry={() => void refetch()} />
      ) : items.length === 0 && page === 1 ? (
        <EmptyState title="回收站是空的" description="删除的文件会出现在这里" />
      ) : (
        <div className="bg-card border rounded-xl overflow-hidden divide-y">
          {items.map((file: FileItem) => (
            <TrashItem
              key={file.id}
              file={file}
              onRestore={() => restoreMutation.mutate(file.id)}
              onDelete={() =>
                askConfirm('永久删除', `永久删除 "${decodeFileName(file.name)}"？此操作不可撤销。`, () =>
                  deleteOneMutation.mutate(file.id)
                )
              }
              restorePending={restoreMutation.isPending}
              deletePending={deleteOneMutation.isPending}
            />
          ))}
        </div>
      )}

      {/* Pagination */}
      {total > TRASH_PAGE_SIZE && (
        <div className="flex items-center justify-center gap-4 pt-2">
          <Button variant="outline" size="sm" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1}>
            上一页
          </Button>
          <span className="text-sm text-muted-foreground">
            第 {page} / {totalPages} 页（共 {total} 项）
          </span>
          <Button variant="outline" size="sm" onClick={() => setPage((p) => p + 1)} disabled={page >= totalPages}>
            下一页
          </Button>
        </div>
      )}

      {/* Confirm Dialog */}
      <MobileDialog
        open={confirmState.open}
        onClose={() => setConfirmState((s) => ({ ...s, open: false }))}
        title={confirmState.title}
      >
        <p className="text-sm text-muted-foreground">{confirmState.message}</p>
        <MobileDialogFooter>
          <MobileDialogAction onClick={() => setConfirmState((s) => ({ ...s, open: false }))}>取消</MobileDialogAction>
          <MobileDialogAction
            variant={confirmState.danger ? 'danger' : 'primary'}
            onClick={() => {
              setConfirmState((s) => ({ ...s, open: false }));
              confirmState.action();
            }}
          >
            确定
          </MobileDialogAction>
        </MobileDialogFooter>
      </MobileDialog>
    </div>
  );
}

interface TrashFileItem extends FileItem {
  /** 服务端根据保留期计算的清理时间；仅回收站列表返回 */
  purgeAt?: string | null;
}

interface TrashItemProps {
  file: TrashFileItem;
  onRestore: () => void;
  onDelete: () => void;
  restorePending?: boolean;
  deletePending?: boolean;
}

function TrashItem({ file, onRestore, onDelete, restorePending, deletePending }: TrashItemProps) {
  return (
    <div className="flex items-center gap-3 px-4 py-3 hover:bg-accent/30 transition-colors group">
      <FileIcon mimeType={file.mimeType} isFolder={file.isFolder} size="md" className="flex-shrink-0 opacity-60" />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium truncate text-muted-foreground">{decodeFileName(file.name)}</p>
        <p className="text-xs text-muted-foreground">
          {file.isFolder ? '文件夹' : formatBytes(file.size)}
          {file.deletedAt && <span className="ml-2">· 删除于 {formatDate(file.deletedAt)}</span>}
          {file.purgeAt && (
            <span className="ml-2 text-amber-600">
              ·{' '}
              {Math.max(
                0,
                Math.ceil((new Date(file.purgeAt).getTime() - Date.now()) / 86_400_000)
              )}{' '}
              天后清理
            </span>
          )}
        </p>
      </div>
      <div className="flex items-center gap-1.5 opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0 touch-visible">
        <Button variant="outline" size="sm" className="h-7 text-xs" onClick={onRestore} disabled={restorePending}>
          <RotateCcw className="h-3 w-3 mr-1" />
          恢复
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 hover:bg-red-500/10 hover:text-red-500"
          onClick={onDelete}
          disabled={deletePending}
          title="永久删除"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
