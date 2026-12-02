/**
 * ModelRankingCard.tsx
 * 外部榜单运行时快照：状态展示 + JSON 导入 + URL 拉取 + 恢复内置。
 *
 * 约束：
 * - 榜单写入 ai_catalog_snapshot 的独立行，运行时不自动抓取；
 * - 只有管理员点击按钮才请求外部 URL，避免外部站点不可用影响模型页。
 */

import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, FileJson, Link2, Loader2, RefreshCw, RotateCcw, Upload } from 'lucide-react';
import { AppDialog } from '@/components/ui/AppDialog';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/useToast';
import { aiApi, type AiModelRankingImportPayload, type AiModelRankingStatus } from '@/services/api';

type ImportMode = 'json' | 'url';

const MAX_FILE_BYTES = 5 * 1024 * 1024;

function formatTime(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN');
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** 兼容数组、{ entries }、{ models }、{ data } 四种公开榜单导出形状 */
function extractEntries(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  const record = asRecord(raw);
  if (!record) return [];
  for (const key of ['entries', 'models', 'data']) {
    if (Array.isArray(record[key])) return record[key] as unknown[];
  }
  return [];
}

interface ModelRankingCardProps {
  canManage: boolean;
}

export function ModelRankingCard({ canManage }: ModelRankingCardProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [mode, setMode] = useState<ImportMode | null>(null);
  const [jsonText, setJsonText] = useState('');
  const [url, setUrl] = useState('');
  const [source, setSource] = useState('');
  const [asOf, setAsOf] = useState('');
  const [fileName, setFileName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const statusQuery = useQuery({
    queryKey: ['ai-model-ranking-status'],
    queryFn: () => aiApi.config.getModelRankingStatus().then((res) => res.data.data),
    staleTime: 30_000,
  });

  const status = statusQuery.data;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['ai-model-ranking-status'] });
    queryClient.invalidateQueries({ queryKey: ['ai-model-rankings'] });
  };

  const handleSuccess = (next: AiModelRankingStatus) => {
    invalidate();
    setMode(null);
    setJsonText('');
    setFileName('');
    setError(null);
    toast({
      title: '外部榜单已更新',
      description: `${next.entryCount} 条 · ${next.source}${next.asOf ? ` · ${next.asOf}` : ''}`,
    });
  };

  const importMutation = useMutation({
    mutationFn: (payload: AiModelRankingImportPayload) => aiApi.config.importModelRankings(payload),
    onSuccess: (response) => {
      if (response.data.success && response.data.data) handleSuccess(response.data.data);
    },
    onError: (err) => setError(err instanceof Error ? err.message : '导入榜单失败'),
  });

  const fetchMutation = useMutation({
    mutationFn: (payload: { url: string; source?: string; asOf?: string }) => aiApi.config.fetchModelRankings(payload),
    onSuccess: (response) => {
      if (response.data.success && response.data.data) handleSuccess(response.data.data);
    },
    onError: (err) => setError(err instanceof Error ? err.message : '拉取榜单失败'),
  });

  const resetMutation = useMutation({
    mutationFn: () => aiApi.config.resetModelRankings(),
    onSuccess: (response) => {
      invalidate();
      toast({
        title: '已恢复内置榜单',
        description: response.data.data ? `当前 ${response.data.data.entryCount} 条` : undefined,
      });
    },
    onError: (err) =>
      toast({
        title: '恢复失败',
        description: err instanceof Error ? err.message : '请稍后重试',
        variant: 'destructive',
      }),
  });

  const busy = importMutation.isPending || fetchMutation.isPending;

  const openDialog = (next: ImportMode) => {
    setMode(next);
    setError(null);
    setFileName('');
  };

  const closeDialog = () => {
    if (busy) return;
    setMode(null);
    setError(null);
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setError('榜单文件超过 5MB，请裁剪后再导入');
      return;
    }
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      const record = asRecord(parsed);
      if (record && typeof record.source === 'string') setSource(record.source);
      if (record && typeof record.asOf === 'string') setAsOf(record.asOf);
      setJsonText(text);
      setFileName(file.name);
      setError(null);
    } catch {
      setError('文件不是合法 JSON');
    }
  };

  const submit = () => {
    setError(null);
    const sourceValue = source.trim() || undefined;
    const asOfValue = asOf.trim() || undefined;

    if (mode === 'url') {
      const target = url.trim();
      if (!target) {
        setError('请填写榜单 JSON 的 https 地址');
        return;
      }
      fetchMutation.mutate({ url: target, source: sourceValue, asOf: asOfValue });
      return;
    }

    if (!jsonText.trim()) {
      setError('请粘贴榜单 JSON 或选择文件');
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      setError('榜单 JSON 解析失败，请检查格式');
      return;
    }

    const entries = extractEntries(parsed);
    if (entries.length === 0) {
      setError('未找到 entries / models / data 数组');
      return;
    }

    // 粘贴完整快照对象时，允许对象内的 source/asOf 兜底
    const record = asRecord(parsed);
    importMutation.mutate({
      entries,
      source: sourceValue ?? (typeof record?.source === 'string' ? record.source : undefined),
      asOf: asOfValue ?? (typeof record?.asOf === 'string' ? record.asOf : undefined),
    });
  };

  const isRuntime = status?.origin === 'runtime';
  const entryCount = status?.entryCount ?? 0;

  return (
    <div className="p-3.5 rounded-xl border bg-card">
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="h-9 w-9 rounded-lg bg-amber-100 dark:bg-amber-900/30 flex items-center justify-center flex-shrink-0">
            <BarChart3 className="h-4.5 w-4.5 text-amber-600 dark:text-amber-400" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-semibold text-sm">模型外部榜单</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] ${
                  isRuntime
                    ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300'
                    : 'bg-muted text-muted-foreground'
                }`}
              >
                {isRuntime ? '运行时快照' : '内置空快照'}
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              导入 LMArena 等公开榜单后，模型卡片显示「榜单 #N」；运行时不自动抓取外部站点。
            </p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-[11px] text-muted-foreground">
              <span>来源：{status?.source ?? '—'}</span>
              <span>榜单日期：{status?.asOf ?? '—'}</span>
              <span>条目：{entryCount}</span>
              <span>导入：{formatTime(status?.fetchedAt ?? null)}</span>
            </div>
            {status && !status.enabled && (
              <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                榜单展示已在系统配置中关闭（`ai.ranking.enabled=false`）。
              </p>
            )}
            {status && status.enabled && entryCount === 0 && (
              <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                尚未导入榜单，模型卡片不会显示排名。
              </p>
            )}
          </div>
        </div>

        {canManage && (
          <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
            <Button size="sm" onClick={() => openDialog('json')} className="gap-1.5">
              <Upload className="h-3.5 w-3.5" />
              导入榜单
            </Button>
            <Button variant="outline" size="sm" onClick={() => openDialog('url')} className="gap-1.5">
              <Link2 className="h-3.5 w-3.5" />
              从 URL 拉取
            </Button>
            {isRuntime && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => resetMutation.mutate()}
                disabled={resetMutation.isPending}
                className="gap-1.5"
              >
                {resetMutation.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                恢复内置
              </Button>
            )}
          </div>
        )}
      </div>

      <AppDialog
        open={mode !== null}
        onClose={closeDialog}
        title={mode === 'url' ? '从 URL 拉取外部榜单' : '导入外部榜单 JSON'}
        description="支持 LMArena 公开导出，或任意包含 model/score 数组的 JSON；导入后立即生效。"
        widthClass="max-w-2xl"
        footer={
          <>
            <Button variant="outline" onClick={closeDialog} disabled={busy}>
              取消
            </Button>
            <Button onClick={submit} disabled={busy} className="gap-1.5">
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : mode === 'url' ? (
                <RefreshCw className="h-4 w-4" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
              {busy ? '处理中…' : mode === 'url' ? '拉取并导入' : '导入'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {mode === 'json' ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  className="gap-1.5"
                >
                  <FileJson className="h-3.5 w-3.5" />
                  选择 JSON 文件
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={(event) => void handleFile(event.target.files?.[0])}
                />
                <span className="text-xs text-muted-foreground">{fileName || '未选择文件'}</span>
              </div>

              <div>
                <label className="block text-xs font-medium mb-1">或直接粘贴 JSON</label>
                <textarea
                  value={jsonText}
                  onChange={(event) => setJsonText(event.target.value)}
                  rows={10}
                  placeholder='[{"model":"gpt-4o","score":1300,"rank":1}] 或 {"entries":[...]}'
                  className="w-full rounded-lg border bg-background px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
            </>
          ) : (
            <div>
              <label className="block text-xs font-medium mb-1">榜单 JSON 地址</label>
              <input
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://example.com/leaderboard.json"
                className="w-full rounded-lg border bg-background px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-ring"
              />
              <p className="mt-1 text-[11px] text-muted-foreground">
                仅支持 https；服务端最多等待 30 秒，文件不超过 5MB。
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1">来源标识</label>
              <input
                value={source}
                onChange={(event) => setSource(event.target.value)}
                placeholder="lmarena（默认）"
                className="w-full rounded-lg border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">榜单日期</label>
              <input
                type="date"
                value={asOf}
                onChange={(event) => setAsOf(event.target.value)}
                className="w-full rounded-lg border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>
          </div>

          <p className="text-[11px] text-muted-foreground">
            支持字段：model / model_key / modelKey、score / elo / rating、display_name、votes。导入时会按分数降序重排名次。
          </p>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/40 p-3 text-sm text-red-700 dark:text-red-300">
              {error}
            </div>
          )}
        </div>
      </AppDialog>
    </div>
  );
}
