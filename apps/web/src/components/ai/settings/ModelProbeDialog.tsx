/**
 * ModelProbeDialog.tsx
 * 一键批量测试模型可用性与延迟（连通性、TTFT、p50/p95、成功率）。
 * 不做质量评分；结果由后端队列写入 probe 表，前端只轮询展示。
 */

import { useEffect, useMemo, useState } from 'react';
import { Loader2, PlayCircle, RefreshCw } from 'lucide-react';
import { AppDialog } from '@/components/ui/AppDialog';
import { Button } from '@/components/ui/Button';
import { aiApi, type AiModel, type AiProbeRunDetail } from '@/services/ai';

interface ModelProbeDialogProps {
  open: boolean;
  onClose: () => void;
  models: AiModel[];
}

function formatMs(value: number | null): string {
  if (value === null) return '—';
  return value >= 1000 ? `${(value / 1000).toFixed(1)}s` : `${value}ms`;
}

function statusLabel(status: string): string {
  if (status === 'completed') return '已完成';
  if (status === 'partial') return '部分失败';
  if (status === 'running') return '执行中';
  if (status === 'failed') return '失败';
  return '排队中';
}

export function ModelProbeDialog({ open, onClose, models }: ModelProbeDialogProps) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [repeats, setRepeats] = useState(2);
  const [runId, setRunId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AiProbeRunDetail | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const testable = useMemo(() => models.filter((model) => !model.isReadonly || model.provider === 'workers_ai'), [models]);

  useEffect(() => {
    if (!open) return;
    setSelected(new Set(testable.map((model) => model.id)));
    setRunId(null);
    setDetail(null);
    setError(null);
  }, [open, testable]);

  useEffect(() => {
    if (!runId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const response = await aiApi.config.getProbeRun(runId);
        if (cancelled) return;
        if (response.data.success && response.data.data) {
          const next = response.data.data;
          setDetail(next);
          if (next.run.status === 'pending' || next.run.status === 'running') {
            timer = setTimeout(poll, 1500);
          }
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : '查询批量测试结果失败');
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [runId]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const start = async () => {
    if (selected.size === 0) {
      setError('至少选择一个模型');
      return;
    }
    setStarting(true);
    setError(null);
    setDetail(null);
    try {
      const response = await aiApi.config.probeBatch({ modelIds: [...selected], repeats });
      if (response.data.success && response.data.data) {
        setRunId(response.data.data.id);
      } else {
        setError(response.data.error?.message ?? '创建批量测试失败');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建批量测试失败');
    } finally {
      setStarting(false);
    }
  };

  const running = detail?.run.status === 'pending' || detail?.run.status === 'running';

  return (
    <AppDialog
      open={open}
      onClose={onClose}
      title="批量测试模型"
      description="只测可用性与延迟（TTFT、p50/p95、成功率），不做质量评分。"
      widthClass="max-w-3xl"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
          <Button onClick={start} disabled={starting || running} className="gap-2">
            {starting || running ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlayCircle className="h-4 w-4" />}
            {runId ? '重新测试' : '开始测试'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            重复次数
            <input
              type="number"
              min={1}
              max={10}
              value={repeats}
              onChange={(event) => setRepeats(Math.min(10, Math.max(1, Number(event.target.value) || 1)))}
              className="w-16 h-8 rounded-md border bg-background px-2 text-sm"
            />
          </label>
          <div className="flex items-center gap-2 ml-auto">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setSelected(new Set(testable.map((model) => model.id)))}
            >
              全选
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setSelected(new Set())}>
              清空
            </Button>
            <span className="text-xs text-muted-foreground">已选 {selected.size}/{testable.length}</span>
          </div>
        </div>

        <div className="max-h-48 overflow-y-auto rounded-lg border divide-y">
          {testable.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">没有可测试的模型</p>
          ) : (
            testable.map((model) => (
              <label key={model.id} className="flex items-center gap-3 p-2.5 text-sm cursor-pointer hover:bg-accent/50">
                <input
                  type="checkbox"
                  checked={selected.has(model.id)}
                  onChange={() => toggle(model.id)}
                  className="h-4 w-4"
                />
                <span className="min-w-0 flex-1">
                  <span className="font-medium truncate block">{model.name}</span>
                  <span className="text-xs text-muted-foreground font-mono truncate block">{model.modelId}</span>
                </span>
              </label>
            ))
          )}
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/40 p-3 text-sm text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        {detail && (
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-sm">
              <RefreshCw className={`h-4 w-4 ${running ? 'animate-spin' : ''}`} />
              <span className="font-medium">{statusLabel(detail.run.status)}</span>
              <span className="text-muted-foreground">
                {detail.run.completedCount}/{detail.run.modelCount} 个模型 · 每个 {detail.run.repeats} 次
              </span>
            </div>
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-sm">
                <thead className="bg-muted/60 text-xs text-muted-foreground">
                  <tr>
                    <th className="text-left p-2">模型</th>
                    <th className="text-right p-2">成功率</th>
                    <th className="text-right p-2">TTFT p50/p95</th>
                    <th className="text-right p-2">延迟 p50/p95</th>
                    <th className="text-left p-2">错误</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.models.map((item) => (
                    <tr key={item.modelRowId} className="border-t">
                      <td className="p-2 min-w-40">
                        <span className="font-medium block truncate">{item.modelName || item.modelKey}</span>
                        <span className="text-[10px] text-muted-foreground font-mono">{item.modelKey}</span>
                      </td>
                      <td className="p-2 text-right whitespace-nowrap">
                        {Math.round(item.successRate * 100)}% ({item.okCount}/{item.total})
                      </td>
                      <td className="p-2 text-right whitespace-nowrap">
                        {formatMs(item.ttftP50)} / {formatMs(item.ttftP95)}
                      </td>
                      <td className="p-2 text-right whitespace-nowrap">
                        {formatMs(item.latencyP50)} / {formatMs(item.latencyP95)}
                      </td>
                      <td className="p-2 text-xs text-red-600 dark:text-red-400 max-w-56 truncate" title={item.lastError ?? ''}>
                        {item.lastError ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-muted-foreground">
              视觉模型只记录总延迟（图片请求非流式），TTFT 显示为 —。
            </p>
          </div>
        )}
      </div>
    </AppDialog>
  );
}
