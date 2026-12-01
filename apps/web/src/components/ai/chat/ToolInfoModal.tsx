/**
 * ToolInfoModal.tsx
 * 工具说明弹窗：按分类展示工具清单（数据来自 toolMeta 单一来源）。
 */

import { useMemo } from 'react';
import { CATEGORY_DESC, useToolCatalog } from './toolMeta';
import { AppDialog } from '@/components/ui/AppDialog';

interface ToolInfoModalProps {
  open: boolean;
  onClose: () => void;
}

export function ToolInfoModal({ open, onClose }: ToolInfoModalProps) {
  const { catalog, isLoading } = useToolCatalog();

  const groups = useMemo(() => {
    if (!catalog) return [];
    const byCategory = new Map<string, Array<{ name: string; label: string }>>();
    for (const tool of catalog.tools) {
      const list = byCategory.get(tool.category) ?? [];
      list.push({ name: tool.name, label: tool.label });
      byCategory.set(tool.category, list);
    }
    return catalog.categories
      .filter((category) => byCategory.has(category.name))
      .map((category) => ({ category: category.name, tools: byCategory.get(category.name) ?? [] }));
  }, [catalog]);

  if (!open) return null;

  const total = catalog?.tools.length ?? 0;

  return (
    <AppDialog
      open
      onClose={onClose}
      title="可用工具"
      description={isLoading ? '正在加载工具目录…' : `共 ${total} 个 · 写操作会自动弹出确认`}
      widthClass="max-w-2xl"
      footer={
        <p className="w-full text-left text-[11px] text-muted-foreground">
          提示：复杂任务会自动生成执行计划；涉及写入的操作（创建/编辑/删除/分享/授权等）都需要你确认后执行。
        </p>
      }
    >
      <div className="space-y-4">
        {groups.map((group) => (
          <section key={group.category}>
            <div className="mb-1.5 flex items-baseline gap-2">
              <h3 className="text-[13px] font-semibold text-foreground">{group.category}</h3>
              <p className="text-[11px] text-muted-foreground">{CATEGORY_DESC[group.category]}</p>
              <span className="ml-auto text-[10px] text-muted-foreground">{group.tools.length} 个</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {group.tools.map((tool) => (
                <span
                  key={tool.name}
                  className="rounded-md border border-border bg-card px-2 py-0.5 text-[11px] text-muted-foreground"
                  title={tool.name}
                >
                  {tool.label}
                </span>
              ))}
            </div>
          </section>
        ))}
      </div>
    </AppDialog>
  );
}
