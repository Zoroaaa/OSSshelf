/**
 * AiOrganizeDialog.tsx — AI 文件整理（策略 D：混合式 + 预览 + 可撤销）
 *
 * 约束：
 * - 预览阶段不移动文件，用户可取消勾选；执行前必须二次确认；
 * - 不重命名文件；单次上限 200（服务端同样限制）；
 * - 执行成功后展示撤销入口，撤销按批次记录反向移动。
 */

import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, FolderTree, Loader2, Sparkles, Undo2 } from 'lucide-react';
import { aiApi } from '@/services/api';
import type { OrganizeApplyResult, OrganizePreviewResult } from '@/services/ai';
import { AppDialog } from '@/components/ui/AppDialog';
import { Button } from '@/components/ui/Button';
import { confirmAction } from '@/components/ui/useConfirm';
import { toast } from '@/components/ui/useToast';
import { cn } from '@/utils';

interface AiOrganizeDialogProps {
  open: boolean;
  onClose: () => void;
  /** null = 根目录 */
  folderId: string | null;
  folderName?: string;
  onApplied?: () => void;
}

type Strategy = 'mixed' | 'by_type' | 'by_time';

const STRATEGIES: Array<{ value: Strategy; title: string; description: string }> = [
  {
    value: 'mixed',
    title: '混合式（推荐）',
    description: '优先按 AI 标签聚成主题文件夹，不足 3 个文件时回退到按类型分组。',
  },
  {
    value: 'by_type',
    title: '按文件类型',
    description: '图片 / 视频 / 文档 / 表格 / PDF 等，规则稳定、零模型调用。',
  },
  {
    value: 'by_time',
    title: '按年份归档',
    description: '按创建年份归入「归档-YYYY」，适合截图、票据和长期沉淀文件。',
  },
];

