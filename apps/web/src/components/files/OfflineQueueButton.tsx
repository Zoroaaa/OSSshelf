/**
 * OfflineQueueButton.tsx — 离线上传队列入口（N-4）
 *
 * 入口放在文件页标题右侧，桌面/移动端共用；弹窗内可查看、单条重试、删除、全部重试。
 * 队列本身在 IndexedDB，断网时由 Files 上传失败路径写入，联网后 main.tsx 也会自动重放。
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  flushOfflineUploads,
  listOfflineUploads,
  removeOfflineUpload,
  retryOfflineUpload,
} from '@/services/offlineUploadQueue';
import { AppDialog } from '@/components/ui/AppDialog';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/useToast';
import { formatBytes, formatDate, getErrorMessage } from '@/utils';
import { CloudOff, Loader2, RefreshCw, Trash2 } from 'lucide-react';

const QUEUE_QUERY_KEY = ['offline-uploads'];

export function OfflineQueueButton() {
  const [open, setOpen] = useState(false);
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: items = [], isFetching, refetch } = useQuery({
    queryKey: QUEUE_QUERY_KEY,
    queryFn: listOfflineUploads,
    staleTime: 5_000,
  });

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  const refreshFiles = () => {
    queryClient.invalidateQueries({ queryKey: ['files'] });
    queryClient.invalidateQueries({ queryKey: ['stats'] });
  };

  const flushMutation = useMutation({
    mutationFn: flushOfflineUploads,
    onSuccess: ({ uploaded, remaining }) => {
      refreshFiles();
      refetch();
      toast({
        title: uploaded > 0 ? `已上传 ${uploaded} 个离线文件` : '没有可上传的离线文件',
        description: remaining > 0 ? `队列还剩 ${remaining} 个` : '队列已清空',
      });
    },
    onError: (error) =>
      toast({ title: '重试失败', description: getErrorMessage(error), variant: 'destructive' }),
  });

  const retryMutation = useMutation({
    mutationFn: retryOfflineUpload,
    onSuccess: () => {
      refreshFiles();
      refetch();
      toast({ title: '已重新上传' });
    },
    onError: (error) =>
      toast({ title: '重试失败', description: getErrorMessage(error), variant: 'destructive' }),
  });

  const deleteMutation = useMutation({
    mutationFn: removeOfflineUpload,
    onSuccess: () => refetch(),
    onError: (error) =>
      toast({ title: '删除失败', description: getErrorMessage(error), variant: 'destructive' }),
  });

  const busy = flushMutation.isPending || retryMutation.isPending || deleteMutation.isPending;

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} title="离线上传队列">
        <CloudOff className="h-4 w-4 sm:mr-1.5" />
        <span className="hidden sm:inline">离线队列</span>
        {items.length > 0 && (
          <span className="ml-1.5 rounded-full bg-primary px-1.5 text-[11px] leading-4 text-primary-foreground">
            {items.length}
          </span>
        )}
      </Button>

      <AppDialog
        open={open}
        onClose={() => setOpen(false)}
        title="离线上传队列"
        description="断网时上传的文件会暂存在本机，恢复网络后可重试。"
        widthClass="max-w-lg"
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => refetch()}
              disabled={busy || isFetching}
            >
              {isFetching ? <Loader2 className="h-4 w-4 animate-spin" /> : '刷新'}
            </Button>
            <Button onClick={() => flushMutation.mutate()} disabled={busy || !online || items.length === 0}>
              {flushMutation.isPending ? '重试中…' : '全部重试'}
            </Button>
          </>
        }
      >
        {!online && (
          <p className="text-xs text-amber-600 mb-3">当前处于离线状态，恢复网络后才能重试。</p>
        )}

        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground py-6 text-center">队列为空</p>
        ) : (
          <div className="space-y-2 max-h-[50vh] overflow-y-auto">
            {items.map((item) => (
              <div key={item.id} className="flex items-center gap-3 rounded-lg border p-2.5">
                <div className="flex-1 min-w-0">
                  <p className="text-sm truncate">{item.file.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatBytes(item.file.size)} · {formatDate(new Date(item.createdAt).toISOString())}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => retryMutation.mutate(item.id)}
                  disabled={busy || !online}
                >
                  <RefreshCw className="h-3.5 w-3.5 mr-1" />
                  重试
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => deleteMutation.mutate(item.id)}
                  disabled={busy}
                  title="从队列删除"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </AppDialog>
    </>
  );
}
