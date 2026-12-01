/**
 * Shares.tsx — Phase 6 更新
 * 新增：上传链接标签页 + 创建上传链接功能
 */

import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { shareApi, type ShareAccessStats } from '@/services/api';
import { formatBytes, formatDate, copyToClipboard, getErrorMessage } from '@/utils';
import { Button } from '@/components/ui/Button';
import { AppDialog } from '@/components/ui/AppDialog';
import { FileIcon } from '@/components/files/FileIcon';
import { UploadLinkDialog } from '@/components/files/dialogs';
import { FolderPickerDialog } from '@/components/files/dialogs';
import { useToast } from '@/components/ui/useToast';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/AsyncState';
import { confirmAction } from '@/components/ui/useConfirm';
import {
  Link2,
  Trash2,
  Lock,
  Clock,
  Download,
  AlertCircle,
  CheckCircle2,
  Ban,
  ExternalLink,
  Upload,
  Copy,
  QrCode,
  BarChart3,
  Eye,
  Loader2,
} from 'lucide-react';
import { cn } from '@/utils';

type Tab = 'download' | 'upload';

export default function Shares() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { tab: urlTab } = useParams<{ tab?: string }>();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>((urlTab as Tab) || 'download');
  const [showFolderPicker, setShowFolderPicker] = useState(false);
  const [uploadFolderMeta, setUploadFolderMeta] = useState<{ id: string; name: string } | null>(null);
  const [qrShare, setQrShare] = useState<any | null>(null);
  const [statsShare, setStatsShare] = useState<any | null>(null);

  const handleTabChange = (newTab: Tab) => {
    setTab(newTab);
    navigate(`/shares/${newTab}`, { replace: true });
  };

  const { data: shares = [], isLoading, isError, error, refetch } = useQuery({
    queryKey: ['shares'],
    queryFn: () => shareApi.list().then((res) => res.data.data ?? []),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => shareApi.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['shares'] });
      toast({ title: '已删除' });
    },
    onError: (e) => toast({ title: '删除失败', description: getErrorMessage(e), variant: 'destructive' }),
  });

  const createUploadLinkMutation = useMutation({
    mutationFn: (params: Parameters<typeof shareApi.createUploadLink>[0]) => shareApi.createUploadLink(params),
    onSuccess: async (res) => {
      const d = res.data.data;
      if (d?.uploadToken) {
        const url = `${window.location.origin}/upload/${d.uploadToken}`;
        const copied = await copyToClipboard(url);
        toast({
          title: copied ? '上传链接已复制' : '上传链接已创建',
          description: copied ? url : `复制失败，请手动复制：${url}`,
          variant: copied ? undefined : 'destructive',
        });
      } else {
        toast({ title: '上传链接已创建', description: '未能获取链接，请刷新列表查看' });
      }
      queryClient.invalidateQueries({ queryKey: ['shares'] });
      setShowFolderPicker(false);
      setUploadFolderMeta(null);
    },
    onError: (e) => toast({ title: '创建失败', description: getErrorMessage(e), variant: 'destructive' }),
  });

  // C-18 修复：并发删除失效链接并汇总成功/失败数，替代逐条 mutate 产生 N 个请求
  const batchDelete = async (ids: string[]) => {
    const results = await Promise.allSettled(ids.map((id) => shareApi.delete(id)));
    const succeeded = results.filter((r) => r.status === 'fulfilled').length;
    const failed = results.length - succeeded;
    queryClient.invalidateQueries({ queryKey: ['shares'] });
    toast({
      title: failed > 0 ? '部分链接删除失败' : '已删除',
      description: `成功 ${succeeded} 个，失败 ${failed} 个`,
      variant: failed > 0 ? 'destructive' : undefined,
    });
  };

  const handleCopyLink = async (shareId: string, isUploadLink = false, uploadToken?: string) => {
    const url =
      isUploadLink && uploadToken
        ? `${window.location.origin}/upload/${uploadToken}`
        : `${window.location.origin}/share/${shareId}`;
    const copied = await copyToClipboard(url);
    toast({
      title: copied ? '链接已复制到剪贴板' : '复制失败',
      description: copied ? undefined : `请手动复制：${url}`,
      variant: copied ? undefined : 'destructive',
    });
  };

  const getStatus = (share: any): 'active' | 'expired' | 'exhausted' => {
    if (share.expiresAt && new Date(share.expiresAt) < new Date()) return 'expired';
    if (!share.isUploadLink && share.downloadLimit && share.downloadCount >= share.downloadLimit) return 'exhausted';
    if (share.isUploadLink && share.maxUploadCount != null && share.uploadCount >= share.maxUploadCount)
      return 'exhausted';
    return 'active';
  };

  const downloadShares = shares.filter((s: any) => !s.isUploadLink);
  const uploadShares = shares.filter((s: any) => s.isUploadLink);
  const activeDownload = downloadShares.filter((s: any) => getStatus(s) === 'active');
  const activeUpload = uploadShares.filter((s: any) => getStatus(s) === 'active');

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl lg:text-2xl font-bold">分享管理</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {activeDownload.length} 个有效下载分享 · {activeUpload.length} 个有效上传链接
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 border-b">
        {(
          [
            { key: 'download' as Tab, label: '下载分享', count: downloadShares.length, icon: Link2 },
            { key: 'upload' as Tab, label: '上传链接', count: uploadShares.length, icon: Upload },
          ] as const
        ).map(({ key, label, count, icon: Icon }) => (
          <button
            key={key}
            onClick={() => handleTabChange(key)}
            className={cn(
              'flex items-center gap-1.5 px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors',
              tab === key
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
            {count > 0 && (
              <span className="text-xs bg-muted text-muted-foreground rounded-full px-1.5 py-0.5 leading-none">
                {count}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Download shares tab */}
      {tab === 'download' && (
        <ShareList
          shares={downloadShares}
          isLoading={isLoading}
          error={isError ? error : undefined}
          onRetry={() => void refetch()}
          emptyText="暂无下载分享"
          emptyHint="在文件管理页面右键文件即可创建"
          getStatus={getStatus}
          onCopy={(id) => handleCopyLink(id)}
          onQr={(share) => setQrShare(share)}
          onStats={(share) => setStatsShare(share)}
          onDelete={async (id) => {
            // C-10 修复：用命令式确认替代原生 confirm
            const ok = await confirmAction({
              title: '删除分享链接',
              description: '确定要删除这个分享链接吗？此操作不可撤销。',
              level: 'danger',
            });
            if (ok) deleteMutation.mutate(id);
          }}
          onBulkDelete={async (ids) => {
            // C-10 / C-18 修复：命令式确认 + 批量并发删除并汇总结果
            const ok = await confirmAction({
              title: '清理失效链接',
              description: `确定要删除 ${ids.length} 个失效链接吗？此操作不可撤销。`,
              level: 'danger',
              confirmText: '清理',
            });
            if (ok) await batchDelete(ids);
          }}
          isPending={deleteMutation.isPending}
        />
      )}

      {/* Upload links tab */}
      {tab === 'upload' && (
        <div className="space-y-3">
          <div className="flex justify-end">
            <Button size="sm" variant="outline" onClick={() => setShowFolderPicker(true)}>
              <Upload className="h-3.5 w-3.5 mr-1.5" /> 创建上传链接
            </Button>
          </div>
          <ShareList
            shares={uploadShares}
            isLoading={isLoading}
            error={isError ? error : undefined}
            onRetry={() => void refetch()}
            emptyText="暂无上传链接"
            emptyHint="创建上传链接后，任何人无需登录即可上传文件到指定文件夹"
            getStatus={getStatus}
            isUploadTab
            onCopy={(id, share) => handleCopyLink(id, true, share?.uploadToken)}
            onQr={(share) => setQrShare(share)}
            onStats={(share) => setStatsShare(share)}
            onDelete={async (id) => {
              // C-10 修复：用命令式确认替代原生 confirm
              const ok = await confirmAction({
                title: '删除上传链接',
                description: '确定要删除这个上传链接吗？此操作不可撤销。',
                level: 'danger',
              });
              if (ok) deleteMutation.mutate(id);
            }}
            onBulkDelete={async (ids) => {
              // C-10 / C-18 修复：命令式确认 + 批量并发删除并汇总结果
              const ok = await confirmAction({
                title: '清理失效链接',
                description: `确定要删除 ${ids.length} 个失效链接吗？此操作不可撤销。`,
                level: 'danger',
                confirmText: '清理',
              });
              if (ok) await batchDelete(ids);
            }}
            isPending={deleteMutation.isPending}
          />
        </div>
      )}

      {/* Step 1: Pick a folder */}
      {showFolderPicker && (
        <FolderPickerDialog
          mode="upload"
          title="选择目标文件夹"
          confirmLabel="下一步：设置链接"
          onConfirm={(selection) => {
            if (!selection.id) return;
            setUploadFolderMeta({ id: selection.id, name: selection.name });
            setShowFolderPicker(false);
          }}
          onCancel={() => setShowFolderPicker(false)}
        />
      )}

      {/* Step 2: Configure upload link */}
      {!showFolderPicker && uploadFolderMeta && (
        <UploadLinkDialog
          folderId={uploadFolderMeta.id}
          folderName={uploadFolderMeta.name}
          isPending={createUploadLinkMutation.isPending}
          onConfirm={(params) => createUploadLinkMutation.mutate({ folderId: uploadFolderMeta.id, ...params })}
          onCancel={() => setUploadFolderMeta(null)}
        />
      )}

      {qrShare && <ShareQrDialog share={qrShare} onClose={() => setQrShare(null)} />}
      {statsShare && <ShareStatsDialog share={statsShare} onClose={() => setStatsShare(null)} />}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ShareList
// ─────────────────────────────────────────────────────────────────────────────
interface ShareListProps {
  shares: any[];
  isLoading: boolean;
  error?: unknown;
  onRetry?: () => void;
  emptyText: string;
  emptyHint: string;
  getStatus: (s: any) => 'active' | 'expired' | 'exhausted';
  isUploadTab?: boolean;
  onCopy: (id: string, share?: any) => void;
  onQr: (share: any) => void;
  onStats: (share: any) => void;
  onDelete: (id: string) => void;
  onBulkDelete: (ids: string[]) => void;
  isPending: boolean;
}

function ShareList({
  shares,
  isLoading,
  error,
  onRetry,
  emptyText,
  emptyHint,
  getStatus,
  isUploadTab,
  onCopy,
  onQr,
  onStats,
  onDelete,
  onBulkDelete,
  isPending,
}: ShareListProps) {
  const activeShares = shares.filter((s) => getStatus(s) === 'active');
  const inactiveShares = shares.filter((s) => getStatus(s) !== 'active');

  if (isLoading) return <LoadingState label="正在加载分享..." />;

  if (error) {
    return <ErrorState title="分享列表加载失败" message={getErrorMessage(error)} onRetry={onRetry} />;
  }

  if (shares.length === 0) {
    return <EmptyState title={emptyText} description={emptyHint} />;
  }

  return (
    <div className="space-y-3">
      {activeShares.length > 0 && (
        <section className="space-y-1.5">
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider px-1">有效</h2>
          <div className="bg-card border rounded-xl overflow-hidden divide-y">
            {activeShares.map((share) => (
              <ShareItem
                key={share.id}
                share={share}
                status="active"
                isUploadTab={isUploadTab}
                onCopy={onCopy}
                onQr={onQr}
                onStats={onStats}
                onDelete={onDelete}
                isPending={isPending}
              />
            ))}
          </div>
        </section>
      )}
      {inactiveShares.length > 0 && (
        <section className="space-y-1.5">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">已失效</h2>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 text-xs text-muted-foreground hover:text-red-500"
              onClick={() => onBulkDelete(inactiveShares.map((s) => s.id))}
            >
              <Trash2 className="h-3 w-3 mr-1" /> 清理失效
            </Button>
          </div>
          <div className="bg-card border rounded-xl overflow-hidden divide-y opacity-60">
            {inactiveShares.map((share) => (
              <ShareItem
                key={share.id}
                share={share}
                status={getStatus(share)}
                isUploadTab={isUploadTab}
                onCopy={onCopy}
                onQr={onQr}
                onStats={onStats}
                onDelete={onDelete}
                isPending={isPending}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ShareItem
// ─────────────────────────────────────────────────────────────────────────────
interface ShareItemProps {
  share: any;
  status: 'active' | 'expired' | 'exhausted';
  isUploadTab?: boolean;
  onCopy: (id: string, share?: any) => void;
  onQr: (share: any) => void;
  onStats: (share: any) => void;
  onDelete: (id: string) => void;
  isPending?: boolean;
}

function ShareItem({ share, status, isUploadTab, onCopy, onQr, onStats, onDelete, isPending }: ShareItemProps) {
  const statusConfig = {
    active: { icon: CheckCircle2, label: '有效', color: 'text-emerald-500' },
    expired: { icon: AlertCircle, label: '已过期', color: 'text-amber-500' },
    exhausted: { icon: Ban, label: '次数已满', color: 'text-red-500' },
  };
  const { icon: StatusIcon, label, color } = statusConfig[status];

  const publicUrl =
    isUploadTab && share.uploadToken
      ? `${window.location.origin}/upload/${share.uploadToken}`
      : `${window.location.origin}/share/${share.id}`;

  return (
    <div className="flex items-center gap-3 px-4 py-3.5 group hover:bg-accent/30 transition-colors">
      <div className="flex-shrink-0">
        <FileIcon mimeType={share.file?.mimeType} isFolder={share.file?.isFolder} size="md" />
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="font-medium text-sm truncate">{share.file?.name ?? '未知文件夹'}</p>
          <span className={cn('flex items-center gap-0.5 text-xs flex-shrink-0', color)}>
            <StatusIcon className="h-3 w-3" /> {label}
          </span>
          {isUploadTab && (
            <span className="text-xs bg-blue-500/10 text-blue-600 dark:text-blue-400 rounded px-1.5 py-0.5">
              上传链接
            </span>
          )}
          {share.file?.isFolder && !isUploadTab && (
            <span className="text-xs bg-amber-500/10 text-amber-600 dark:text-amber-400 rounded px-1.5 py-0.5">
              文件夹
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
          <span>创建 {formatDate(share.createdAt)}</span>
          {share.file && !share.file.isFolder && <span>{formatBytes(share.file.size)}</span>}
          {share.expiresAt && (
            <span className="flex items-center gap-0.5">
              <Clock className="h-3 w-3" />
              {status === 'expired' ? '已过期于' : '过期'} {formatDate(share.expiresAt)}
            </span>
          )}
          {share.password && (
            <span className="flex items-center gap-0.5">
              <Lock className="h-3 w-3" /> 有密码
            </span>
          )}
          <span className="flex items-center gap-0.5" title="浏览次数">
            <Eye className="h-3 w-3" /> {share.viewCount ?? 0}
          </span>
          {!isUploadTab && share.downloadLimit != null && (
            <span className="flex items-center gap-0.5">
              <Download className="h-3 w-3" />
              {share.downloadCount} / {share.downloadLimit} 次
            </span>
          )}
          {isUploadTab && share.maxUploadCount != null && (
            <span className="flex items-center gap-0.5">
              <Upload className="h-3 w-3" />
              {share.uploadCount} / {share.maxUploadCount} 次
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5 flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity touch-visible">
        {status === 'active' && (
          <>
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-xs gap-1 px-2 sm:px-3"
              title="复制链接"
              onClick={() => onCopy(share.id, share)}
            >
              <Copy className="h-3 w-3" />
              <span className="hidden sm:inline">复制链接</span>
            </Button>
            <a href={publicUrl} target="_blank" rel="noopener noreferrer">
              <Button variant="ghost" size="icon" className="h-7 w-7" title="在新标签页打开">
                <ExternalLink className="h-3.5 w-3.5" />
              </Button>
            </a>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              title="二维码"
              onClick={() => onQr(share)}
            >
              <QrCode className="h-3.5 w-3.5" />
            </Button>
          </>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          title="访问统计"
          onClick={() => onStats(share)}
        >
          <BarChart3 className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 hover:bg-red-500/10 hover:text-red-500"
          onClick={() => onDelete(share.id)}
          disabled={isPending}
          title="删除"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 分享二维码
// ─────────────────────────────────────────────────────────────────────────────
function ShareQrDialog({ share, onClose }: { share: any; onClose: () => void }) {
  const { toast } = useToast();
  const isUpload = !!share.isUploadLink;
  const url = isUpload
    ? `${window.location.origin}/upload/${share.uploadToken}`
    : `${window.location.origin}/share/${share.id}`;
  const [dataUrl, setDataUrl] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(url, { width: 512, margin: 1, errorCorrectionLevel: 'M' })
      .then((d) => {
        if (alive) setDataUrl(d);
      })
      .catch(() => {
        if (alive) setDataUrl(null);
      });
    return () => {
      alive = false;
    };
  }, [url]);

  const handleCopy = async () => {
    const copied = await copyToClipboard(url);
    toast({
      title: copied ? '链接已复制' : '复制失败',
      description: copied ? undefined : `请手动复制：${url}`,
      variant: copied ? undefined : 'destructive',
    });
  };

  return (
    <AppDialog
      open
      onClose={onClose}
      stackId="share-qr-dialog"
      title="分享二维码"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
          <Button onClick={handleCopy}>
            <Copy className="h-3.5 w-3.5 mr-1.5" />
            复制链接
          </Button>
        </>
      }
    >
      <div className="flex flex-col items-center gap-3">
        {dataUrl ? (
          <img
            src={dataUrl}
            alt="分享二维码"
            className="h-52 w-52 rounded-lg bg-white p-2 sm:h-56 sm:w-56"
          />
        ) : (
          <div className="flex h-52 w-52 items-center justify-center rounded-lg bg-muted">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {isUpload ? '扫码打开上传页面' : '扫码打开分享页面'}
          {share.password ? '（需要访问密码）' : ''}
        </p>
        <p className="w-full break-all rounded-lg bg-muted px-3 py-2 text-center text-[11px] text-muted-foreground">
          {url}
        </p>
      </div>
    </AppDialog>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 分享访问统计
// ─────────────────────────────────────────────────────────────────────────────
const ACTION_LABELS: Record<string, string> = {
  view: '浏览',
  download: '下载',
  upload: '上传',
};

function ShareStatsDialog({ share, onClose }: { share: any; onClose: () => void }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['share-stats', share.id],
    queryFn: () => shareApi.stats(share.id).then((r) => r.data.data as ShareAccessStats),
  });

  const peak = Math.max(1, ...(data?.daily ?? []).map((d) => Math.max(d.views, d.downloads, d.uploads)));

  return (
    <AppDialog
      open
      onClose={onClose}
      stackId="share-stats-dialog"
      title="访问统计"
      widthClass="max-w-lg"
      footer={
        <Button variant="outline" onClick={onClose}>
          关闭
        </Button>
      }
    >
      {isLoading ? (
        <div className="flex items-center justify-center py-10">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : isError || !data ? (
        <p className="py-8 text-center text-sm text-muted-foreground">统计加载失败，请稍后重试</p>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg border bg-card px-3 py-2.5 text-center">
              <p className="text-lg font-semibold leading-tight">{data.viewCount}</p>
              <p className="text-[11px] text-muted-foreground">浏览</p>
            </div>
            <div className="rounded-lg border bg-card px-3 py-2.5 text-center">
              <p className="text-lg font-semibold leading-tight">{data.downloadCount}</p>
              <p className="text-[11px] text-muted-foreground">下载</p>
            </div>
            <div className="rounded-lg border bg-card px-3 py-2.5 text-center">
              <p className="text-lg font-semibold leading-tight">{data.uploadCount}</p>
              <p className="text-[11px] text-muted-foreground">上传</p>
            </div>
          </div>

          <div>
            <p className="mb-1.5 text-xs text-muted-foreground">近 7 日趋势</p>
            <div className="flex h-28 items-end gap-1.5 rounded-lg border bg-card px-2 py-2">
              {data.daily.map((d) => (
                <div key={d.date} className="flex h-full flex-1 flex-col items-center justify-end gap-0.5">
                  <div className="flex h-full w-full items-end justify-center gap-0.5">
                    <div
                      className="w-1/3 rounded-t bg-primary/70"
                      style={{ height: `${(d.views / peak) * 100}%` }}
                      title={`浏览 ${d.views}`}
                    />
                    <div
                      className="w-1/3 rounded-t bg-emerald-500/70"
                      style={{ height: `${(d.downloads / peak) * 100}%` }}
                      title={`下载 ${d.downloads}`}
                    />
                    <div
                      className="w-1/3 rounded-t bg-amber-500/70"
                      style={{ height: `${(d.uploads / peak) * 100}%` }}
                      title={`上传 ${d.uploads}`}
                    />
                  </div>
                  <span className="text-[9px] text-muted-foreground">{d.date.slice(5)}</span>
                </div>
              ))}
            </div>
            <div className="mt-1 flex items-center gap-3 text-[10px] text-muted-foreground">
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-primary/70" />浏览</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-emerald-500/70" />下载</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-amber-500/70" />上传</span>
            </div>
          </div>

          <div className="text-xs text-muted-foreground">
            最近访问：{data.lastAccessedAt ? formatDate(data.lastAccessedAt) : '暂无'}
          </div>

          <div>
            <p className="mb-1.5 text-xs text-muted-foreground">最近记录</p>
            {data.recent.length === 0 ? (
              <p className="rounded-lg border border-dashed py-4 text-center text-xs text-muted-foreground">
                还没有访问记录
              </p>
            ) : (
              <ul className="max-h-44 divide-y overflow-y-auto rounded-lg border text-xs">
                {data.recent.map((item) => (
                  <li key={item.id} className="flex items-center gap-2 px-3 py-2">
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">
                      {ACTION_LABELS[item.action] ?? item.action}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">
                      {item.ipAddress || '未知 IP'}
                    </span>
                    <span className="flex-shrink-0 text-[10px] text-muted-foreground">
                      {formatDate(item.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </AppDialog>
  );
}
