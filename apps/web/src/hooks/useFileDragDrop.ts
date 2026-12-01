/**
 * useFileDragDrop.ts
 * 文件拖拽处理 Hook
 *
 * 功能:
 * - 处理文件拖拽上传
 * - 处理文件夹拖拽上传
 * - 拖拽状态管理
 */

import { useState, useCallback } from 'react';
import { useFolderUpload } from '@/hooks/useFolderUpload';
import { useToast } from '@/components/ui/useToast';
import { useQueryClient } from '@tanstack/react-query';
import { presignUpload } from '@/services/presignUpload';
import { getErrorMessage, runWithConcurrency } from '@/utils';

interface UseFileDragDropProps {
  folderId: string | null;
  setUploadProgresses: React.Dispatch<React.SetStateAction<Record<string, number>>>;
  /** 目标存储桶 ID：非默认桶目录下必须传入 */
  bucketId?: string | null;
  /** 团队 ID：在团队工作区拖拽上传时传入 */
  teamId?: string | null;
}

export function useFileDragDrop({ folderId, setUploadProgresses, bucketId, teamId }: UseFileDragDropProps) {
  const [isDragActive, setIsDragActive] = useState(false);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { uploadFolderEntriesDirect } = useFolderUpload({
    currentFolderId: folderId ?? undefined,
    bucketId,
    teamId,
    onFileStart: (name, key) => setUploadProgresses((p) => ({ ...p, [key]: 0 })),
    onFileProgress: (key, progress) => setUploadProgresses((p) => ({ ...p, [key]: progress })),
    onFileDone: (key, deduped) => {
      setUploadProgresses((p) => {
        const n = { ...p };
        delete n[key];
        return n;
      });
      toast(
        deduped
          ? { title: '秒传成功', description: '服务器已有相同文件，未重复占用存储' }
          : { title: '上传成功' }
      );
    },
    onFileError: (key, e: any) => {
      setUploadProgresses((p) => {
        const n = { ...p };
        delete n[key];
        return n;
      });
      toast({ title: '上传失败', description: getErrorMessage(e, '请稍后重试'), variant: 'destructive' });
    },
    onAllDone: () => {
      queryClient.invalidateQueries({ queryKey: ['files'] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
    },
  });

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragActive(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setIsDragActive(false);
  }, []);

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragActive(false);

      const items = e.dataTransfer.items;
      if (!items || items.length === 0) return;

      const entries: FileSystemEntry[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const entry = item?.webkitGetAsEntry?.();
        if (entry) entries.push(entry);
      }

      const hasFolder = entries.some((e) => e.isDirectory);

      if (hasFolder) {
        uploadFolderEntriesDirect(entries);
      } else {
        // 最多 3 并发；整批结束后统一失效一次列表，避免逐文件刷新
        await runWithConcurrency(Array.from(e.dataTransfer.files), 3, async (file) => {
          const key = `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
          setUploadProgresses((p) => ({ ...p, [key]: 0 }));
          try {
            await presignUpload({
              file,
              parentId: folderId || null,
              bucketId,
              teamId,
              onProgress: (progress) => setUploadProgresses((prev) => ({ ...prev, [key]: progress })),
            });
            toast({ title: '上传成功' });
          } catch (e: any) {
            toast({
              title: '上传失败',
              description: e?.message || e?.response?.data?.error?.message,
              variant: 'destructive',
            });
          } finally {
            setUploadProgresses((p) => {
              const n = { ...p };
              delete n[key];
              return n;
            });
          }
        });
        queryClient.invalidateQueries({ queryKey: ['files'] });
        queryClient.invalidateQueries({ queryKey: ['stats'] });
      }
    },
    [folderId, teamId, uploadFolderEntriesDirect, setUploadProgresses, queryClient, toast]
  );

  return {
    isDragActive,
    handleDragOver,
    handleDragLeave,
    handleDrop,
  };
}
