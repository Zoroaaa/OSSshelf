/**
 * CorsConfigTab.tsx — 管理面板 - 跨域来源白名单（CORS）配置
 *
 * 后台保存写入 KV 并优先生效；未保存过时展示并回退 Worker 环境变量 CORS_ORIGINS。
 * 仅允许精确 Origin（http(s)://host[:port]），本地开发来源始终放行且只读展示。
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminApi } from '@/services/api';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { ErrorState } from '@/components/ui/AsyncState';
import { useToast } from '@/components/ui/useToast';
import { Globe, Loader2, Plus, RotateCcw, Save, X } from 'lucide-react';
import { cn } from '@/utils';

function getErrorMessage(error: unknown): string | undefined {
  return (error as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message;
}

/** 与后端 normalizeCorsOrigin 保持一致：只接受纯 Origin，容忍末尾单个 `/` */
function normalizeOriginInput(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    if (url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function CorsConfigTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [origins, setOrigins] = useState<string[]>([]);
  const [input, setInput] = useState('');

  const { data: response, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['admin', 'cors'],
    queryFn: () => adminApi.getCors(),
    staleTime: 60_000,
  });
  const config = response?.data?.data;

  useEffect(() => {
    if (config) setOrigins(config.origins);
  }, [config]);

  const saveMutation = useMutation({
    mutationFn: (next: string[]) => adminApi.setCors(next),
    onSuccess: (res) => {
      queryClient.setQueryData(['admin', 'cors'], res);
      toast({ title: '跨域配置已保存', description: '后台配置将优先生效，多边缘节点可能有短暂同步延迟' });
    },
    onError: (e: unknown) => {
      toast({
        title: '保存失败',
        description: getErrorMessage(e) || '请检查来源格式后重试',
        variant: 'destructive',
      });
    },
  });

  const resetMutation = useMutation({
    mutationFn: () => adminApi.resetCors(),
    onSuccess: (res) => {
      queryClient.setQueryData(['admin', 'cors'], res);
      toast({ title: '已恢复使用环境变量', description: '后台覆盖配置已清除' });
    },
    onError: (e: unknown) => {
      toast({
        title: '恢复失败',
        description: getErrorMessage(e) || '请稍后重试',
        variant: 'destructive',
      });
    },
  });

  const addOrigin = () => {
    const origin = normalizeOriginInput(input);
    if (!origin) {
      toast({
        title: '来源格式不正确',
        description: '请填写 http(s)://host[:port]，不要包含路径、查询串或通配符',
        variant: 'destructive',
      });
      return;
    }
    if (origins.includes(origin)) {
      toast({ title: '来源已存在', description: origin });
      setInput('');
      return;
    }
    setOrigins([...origins, origin]);
    setInput('');
  };

  const removeOrigin = (origin: string) => {
    setOrigins(origins.filter((item) => item !== origin));
  };

  const dirty = JSON.stringify(origins) !== JSON.stringify(config?.origins ?? []);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (isError) {
    return (
      <ErrorState
        title="跨域配置加载失败"
        message={error instanceof Error ? error.message : '请检查网络后重试'}
        onRetry={() => void refetch()}
      />
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-sky-500/10 flex items-center justify-center flex-shrink-0">
                <Globe className="h-4 w-4 text-sky-500" />
              </div>
              <div>
                <CardTitle className="text-base">跨域来源白名单（CORS）</CardTitle>
                <CardDescription>允许其他站点从浏览器跨域访问 API 与 WebDAV（/dav）</CardDescription>
              </div>
            </div>
            <span
              className={cn(
                'rounded-full border px-2.5 py-1 text-xs',
                config?.source === 'kv'
                  ? 'border-primary/20 bg-primary/10 text-primary'
                  : 'border-border bg-muted text-muted-foreground'
              )}
            >
              {config?.source === 'kv' ? '后台配置生效中' : '当前来自环境变量 CORS_ORIGINS'}
            </span>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <p className="text-sm font-medium">自定义来源</p>
              <span className="text-xs text-muted-foreground">精确匹配 Origin，不含路径或通配符，最多 100 个</span>
            </div>
            <div className="flex gap-2">
              <Input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addOrigin();
                  }
                }}
                placeholder="https://other-project.example.com"
                aria-label="新增跨域来源"
              />
              <Button type="button" variant="outline" onClick={addOrigin} disabled={!input.trim()}>
                <Plus className="mr-1.5 h-4 w-4" />
                添加
              </Button>
            </div>

            {origins.length === 0 ? (
              <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
                尚未配置自定义来源
              </div>
            ) : (
              <div className="space-y-2">
                {origins.map((origin) => (
                  <div
                    key={origin}
                    className="flex items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2"
                  >
                    <Globe className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
                    <code className="min-w-0 flex-1 truncate text-sm">{origin}</code>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 flex-shrink-0 text-muted-foreground hover:text-destructive"
                      onClick={() => removeOrigin(origin)}
                      aria-label={`移除 ${origin}`}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              onClick={() => saveMutation.mutate(origins)}
              disabled={!dirty || saveMutation.isPending}
            >
              {saveMutation.isPending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Save className="mr-2 h-4 w-4" />
              )}
              保存配置
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => resetMutation.mutate()}
              disabled={config?.source !== 'kv' || resetMutation.isPending}
              title={config?.source === 'kv' ? '删除后台覆盖配置，回退到环境变量 CORS_ORIGINS' : '当前已在使用环境变量配置'}
            >
              {resetMutation.isPending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <RotateCcw className="mr-2 h-4 w-4" />
              )}
              恢复使用环境变量
            </Button>
            {dirty && <span className="text-xs text-amber-600">有未保存的修改</span>}
          </div>

          <div className="space-y-3 rounded-lg border bg-muted/20 p-4 text-xs text-muted-foreground">
            <div className="space-y-1">
              <p className="font-medium text-foreground">配置说明</p>
              <ul className="list-disc space-y-1 pl-4">
                <li>
                  保存后写入 KV 并优先生效（多边缘节点有短暂同步延迟）；后台配置优先于 Worker 环境变量{' '}
                  <code className="rounded bg-muted px-1 py-0.5">CORS_ORIGINS</code>，删除覆盖后可回退。
                </li>
                <li>
                  环境变量当前值：
                  {config?.envOrigins.length ? (
                    <code className="rounded bg-muted px-1 py-0.5">{config.envOrigins.join(', ')}</code>
                  ) : (
                    '未配置'
                  )}
                </li>
                <li>
                  外部网页调用 WebDAV 时会先发起 OPTIONS 预检，需把该页面 Origin（如{' '}
                  <code className="rounded bg-muted px-1 py-0.5">https://your-app.example.com</code>）加入此列表。
                </li>
              </ul>
            </div>
            <div className="space-y-1.5">
              <p className="font-medium text-foreground">本地开发来源（始终放行，无需配置）</p>
              <div className="flex flex-wrap gap-1.5">
                {(config?.defaultOrigins ?? []).map((origin) => (
                  <code key={origin} className="rounded bg-muted px-1.5 py-0.5">
                    {origin}
                  </code>
                ))}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