export function AiOrganizeDialog({ open, onClose, folderId, folderName, onApplied }: AiOrganizeDialogProps) {
  const queryClient = useQueryClient();
  const [strategy, setStrategy] = useState<Strategy>('mixed');
  const [preview, setPreview] = useState<OrganizePreviewResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [applyResult, setApplyResult] = useState<OrganizeApplyResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setStrategy('mixed');
    setPreview(null);
    setSelected(new Set());
    setApplyResult(null);
  }, [open, folderId]);

  const previewMutation = useMutation({
    mutationFn: () => aiApi.organize.preview({ scopeFolderId: folderId, strategy, maxFiles: 200 }),
    onSuccess: (res) => {
      const data = res.data.data;
      if (!data) return;
      setPreview(data);
      setApplyResult(null);
      setSelected(new Set(data.items.filter((item) => !item.conflict).map((item) => item.fileId)));
    },
    onError: (error) => {
      const message =
        (error as { response?: { data?: { error?: { message?: string } } } }).response?.data?.error?.message ??
        '生成整理方案失败';
      toast({ title: '无法生成方案', description: message, variant: 'destructive' });
    },
  });

  const applyMutation = useMutation({
    mutationFn: (selectedFileIds: string[]) =>
      aiApi.organize.apply({ batchId: preview?.batchId ?? '', selectedFileIds }),
    onSuccess: (res) => {
      const data = res.data.data;
      if (!data) return;
      setApplyResult(data);
      toast({
        title: `整理完成：${data.successCount} 个文件`,
        description: data.failCount > 0 ? `${data.failCount} 个失败，可撤销或稍后重试` : '可在下方撤销本次整理',
        variant: data.failCount > 0 ? 'destructive' : 'default',
      });
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['files'] }),
        queryClient.invalidateQueries({ queryKey: ['ai-suggestions'] }),
        queryClient.invalidateQueries({ queryKey: ['stats'] }),
      ]);
      onApplied?.();
    },
    onError: (error) => {
      const message =
        (error as { response?: { data?: { error?: { message?: string } } } }).response?.data?.error?.message ??
        '执行整理失败';
      toast({ title: '执行失败', description: message, variant: 'destructive' });
    },
  });

  const revertMutation = useMutation({
    mutationFn: () => aiApi.organize.revert(preview?.batchId ?? ''),
    onSuccess: (res) => {
      const data = res.data.data;
      toast({
        title: `已撤销：${data?.successCount ?? 0} 个文件回到原位置`,
        description: data && data.failCount > 0 ? `${data.failCount} 个失败，请检查文件是否被移动或删除` : undefined,
        variant: data && data.failCount > 0 ? 'destructive' : 'default',
      });
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['files'] }),
        queryClient.invalidateQueries({ queryKey: ['ai-suggestions'] }),
      ]);
      onClose();
    },
    onError: () => toast({ title: '撤销失败', variant: 'destructive' }),
  });

  const conflictCount = useMemo(
    () => preview?.items.filter((item) => item.conflict).length ?? 0,
    [preview]
  );

  const toggleSelected = (fileId: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });
  };

  const handleApply = async () => {
    if (!preview || selected.size === 0) return;
    const ok = await confirmAction({
      title: '执行 AI 整理？',
      description: `将把 ${selected.size} 个文件移动到 ${preview.targetFolders.length} 个文件夹，不会重命名文件。`,
      impact: conflictCount > 0 ? `其中 ${conflictCount} 个文件存在同名冲突，已自动排除` : undefined,
      level: 'danger',
      confirmText: '确认整理',
    });
    if (!ok) return;
    applyMutation.mutate([...selected]);
  };

  const handleRevert = async () => {
    const ok = await confirmAction({
      title: '撤销本次整理？',
      description: '将按整理记录把文件移回原位置；整理时创建的空文件夹会保留。',
      level: 'warn',
      confirmText: '撤销整理',
    });
    if (!ok) return;
    revertMutation.mutate();
  };

  const busy = previewMutation.isPending || applyMutation.isPending || revertMutation.isPending;

  return (
    <AppDialog
      open={open}
      onClose={busy ? () => undefined : onClose}
      title="AI 整理"
      description={`范围：${folderName || '根目录'} · 不会重命名文件 · 单次最多 200 个`}
      widthClass="max-w-3xl"
      footer={
        applyResult ? (
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:justify-end">
            {applyResult.successCount > 0 && (
              <Button variant="outline" onClick={handleRevert} disabled={revertMutation.isPending}>
                {revertMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Undo2 className="mr-2 h-4 w-4" />}
                撤销本次整理
              </Button>
            )}
            <Button onClick={onClose}>完成</Button>
          </div>
        ) : preview ? (
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => setPreview(null)} disabled={busy}>
              重新选择策略
            </Button>
            <Button onClick={handleApply} disabled={busy || selected.size === 0}>
              {applyMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              执行整理（{selected.size}）
            </Button>
          </div>
        ) : (
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button onClick={() => previewMutation.mutate()} disabled={busy}>
              {previewMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
              生成整理方案
            </Button>
          </div>
        )
      }
    >
      {preview ? (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2 text-center">
            <SummaryCell label="扫描" value={preview.scannedCount} />
            <SummaryCell label="将移动" value={preview.plannedCount} />
            <SummaryCell label="保持原位" value={preview.skippedCount} />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {preview.targetFolders.map((folder) => (
              <span
                key={folder.name}
                className="inline-flex items-center gap-1 rounded-full border bg-muted/50 px-2 py-1 text-xs text-muted-foreground"
              >
                <FolderTree className="h-3 w-3" />
                {folder.name}
                <span className="font-medium text-foreground">{folder.count}</span>
              </span>
            ))}
          </div>

          {conflictCount > 0 && (
            <p className="flex items-start gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-400">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
              {conflictCount} 个文件在目标文件夹已有同名文件，已默认取消勾选。
            </p>
          )}

          <div className="max-h-[46vh] overflow-auto rounded-md border">
            <ul className="divide-y">
              {preview.items.map((item) => {
                const checked = selected.has(item.fileId);
                return (
                  <li key={item.fileId}>
                    <label
                      className={cn(
                        'flex cursor-pointer items-start gap-3 px-3 py-2.5 transition-colors',
                        item.conflict ? 'opacity-60' : 'hover:bg-accent/40'
                      )}
                    >
                      <input
                        type="checkbox"
                        className="mt-1 h-4 w-4 accent-primary"
                        checked={checked}
                        disabled={item.conflict}
                        onChange={() => toggleSelected(item.fileId)}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">{item.fileName}</span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          → {item.targetFolderName} · {item.reason}
                          {item.conflict ? ' · 同名冲突' : ''}
                        </span>
                      </span>
                      {checked && <Check className="mt-0.5 h-4 w-4 flex-shrink-0 text-primary" />}
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {STRATEGIES.map((item) => (
            <button
              key={item.value}
              type="button"
              onClick={() => setStrategy(item.value)}
              className={cn(
                'w-full rounded-lg border p-3 text-left transition-colors',
                strategy === item.value ? 'border-primary bg-primary/5' : 'hover:bg-accent/40'
              )}
            >
              <span className="flex items-center gap-2 text-sm font-medium">
                {strategy === item.value ? (
                  <Check className="h-4 w-4 text-primary" />
                ) : (
                  <span className="h-4 w-4 rounded-full border" />
                )}
                {item.title}
              </span>
              <span className="mt-1 block pl-6 text-xs leading-relaxed text-muted-foreground">{item.description}</span>
            </button>
          ))}
          <p className="pt-1 text-xs text-muted-foreground">
            生成方案只做预览，不会移动文件；确认后才执行，执行后可撤销。
          </p>
        </div>
      )}

      {applyResult && (
        <div className="mt-4 space-y-2 rounded-md border p-3">
          <p className="text-sm font-medium">
            已移动 {applyResult.successCount} 个文件，新建 {applyResult.createdFolders} 个文件夹
            {applyResult.failCount > 0 ? `，失败 ${applyResult.failCount} 个` : ''}
          </p>
          {applyResult.failures.length > 0 && (
            <ul className="max-h-28 space-y-1 overflow-auto text-xs text-muted-foreground">
              {applyResult.failures.map((failure) => (
                <li key={failure.fileId} className="truncate">
                  {failure.fileName}：{failure.error}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </AppDialog>
  );
}

function SummaryCell({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md border bg-muted/30 px-2 py-2">
      <p className="text-lg font-semibold tabular-nums">{value}</p>
      <p className="text-[11px] text-muted-foreground">{label}</p>
    </div>
  );
}
