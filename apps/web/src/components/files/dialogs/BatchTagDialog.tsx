/**
 * BatchTagDialog.tsx
 * 批量打标签：对文件页选中的多个文件一次性添加同一组标签。
 *
 * 设计：
 * - 标签来源是当前用户的标签库（/permissions/tags/user），可多选；
 * - 允许直接输入新标签名，提交时后端会补建标签定义；
 * - 结果按后端返回的成功/失败数量提示，不做乐观更新，避免权限不足时显示假成功。
 */

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2, Plus, Search, X } from 'lucide-react';
import { permissionsApi } from '@/services/api';
import { TAG_COLORS } from '@osshelf/shared';
import { AppDialog } from '@/components/ui/AppDialog';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/useToast';
import { cn, getErrorMessage } from '@/utils';

interface BatchTagDialogProps {
  fileIds: string[];
  onClose: () => void;
  onDone: () => void;
}

export function BatchTagDialog({ fileIds, onClose, onDone }: BatchTagDialogProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<Map<string, string>>(new Map());
  const [search, setSearch] = useState('');
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState<string>(TAG_COLORS[0] ?? '#6366f1');

  const { data: allTags = [], isLoading } = useQuery({
    queryKey: ['user-tags'],
    queryFn: () => permissionsApi.getUserTags().then((r) => r.data.data ?? []),
    staleTime: 30_000,
  });

  const definitions = useMemo(() => {
    const map = new Map<string, string>();
    for (const tag of allTags) if (!map.has(tag.name)) map.set(tag.name, tag.color || '#6366f1');
    return map;
  }, [allTags]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...definitions.entries()].filter(([name]) => !q || name.toLowerCase().includes(q));
  }, [definitions, search]);

  const toggle = (name: string, color: string) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(name)) next.delete(name);
      else next.set(name, color);
      return next;
    });
  };

  const addNew = () => {
    const name = newName.trim();
    if (!name) return;
    if (name.length > 50) {
      toast({ title: '标签名最多 50 个字符', variant: 'destructive' });
      return;
    }
    setSelected((prev) => new Map(prev).set(name, definitions.get(name) ?? newColor));
    setNewName('');
  };

  const mutation = useMutation({
    mutationFn: () =>
      permissionsApi.batchAddTags({
        fileIds,
        tags: [...selected.entries()].map(([name, color]) => ({ name, color })),
      }),
    onSuccess: (res) => {
      const data = res.data.data;
      queryClient.invalidateQueries({ queryKey: ['file-tags-batch'] });
      queryClient.invalidateQueries({ queryKey: ['tag-stats'] });
      queryClient.invalidateQueries({ queryKey: ['user-tags'] });
      toast({
        title: '标签已添加',
        description: data
          ? `成功 ${data.succeeded} 个文件，新增 ${data.added} 条标签${data.failed ? `，${data.failed} 个无写权限` : ''}`
          : undefined,
        variant: data?.failed ? 'destructive' : undefined,
      });
      onDone();
      onClose();
    },
    onError: (e) => toast({ title: '添加失败', description: getErrorMessage(e), variant: 'destructive' }),
  });

  return (
    <AppDialog
      open
      onClose={onClose}
      stackId="batch-tag-dialog"
      title={`批量打标签（${fileIds.length} 个文件）`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button onClick={() => mutation.mutate()} disabled={selected.size === 0 || mutation.isPending}>
            {mutation.isPending ? '提交中…' : `应用到 ${fileIds.length} 个文件`}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {selected.size > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {[...selected.entries()].map(([name, color]) => (
              <span
                key={name}
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium"
                style={{ backgroundColor: `${color}20`, color }}
              >
                {name}
                <button type="button" onClick={() => toggle(name, color)} aria-label={`移除 ${name}`}>
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索已有标签…"
            className="h-9 pl-8 text-sm"
          />
        </div>

        <div className="max-h-52 overflow-y-auto rounded-lg border">
          {isLoading ? (
            <div className="flex items-center justify-center py-6">
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            </div>
          ) : filtered.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">没有匹配的标签，可在下方直接新建</p>
          ) : (
            <ul className="divide-y">
              {filtered.map(([name, color]) => {
                const active = selected.has(name);
                return (
                  <li key={name}>
                    <button
                      type="button"
                      onClick={() => toggle(name, color)}
                      className={cn(
                        'flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors',
                        active ? 'bg-primary/10' : 'hover:bg-accent/40'
                      )}
                    >
                      <span className="h-2.5 w-2.5 flex-shrink-0 rounded-full" style={{ backgroundColor: color }} />
                      <span className="min-w-0 flex-1 truncate">{name}</span>
                      {active && <Check className="h-4 w-4 text-primary" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="space-y-2 rounded-lg border border-dashed p-3">
          <p className="text-xs font-medium">新建标签</p>
          <div className="flex gap-2">
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addNew();
                }
              }}
              placeholder="标签名"
              className="h-9 text-sm"
            />
            <Button variant="outline" size="sm" className="h-9 flex-shrink-0" onClick={addNew}>
              <Plus className="mr-1 h-3.5 w-3.5" />
              加入
            </Button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {TAG_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={`选择颜色 ${color}`}
                onClick={() => setNewColor(color)}
                className={cn(
                  'h-5 w-5 rounded-full border-2',
                  newColor === color ? 'border-foreground' : 'border-transparent'
                )}
                style={{ backgroundColor: color }}
              />
            ))}
          </div>
        </div>
      </div>
    </AppDialog>
  );
}
