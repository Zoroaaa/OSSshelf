/**
 * BatchRenameRulesDialog.tsx
 * 规则整理：按序号 / 正则替换 / 日期给选中文件批量生成新名。
 *
 * 只在前端生成名称，最终仍走现有 /api/batch/rename：
 * 逐个文件复用单条重命名的权限与路径校验，避免规则引擎绕过后端约束。
 */

import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AppDialog } from '@/components/ui/AppDialog';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useToast } from '@/components/ui/useToast';
import { batchApi } from '@/services/api';
import { decodeFileName, getErrorMessage } from '@/utils';
import type { FileItem } from '@osshelf/shared';
import { splitName, formatDateByPattern, applyRegex, isValidRegex, validateNames } from './renameRules';

type RuleMode = 'sequence' | 'regex' | 'date';

interface BatchRenameRulesDialogProps {
  items: FileItem[];
  onClose: () => void;
  onDone: () => void;
}

export function BatchRenameRulesDialog({ items, onClose, onDone }: BatchRenameRulesDialogProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<RuleMode>('sequence');

  // 序号规则
  const [prefix, setPrefix] = useState('');
  const [start, setStart] = useState(1);
  const [digits, setDigits] = useState(2);
  const [keepExt, setKeepExt] = useState(true);

  // 正则规则
  const [pattern, setPattern] = useState('');
  const [replacement, setReplacement] = useState('');

  // 日期规则
  const [dateSource, setDateSource] = useState<'createdAt' | 'updatedAt' | 'now'>('createdAt');
  const [datePattern, setDatePattern] = useState('YYYY-MM-DD');
  const [datePrefix, setDatePrefix] = useState('');
  const [dateSuffix, setDateSuffix] = useState('');
  const [dateDigits, setDateDigits] = useState(0);

  const renameItems = useMemo(() => {
    return items.map((item, index) => {
      const { base, ext } = splitName(decodeFileName(item.name));
      const suffix = keepExt ? ext : '';

      if (mode === 'sequence') {
        const seq = String(start + index).padStart(Math.max(1, digits), '0');
        return { file: item, newName: `${prefix}${seq}${suffix}` };
      }

      if (mode === 'regex') {
        return { file: item, newName: `${applyRegex(base, pattern, replacement)}${suffix}` };
      }

      const rawDate =
        dateSource === 'now'
          ? new Date()
          : new Date(dateSource === 'createdAt' ? item.createdAt : item.updatedAt);
      const dateText = Number.isNaN(rawDate.getTime()) ? '' : formatDateByPattern(rawDate, datePattern);
      const seq = dateDigits > 0 ? String(start + index).padStart(dateDigits, '0') : '';
      return { file: item, newName: `${datePrefix}${dateText}${seq}${dateSuffix}${suffix}` };
    });
  }, [items, mode, prefix, start, digits, keepExt, pattern, replacement, dateSource, datePattern, datePrefix, dateSuffix, dateDigits]);

  const invalidReason = useMemo(() => {
    if (mode === 'regex' && !isValidRegex(pattern)) return '正则表达式不合法';
    return validateNames(renameItems.map((item) => item.newName));
  }, [mode, pattern, renameItems]);

  const mutation = useMutation({
    mutationFn: () =>
      batchApi.rename(renameItems.map(({ file, newName }) => ({ fileId: file.id, newName }))),
    onSuccess: (res) => {
      const data = res.data.data;
      queryClient.invalidateQueries({ queryKey: ['files'] });
      toast({
        title: data && data.failed > 0 ? '部分重命名失败' : '重命名完成',
        description: data ? `成功 ${data.success} 个，失败 ${data.failed} 个` : undefined,
        variant: data && data.failed > 0 ? 'destructive' : undefined,
      });
      onDone();
      onClose();
    },
    onError: (e) => toast({ title: '重命名失败', description: getErrorMessage(e), variant: 'destructive' }),
  });

  const tab = (key: RuleMode, label: string) => (
    <button
      key={key}
      type="button"
      onClick={() => setMode(key)}
      className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
        mode === key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'
      }`}
    >
      {label}
    </button>
  );

  return (
    <AppDialog
      open
      onClose={onClose}
      stackId="batch-rename-rules-dialog"
      title={`规则重命名（${items.length} 个文件）`}
      widthClass="max-w-lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button
            onClick={() => mutation.mutate()}
            disabled={!!invalidReason || renameItems.length === 0 || mutation.isPending}
          >
            {mutation.isPending ? '提交中…' : '应用重命名'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex gap-1 rounded-lg bg-muted p-1">
          {tab('sequence', '序号')}
          {tab('regex', '正则替换')}
          {tab('date', '日期')}
        </div>

        {mode === 'sequence' && (
          <div className="grid grid-cols-2 gap-3">
            <label className="col-span-2 space-y-1 text-sm">
              <span className="font-medium">前缀</span>
              <Input value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="如 照片_" />
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium">起始序号</span>
              <Input
                type="number"
                min={0}
                value={start}
                onChange={(e) => setStart(Math.max(0, Number(e.target.value) || 0))}
              />
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium">位数</span>
              <Input
                type="number"
                min={1}
                max={8}
                value={digits}
                onChange={(e) => setDigits(Math.min(8, Math.max(1, Number(e.target.value) || 1)))}
              />
            </label>
            <label className="col-span-2 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={keepExt} onChange={(e) => setKeepExt(e.target.checked)} />
              保留原扩展名
            </label>
          </div>
        )}

        {mode === 'regex' && (
          <div className="space-y-3">
            <label className="space-y-1 text-sm">
              <span className="font-medium">匹配正则（作用于主文件名）</span>
              <Input value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="如 ^IMG_(\\d+)" />
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium">替换为</span>
              <Input value={replacement} onChange={(e) => setReplacement(e.target.value)} placeholder="如 图片_$1" />
            </label>
            <p className="text-xs text-muted-foreground">扩展名默认保留，不参与替换。</p>
          </div>
        )}

        {mode === 'date' && (
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 text-sm">
              <span className="font-medium">日期来源</span>
              <select
                value={dateSource}
                onChange={(e) => setDateSource(e.target.value as typeof dateSource)}
                className="h-9 w-full rounded-md border bg-background px-2 text-sm"
              >
                <option value="createdAt">创建时间</option>
                <option value="updatedAt">修改时间</option>
                <option value="now">当前时间</option>
              </select>
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium">日期格式</span>
              <Input value={datePattern} onChange={(e) => setDatePattern(e.target.value)} placeholder="YYYY-MM-DD" />
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium">前缀</span>
              <Input value={datePrefix} onChange={(e) => setDatePrefix(e.target.value)} placeholder="可选" />
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium">后缀</span>
              <Input value={dateSuffix} onChange={(e) => setDateSuffix(e.target.value)} placeholder="可选" />
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium">追加序号位数</span>
              <Input
                type="number"
                min={0}
                max={8}
                value={dateDigits}
                onChange={(e) => setDateDigits(Math.min(8, Math.max(0, Number(e.target.value) || 0)))}
              />
            </label>
          </div>
        )}

        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">预览（前 8 个）</p>
          <ul className="max-h-40 divide-y overflow-y-auto rounded-lg border text-xs">
            {renameItems.slice(0, 8).map(({ file, newName }) => (
              <li key={file.id} className="flex items-center gap-2 px-3 py-1.5">
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{decodeFileName(file.name)}</span>
                <span className="flex-shrink-0">→</span>
                <span className="min-w-0 flex-1 truncate font-medium">{newName}</span>
              </li>
            ))}
          </ul>
          {renameItems.length > 8 && (
            <p className="text-[11px] text-muted-foreground">其余 {renameItems.length - 8} 个文件按同样规则处理</p>
          )}
        </div>

        {invalidReason && <p className="text-xs text-destructive">{invalidReason}</p>}
      </div>
    </AppDialog>
  );
}
