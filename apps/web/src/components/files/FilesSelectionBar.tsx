/**
 * FilesSelectionBar.tsx
 * 文件页批量操作条（AI 摘要 / 批量下载 / 批量删除）
 *
 * 约束：
 * - 仅在存在选中项时渲染；「全选」入口只在这里，顶部工具栏不再重复。
 * - 文件夹会由后端逐级展开为后代文件，前端不做本地展开。
 * - 批量下载后端单次上限 100，超限在此拦截并提示，避免直接 400。
 */

import { useQuery } from '@tanstack/react-query';
import {
  CheckCircle2,
  CheckSquare,
  Download,
  FolderInput,
  ListOrdered,
  ShieldCheck,
  Tag,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/useToast';
import { aiApi } from '@/services/api';
import { getErrorMessage } from '@/utils';

interface FilesSelectionBarProps {
  selectedIds: string[];
  allSelected: boolean;
  undeletableCount: number;
  isZipPending: boolean;
  isDeletePending: boolean;
  isMovePending?: boolean;
  onClear: () => void;
  onSelectAll: () => void;
  onBatchDelete: () => void;
  onBatchMove?: () => void;
  onBatchZip: () => void;
  onBatchTag: () => void;
  onBatchPermission: () => void;
  onBatchRename: () => void;
  onAiProcessed: () => void;
}

export function FilesSelectionBar({
  selectedIds,
  allSelected,
  undeletableCount,
  isZipPending,
  isDeletePending,
  isMovePending,
  onClear,
  onSelectAll,
  onBatchDelete,
  onBatchMove,
  onBatchZip,
  onBatchTag,
  onBatchPermission,
  onBatchRename,
  onAiProcessed,
}: FilesSelectionBarProps) {
  const { toast } = useToast();
  const { data: aiStatus } = useQuery({
    queryKey: ['ai-status'],
    queryFn: () => aiApi.getStatus().then((res) => res.data.data),
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  const handleAiProcess = async () => {
    // 状态未加载完不拦截，交给后端判定；只有明确不可用时才提前给出原因
    if (aiStatus && !aiStatus.features?.summary) {
      toast({ title: 'AI 摘要不可用', description: '请先在 AI 设置中配置可用的模型', variant: 'destructive' });
      return;
    }
    if (aiStatus && !aiStatus.queueConfigured) {
      toast({ title: 'AI 摘要不可用', description: 'AI 任务队列未配置，请联系管理员', variant: 'destructive' });
      return;
    }

    // 文件类型分流完全交给后端：summary（文本/文档/音视频）+ tags（图片描述）
    try {
      const res = await aiApi.processSelected({ fileIds: selectedIds, types: ['summary', 'tags'] });
      if (res.data.success && res.data.data) {
        toast({ title: 'AI摘要任务已提交', description: res.data.data.message });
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
    <div className="sticky top-[calc(var(--app-header-h)+var(--safe-area-inset-top))] z-sticky lg:static flex flex-wrap items-center gap-2 px-3 py-2.5 bg-background/95 backdrop-blur bg-primary/10 border border-primary/20 rounded-lg text-sm sm:gap-3 sm:px-4">
      <CheckCircle2 className="h-4 w-4 text-primary" />
      <span className="font-medium">已选中 {selectedIds.length} 个</span>
      <Button variant="ghost" size="sm" className="h-7 px-2" onClick={onSelectAll}>
        <CheckSquare className="h-3.5 w-3.5 mr-1" />
        {allSelected ? '取消全选' : '全选'}
      </Button>
      {undeletableCount > 0 && (
        <span className="text-xs text-destructive">{undeletableCount} 个共享项目无删除权限（需管理员权限）</span>
      )}
      <div className="flex-1" />
      <Button variant="outline" size="sm" onClick={onClear}>
        <X className="h-3.5 w-3.5 mr-1" />
        取消
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={handleAiProcess}
        title="对选中文件生成摘要；选中文件夹会逐级穿透处理其中的文件"
      >
        <Wand2 className="h-3.5 w-3.5 mr-1" />
        AI摘要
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
      {onBatchMove && (
        <Button variant="outline" size="sm" onClick={onBatchMove} disabled={isMovePending}>
          <FolderInput className="h-3.5 w-3.5 mr-1" />
          移动
        </Button>
      )}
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
