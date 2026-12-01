/**
 * FilesSelectionBar.tsx
 * 文件页批量操作条（AI 处理 / 批量下载 / 批量删除）
 *
 * 约束：
 * - 仅在存在选中项时渲染。
 * - 批量下载后端单次上限 100，超限在此拦截并提示，避免直接 400。
 */

import { CheckCircle2, Download, ListOrdered, ShieldCheck, Tag, Trash2, Wand2, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/useToast';
import { aiApi } from '@/services/api';
import type { FileItem } from '@osshelf/shared';
import { getErrorMessage } from '@/utils';

interface FilesSelectionBarProps {
  selectedIds: string[];
  selectedItems: FileItem[];
  undeletableCount: number;
  isZipPending: boolean;
  isDeletePending: boolean;
  onClear: () => void;
  onBatchDelete: () => void;
  onBatchZip: () => void;
  onBatchTag: () => void;
  onBatchPermission: () => void;
  onBatchRename: () => void;
  onAiProcessed: () => void;
}

export function FilesSelectionBar({
  selectedIds,
  selectedItems,
  undeletableCount,
  isZipPending,
  isDeletePending,
  onClear,
  onBatchDelete,
  onBatchZip,
  onBatchTag,
  onBatchPermission,
  onBatchRename,
  onAiProcessed,
}: FilesSelectionBarProps) {
  const { toast } = useToast();

  const handleAiProcess = async () => {
    const codeExts = [
      'js', 'ts', 'jsx', 'tsx', 'py', 'java', 'go', 'rs', 'c', 'cpp', 'h', 'cs', 'rb', 'php',
      'swift', 'kt', 'scala', 'r', 'sql', 'sh', 'bash', 'yaml', 'yml', 'json', 'xml', 'html',
      'css', 'scss', 'vue', 'svelte', 'md', 'txt', 'log', 'csv',
    ];
    const docExts = ['pdf', 'doc', 'docx', 'rtf', 'odt'];
    const sheetExts = ['xls', 'xlsx', 'ods'];
    const hasEditable = selectedItems.some((f) => {
      const ext = f.name.split('.').pop()?.toLowerCase() || '';
      return (
        f.mimeType?.startsWith('text/') ||
        f.mimeType === 'application/json' ||
        codeExts.includes(ext) ||
        docExts.includes(ext) ||
        sheetExts.includes(ext) ||
        ext === 'md'
      );
    });
    const hasImages = selectedItems.some((f) => f.mimeType?.startsWith('image/'));

    if (!hasEditable && !hasImages) {
      toast({
        title: '无可处理文件',
        description: '选中的文件中没有可生成摘要或标签的文件',
        variant: 'destructive',
      });
      return;
    }

    const types: ('summary' | 'tags')[] = [];
    if (hasEditable) types.push('summary');
    if (hasImages) types.push('tags');

    try {
      const res = await aiApi.processSelected({ fileIds: selectedIds, types });
      if (res.data.success && res.data.data) {
        toast({ title: 'AI处理任务已提交', description: res.data.data.message });
        onAiProcessed();
      }
    } catch (e) {
      toast({ title: '提交失败', description: getErrorMessage(e), variant: 'destructive' });
    }
  };

  const handleBatchZip = () => {
    if (selectedIds.length > 100) {
      toast({ title: '批量下载最多 100 个文件', description: '请减少选择后重试', variant: 'destructive' });
      return;
    }
    onBatchZip();
  };

  const handleBatchPermission = () => {
    if (selectedIds.length > 50) {
      toast({ title: '批量授权最多 50 个文件', description: '请减少选择后重试', variant: 'destructive' });
      return;
    }
    onBatchPermission();
  };

  const handleBatchTag = () => {
    if (selectedIds.length > 100) {
      toast({ title: '批量打标签最多 100 个文件', description: '请减少选择后重试', variant: 'destructive' });
      return;
    }
    onBatchTag();
  };

  const handleBatchRename = () => {
    if (selectedIds.length > 100) {
      toast({ title: '批量重命名最多 100 个文件', description: '请减少选择后重试', variant: 'destructive' });
      return;
    }
    onBatchRename();
  };

  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 bg-primary/10 border border-primary/20 rounded-lg text-sm sm:gap-3 sm:px-4">
      <CheckCircle2 className="h-4 w-4 text-primary" />
      <span className="font-medium">已选中 {selectedIds.length} 个</span>
      {undeletableCount > 0 && (
        <span className="text-xs text-destructive">{undeletableCount} 个共享项目无删除权限（需管理员权限）</span>
      )}
      <div className="flex-1" />
      <Button variant="outline" size="sm" onClick={onClear}>
        <X className="h-3.5 w-3.5 mr-1" />
        取消
      </Button>
      <Button variant="outline" size="sm" onClick={handleAiProcess}>
        <Wand2 className="h-3.5 w-3.5 mr-1" />
        AI处理
      </Button>
      <Button variant="outline" size="sm" onClick={handleBatchTag}>
        <Tag className="h-3.5 w-3.5 mr-1" />
        打标签
      </Button>
      <Button variant="outline" size="sm" onClick={handleBatchPermission}>
        <ShieldCheck className="h-3.5 w-3.5 mr-1" />
        授权
      </Button>
      <Button variant="outline" size="sm" onClick={handleBatchRename}>
        <ListOrdered className="h-3.5 w-3.5 mr-1" />
        规则重命名
      </Button>
      <Button variant="outline" size="sm" onClick={handleBatchZip} disabled={isZipPending}>
        <Download className="h-3.5 w-3.5 mr-1" />
        批量下载
      </Button>
      <Button
        variant="destructive"
        size="sm"
        onClick={onBatchDelete}
        disabled={isDeletePending}
        title={undeletableCount > 0 ? '无删除权限的项目会被跳过，并在完成后保留选中' : undefined}
      >
        <Trash2 className="h-3.5 w-3.5 mr-1" />
        批量删除
      </Button>
    </div>
  );
}
