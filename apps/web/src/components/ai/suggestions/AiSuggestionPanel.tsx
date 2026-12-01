/**
 * AiSuggestionPanel.tsx — 可执行 AI 建议面板
 *
 * 建议来自 GET /api/ai/suggestions，每条 action 都对应一个真实工具调用；
 * 写/破坏性动作走 confirmAction，执行后刷新建议与相关数据。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Database,
  HardDrive,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import { aiApi } from '@/services/api';
import type { AiSuggestion, AiSuggestionAction } from '@/services/ai';
import { Button } from '@/components/ui/Button';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/AsyncState';
import { confirmAction } from '@/components/ui/useConfirm';
import { toast } from '@/components/ui/useToast';
import { cn } from '@/utils';

const CATEGORY_META: Record<
  AiSuggestion['category'],
  { label: string; icon: typeof Sparkles; className: string }
> = {
  metadata: { label: '元数据', icon: Wand2, className: 'text-violet-500 bg-violet-500/10' },
  index: { label: '索引', icon: Database, className: 'text-blue-500 bg-blue-500/10' },
  storage: { label: '存储', icon: HardDrive, className: 'text-amber-500 bg-amber-500/10' },
  security: { label: '安全', icon: ShieldAlert, className: 'text-orange-500 bg-orange-500/10' },
  trash: { label: '回收站', icon: Trash2, className: 'text-red-500 bg-red-500/10' },
  notification: { label: '通知', icon: Bell, className: 'text-cyan-500 bg-cyan-500/10' },
};

const SEVERITY_META: Record<AiSuggestion['severity'], { border: string; badge: string }> = {
  info: { border: 'border-border', badge: 'bg-muted text-muted-foreground' },
  warning: { border: 'border-amber-500/40', badge: 'bg-amber-500/10 text-amber-600' },
  critical: { border: 'border-destructive/50', badge: 'bg-destructive/10 text-destructive' },
};

interface AiSuggestionPanelProps {
  /** 仪表盘上只展示前 N 条，避免首屏过长 */
  maxItems?: number;
  className?: string;
}

export function AiSuggestionPanel({ maxItems, className }: AiSuggestionPanelProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['ai-suggestions'],
    queryFn: () => aiApi.suggestions.list(),
    staleTime: 60_000,
    retry: 1,
  });

  const applyMutation = useMutation({
    mutationFn: (payload: { toolName: string; items: Array<Record<string, unknown>>; confirm?: boolean }) =>
      aiApi.suggestions.apply(payload),
  });

  const report = data?.data?.data;
  const suggestions = maxItems ? (report?.suggestions ?? []).slice(0, maxItems) : (report?.suggestions ?? []);

  const handleApply = async (suggestion: AiSuggestion, action: AiSuggestionAction) => {
    if (action.items.length === 0) return;
    const ok = await confirmAction({
      title: `${action.label}？`,
      description: `${suggestion.title}：${suggestion.description}`,
      impact: action.destructive
        ? `将影响 ${action.items.length} 项，其中不可恢复的操作会直接生效`
        : action.items.length > 1
          ? `将执行 ${action.items.length} 次操作`
          : undefined,
      level: action.destructive ? 'danger' : action.items.length > 1 ? 'warn' : 'info',
      confirmText: action.destructive ? '确认执行' : '执行',
    });
    if (!ok) return;

    try {
      const res = await applyMutation.mutateAsync({
        toolName: action.toolName,
        items: action.items.map((item) => ({ ...item.args, _label: item.label })),
        confirm: action.destructive,
      });
      const result = res.data.data;
      if (!result) {
        toast({ title: '执行结果为空', variant: 'destructive' });
        return;
      }
      toast({
        title: `已执行 ${result.successCount} 项`,
        description: result.failCount > 0 ? `${result.failCount} 项失败，可展开查看原因` : undefined,
        variant: result.failCount > 0 ? 'destructive' : 'default',
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['ai-suggestions'] }),
        queryClient.invalidateQueries({ queryKey: ['stats'] }),
        queryClient.invalidateQueries({ queryKey: ['files'] }),
      ]);
    } catch (error) {
      const message =
        (error as { response?: { data?: { error?: { message?: string } } } }).response?.data?.error?.message ??
        (error instanceof Error ? error.message : '执行失败');
      toast({ title: '执行失败', description: message, variant: 'destructive' });
    }
  };

  return (
    <section className={cn('rounded-xl border bg-card', className)} aria-labelledby="ai-suggestion-title">
      <div className="flex items-center justify-between border-b px-4 py-3 lg:px-5">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-primary" />
          <h2 id="ai-suggestion-title" className="text-sm font-semibold">
            AI 建议
          </h2>
          {report && (
            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
              {report.suggestions.length} 项
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            onClick={() => refetch()}
            aria-label="刷新 AI 建议"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')} />
          </button>
          <button
            type="button"
            className="text-xs text-muted-foreground transition-colors hover:text-foreground"
            onClick={() => navigate('/ai-chat')}
          >
            去对话
          </button>
        </div>
      </div>

      <div className="p-3 lg:p-4">
        {isLoading ? (
          <LoadingState rows={2} label="正在分析文件库..." />
        ) : isError ? (
          <ErrorState title="建议加载失败" onRetry={() => refetch()} className="min-h-[120px]" />
        ) : suggestions.length === 0 ? (
          <EmptyState
            title="暂无需要处理的建议"
            description="文件元数据、索引与分享状态都正常"
            className="min-h-[120px]"
          />
        ) : (
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            {suggestions.map((suggestion) => {
              const meta = CATEGORY_META[suggestion.category];
              const severity = SEVERITY_META[suggestion.severity];
              const Icon = meta.icon;
              return (
                <article
                  key={suggestion.id}
                  className={cn('flex flex-col gap-2 rounded-lg border p-3', severity.border)}
                >
                  <div className="flex items-start gap-2">
                    <span className={cn('mt-0.5 rounded-md p-1.5', meta.className)}>
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h3 className="text-sm font-medium">{suggestion.title}</h3>
                        <span className={cn('rounded-full px-1.5 py-0.5 text-[10px] font-medium', severity.badge)}>
                          {suggestion.severity === 'critical'
                            ? '紧急'
                            : suggestion.severity === 'warning'
                              ? '建议处理'
                              : '优化'}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{suggestion.description}</p>
                      {suggestion.targets.length > 0 && (
                        <p className="mt-1 truncate text-[11px] text-muted-foreground/80">
                          例如：{suggestion.targets.slice(0, 2).map((target) => target.label).join('、')}
                          {suggestion.targets.length > 2 ? ` 等 ${suggestion.targets.length} 项` : ''}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {suggestion.actions.map((action) => (
                      <Button
                        key={action.id}
                        size="sm"
                        variant={action.destructive ? 'destructive' : 'outline'}
                        className="h-8 w-full text-xs sm:w-auto"
                        disabled={applyMutation.isPending || action.items.length === 0}
                        onClick={() => handleApply(suggestion, action)}
                      >
                        {action.destructive ? <AlertTriangle className="mr-1 h-3.5 w-3.5" /> : <CheckCircle2 className="mr-1 h-3.5 w-3.5" />}
                        {action.label}
                        {action.estimatedAiCalls > 1 ? (
                          <span className="ml-1 opacity-70">· {action.estimatedAiCalls} 次模型调用</span>
                        ) : null}
                      </Button>
                    ))}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
