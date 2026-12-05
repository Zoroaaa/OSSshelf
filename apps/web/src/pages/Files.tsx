/**
 * Files.tsx
 * 文件管理页面
 *
 * 功能:
 * - 文件列表展示 (列表/网格/瀑布流)
 * - 右键菜单
 * - 键盘快捷键
 * - 批量操作
 * - 文件上传/下载
 * - 移动端触摸手势
 */

import { useCallback, useMemo, useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { useFileStore } from '@/stores/files';
import type { AdvancedSearchCondition } from '@/types/files';
import { useAuthStore } from '@/stores/auth';
import {
  filesApi,
  batchApi,
  bucketsApi,
  permissionsApi,
  shareApi,
  searchApi,
  migrateApi,
  type StorageBucket,
} from '@/services/api';
import { presignUpload } from '@/services/presignUpload';
import { enqueueOfflineUpload, isNetworkError } from '@/services/offlineUploadQueue';
import { downloadFile, DownloadTooLargeError } from '@/services/downloadFile';
import { useFileKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useFolderUpload } from '@/hooks/useFolderUpload';
import { BreadcrumbNav, type BreadcrumbItem } from '@/components/ui/BreadcrumbNav';
import { FilePreview } from '@/components/files/FilePreview';
import { RenameDialog, BatchTagDialog, BatchRenameRulesDialog } from '@/components/files/dialogs';
import { FileTagsManager } from '@/components/files/tags';
import { FilePermissionManager, FilePermissionsDialog } from '@/components/files/permissions';
import { FolderSettings } from '@/components/files/FolderSettings';
import { useToast } from '@/components/ui/useToast';
import { Button } from '@/components/ui/Button';
import { confirmAction } from '@/components/ui/useConfirm';
import { Upload } from 'lucide-react';
import { ERROR_CODES } from '@osshelf/shared';
import type { FileItem } from '@osshelf/shared';
import { copyToClipboard, decodeFileName, getErrorMessage, runWithConcurrency } from '@/utils';

import {
  NewFolderDialog,
  NewFileDialog,
  FILE_TEMPLATES,
  ShareDialog,
  FileListContainer,
  Pagination,
  ShareTargetInbox,
} from '@/components/files';
import { readSharedFiles, clearSharedFiles, type SharedFile } from '@/utils/shareTarget';
import { parseProtocolPath, resolveProtocolFolder } from '@/utils/protocolPath';
import { useFileHandlers } from '@/hooks/useFileHandlers';
import { LocalFilePreviewDialog } from '@/components/files/LocalFilePreviewDialog';
import { MobileFilesToolbar, MobileSearchPanel } from '@/components/files/MobileFilesToolbar';
import { FilesDesktopToolbar } from '@/components/files/FilesDesktopToolbar';
import { AiOrganizeDialog } from '@/components/ai/organize/AiOrganizeDialog';
import { FilesSelectionBar } from '@/components/files/FilesSelectionBar';
import { FilesUploadProgress } from '@/components/files/FilesUploadProgress';
import { OfflineQueueButton } from '@/components/files/OfflineQueueButton';
import { UploadLinkDialog } from '@/components/files/dialogs';
import { DirectLinkDialog } from '@/components/files/dialogs';
import { VersionHistory } from '@/components/files/VersionHistory';
import { FolderPickerDialog } from '@/components/files/dialogs';
import { MigrateBucketDialog } from '@/components/files/dialogs';
import { FileDetailPanel } from '@/components/files/dialogs';
import { MobileDialog, MobileDialogFooter, MobileDialogAction } from '@/components/ui/MobileDialog';
import { ErrorState } from '@/components/ui/AsyncState';
import { AppDialog } from '@/components/ui/AppDialog';
import { useFileMutations } from '@/hooks/useFileMutations';
import { useFileDragDrop } from '@/hooks/useFileDragDrop';
import { useFileSearch } from '@/hooks/useFileSearch';
import { useFileContextMenu } from '@/hooks/useFileContextMenu';
import { useFilesPageState } from '@/hooks/useFilesPageState';

export default function Files() {
  const { folderId } = useParams<{ folderId: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { token } = useAuthStore();
  const {
    viewMode,
    setViewMode,
    selectedFiles,
    selectedFileItems,
    toggleFileSelection,
    setSelectedFiles,
    clearSelection,
    selectAll,
    sortBy,
    sortOrder,
    setSort,
    setFocusedFile,
    getNextFileId,
  } = useFileStore();

  const pageState = useFilesPageState();
  const {
    showNewFolderDialog,
    setShowNewFolderDialog,
    newFolderName,
    setNewFolderName,
    newFolderBucketId,
    setNewFolderBucketId,
    showNewFileDialog,
    setShowNewFileDialog,
    newFileName,
    setNewFileName,
    newFileContent,
    setNewFileContent,
    newFileExtension,
    setNewFileExtension,
    newFileParentId,
    setNewFileParentId,
    uploadProgresses,
    setUploadProgresses,
    shareFileId,
    setShareFileId,
    previewFile,
    setPreviewFile,
    renameFile,
    setRenameFile,
    moveFile,
    setMoveFile,
    tagsFile,
    setTagsFile,
    permissionFile,
    setPermissionFile,
    folderSettingsFile,
    setFolderSettingsFile,
    fileInputRef,
    folderInputRef,
    searchInputRef,
    resetNewFolderDialog,
    resetNewFileDialog,
  } = pageState;

  // ── Phase 6 new state ──────────────────────────────────────────────────
  const [uploadLinkFolder, setUploadLinkFolder] = useState<{ id: string; name: string } | null>(null);
  const [showFolderPicker, setShowFolderPicker] = useState(false);
  const [showMigrateDialog, setShowMigrateDialog] = useState(false);
  const [showAiOrganize, setShowAiOrganize] = useState(false);
  const [shareFileItem, setShareFileItem] = useState<{ id: string; isFolder: boolean } | null>(null);
  const [directLinkFile, setDirectLinkFile] = useState<{ id: string; name: string } | null>(null);

  // ── Phase 7.5: 版本历史 ────────────────────────────────────────────────────
  const [versionHistoryFile, setVersionHistoryFile] = useState<FileItem | null>(null);

  // ── 分页状态 ─────────────────────────────────────────────────────────────
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(20);

  // ── Phase 7: 搜索历史 ────────────────────────────────────────────────────
  const [showSearchHistory, setShowSearchHistory] = useState(false);
  const { data: searchHistoryData, refetch: refetchHistory } = useQuery({
    queryKey: ['search-history'],
    queryFn: () => searchApi.history().then((r) => r.data.data ?? []),
    enabled: false, // 手动触发
  });

  const handleClearSearchHistory = useCallback(async () => {
    await searchApi.clearHistory();
    refetchHistory();
    setShowSearchHistory(false);
  }, [refetchHistory]);

  const handleDeleteSearchHistoryItem = useCallback(
    async (id: string) => {
      await searchApi.deleteHistory(id);
      refetchHistory();
    },
    [refetchHistory]
  );

  const fileSearch = useFileSearch({ folderId });
  const {
    searchInput,
    setSearchInput,
    searchQuery,
    setSearchQuery,
    tagSearchQuery,
    setTagSearchQuery,
    showAdvancedSearch,
    setShowAdvancedSearch,
    advancedConditions,
    setAdvancedConditions,
    advancedLogic,
    setAdvancedLogic,
    searchSuggestions,
    showSuggestions,
    setShowSuggestions,
    searchResults,
    tagSearchResults,
    advancedSearchResults,
    handleSearchInput,
    handleTagClick,
    clearTagSearch,
    semanticSearch,
    setSemanticSearch,
    ftsSearch,
    setFtsSearch,
    aiConfigured,
  } = fileSearch;

  const { data: breadcrumbs = [] } = useQuery<BreadcrumbItem[]>({
    queryKey: ['breadcrumbs', folderId],
    enabled: !!folderId,
    staleTime: 30000,
    queryFn: async () => {
      const crumbs: BreadcrumbItem[] = [];
      let currentId: string | null = folderId!;
      while (currentId) {
        let folder: FileItem | undefined = queryClient.getQueryData<FileItem>(['folder-info', currentId]);
        if (!folder) {
          const res = await filesApi.get(currentId);
          folder = res.data.data;
          if (folder) {
            queryClient.setQueryData(['folder-info', folder.id], folder);
          }
        }
        if (!folder) break;
        crumbs.unshift({ id: folder.id, name: folder.name });
        currentId = (folder as any).parentId ?? null;
      }
      return crumbs;
    },
  });

  const { data: allBuckets = [] } = useQuery<StorageBucket[]>({
    queryKey: ['buckets'],
    queryFn: () => bucketsApi.list().then((r) => r.data.data ?? []),
    staleTime: 30000,
  });

  const { data: currentFolderInfo } = useQuery({
    queryKey: ['folder-info', folderId],
    enabled: !!folderId,
    queryFn: () => filesApi.get(folderId!).then((r) => r.data.data),
    staleTime: 30000,
  });

  const {
    data: filesData,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery<{
    items: FileItem[];
    total: number;
    page: number;
    limit: number;
  }>({
    queryKey: ['files', folderId, currentPage, pageSize, sortBy, sortOrder],
    queryFn: async () => {
      const res = await filesApi.list({
        parentId: folderId || null,
        page: currentPage,
        limit: pageSize,
        sortBy,
        sortOrder,
      });
      const data = res.data.data;
      const pagination = (res as any).data?.pagination;
      if (Array.isArray(data)) {
        return {
          items: data,
          total: pagination?.total ?? data.length,
          page: pagination?.page ?? currentPage,
          limit: pagination?.limit ?? pageSize,
        };
      }
      return data ?? { items: [], total: 0, page: 1, limit: pageSize };
    },
  });

  const files = filesData?.items ?? [];
  const totalFiles = filesData?.total ?? 0;
  // 使用后端实际生效的 pageSize 推算总页数，避免本地状态与后端分页不一致
  const effectivePageSize = (filesData?.limit ?? pageSize) as 20 | 50 | 100;
  const totalPages = Math.ceil(totalFiles / effectivePageSize);
  // 搜索结果由搜索接口返回，不分页；此时隐藏文件分页器
  const isSearchActive =
    Boolean(searchQuery) || Boolean(tagSearchQuery) || (showAdvancedSearch && advancedConditions.length > 0);

  // ── 分页：切换文件夹/搜索/排序时重置到第1页（C-24）─────────────
  useEffect(() => {
    setCurrentPage(1);
  }, [folderId, searchQuery, tagSearchQuery]);

  // 选择只对「当前视图」有效：目录、页码、页大小或搜索条件变化后，
  // 之前选中的项目已不在视图内，必须清空，避免批量操作作用到不可见文件。
  const advancedSearchKey = JSON.stringify(advancedConditions);
  useEffect(() => {
    clearSelection();
  }, [
    folderId,
    currentPage,
    pageSize,
    searchQuery,
    tagSearchQuery,
    showAdvancedSearch,
    advancedSearchKey,
    clearSelection,
  ]);

  const handlePageSizeChange = (size: number) => {
    setPageSize(size);
    setCurrentPage(1);
  };

  const fileIds = files.map((f) => f.id);
  const { data: fileTagsMap = {} } = useQuery<Record<string, any[]>>({
    queryKey: ['file-tags-batch', [...fileIds].sort().join(',')],
    queryFn: async () => {
      if (fileIds.length === 0) return {};
      const res = await permissionsApi.getBatchFileTags(fileIds);
      return res.data.data ?? {};
    },
    enabled: fileIds.length > 0,
    staleTime: 30000,
  });

  // 列表项依赖 displayFiles 的引用稳定性：不缓存会让每次父级 state 变化都重渲染整张表
  const displayFiles = useMemo(() => {
    if (tagSearchQuery) return tagSearchResults ?? [];
    if (showAdvancedSearch && advancedConditions.length > 0) return advancedSearchResults ?? [];
    if (searchQuery && searchResults) return searchResults ?? [];
    return files.filter((f) => !searchQuery || f.name.toLowerCase().includes(searchQuery.toLowerCase()));
  }, [
    tagSearchQuery,
    tagSearchResults,
    showAdvancedSearch,
    advancedConditions,
    advancedSearchResults,
    searchQuery,
    searchResults,
    files,
  ]);

  const imageFiles = useMemo(() => displayFiles.filter((f) => f.mimeType?.startsWith('image/')), [displayFiles]);
  const hasImages = imageFiles.length > 0;

  // ── AI Chat deep-link: ?preview=<fileId> opens preview directly ──────────
  useEffect(() => {
    const previewId = searchParams.get('preview') || searchParams.get('highlight');
    if (!previewId) return;

    // Try current directory listing first (instant)
    const local = files.find((f) => f.id === previewId);
    if (local) {
      setPreviewFile(local);
      const next = new URLSearchParams(searchParams);
      next.delete('preview');
      next.delete('highlight');
      setSearchParams(next, { replace: true });
      return;
    }

    // File not in current listing — fetch it directly
    filesApi
      .get(previewId)
      .then((res) => {
        const file = res.data.data;
        if (!file) return;
        if (file.isFolder) {
          navigate(`/files/${file.id}`, { replace: true });
        } else {
          setPreviewFile(file);
          const next = new URLSearchParams(searchParams);
          next.delete('preview');
          next.delete('highlight');
          setSearchParams(next, { replace: true });
        }
      })
      .catch(() => {
        // File not found or no permission — silently ignore
        const next = new URLSearchParams(searchParams);
        next.delete('preview');
        next.delete('highlight');
        setSearchParams(next, { replace: true });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const fileMutations = useFileMutations();
  const {
    createFolderMutation,
    createFileMutation,
    deleteMutation,
    renameMutation,
    moveMutation,
    shareMutation,
    batchDeleteMutation,
    batchZipMutation,
    checkTelegramLimit,
  } = fileMutations;

  // Upload link creation
  const createUploadLinkMutation = useMutation({
    mutationFn: (params: Parameters<typeof shareApi.createUploadLink>[0]) => shareApi.createUploadLink(params),
    onSuccess: async (res) => {
      const d = res.data.data;
      if (d?.uploadToken) {
        const url = `${window.location.origin}/upload/${d.uploadToken}`;
        const copied = await copyToClipboard(url);
        toast({
          title: copied ? '上传链接已复制' : '上传链接已创建',
          description: copied ? url : `复制失败，请手动复制：${url}`,
          variant: copied ? undefined : 'destructive',
        });
      } else {
        toast({ title: '上传链接已创建', description: '未能获取链接，请在分享列表中查看' });
      }
      setUploadLinkFolder(null);
    },
    onError: (e) => toast({ title: '创建上传链接失败', description: getErrorMessage(e), variant: 'destructive' }),
  });

  const getEffectiveBucket = useCallback((): StorageBucket | null => {
    const folderBucketId = currentFolderInfo?.bucketId ?? null;
    if (folderBucketId) {
      return allBuckets.find((b) => b.id === folderBucketId) ?? null;
    }
    return allBuckets.find((b) => b.isDefault) ?? null;
  }, [currentFolderInfo, allBuckets]);

  const handleUpload = useCallback(
    // refresh=false 用于批量上传：由调用方在整批结束后统一失效一次，避免 N 个文件触发 N 次列表请求
    async (file: File, key: string, refresh = true): Promise<boolean> => {
      const bucket = getEffectiveBucket();
      const limitErr = checkTelegramLimit(file, bucket);
      if (limitErr) {
        toast({ title: '上传失败', description: limitErr, variant: 'destructive' });
        return false;
      }
      setUploadProgresses((p) => ({ ...p, [key]: 0 }));
      try {
        const result = await presignUpload({
          file,
          parentId: folderId || null,
          bucketId: bucket?.id ?? null,
          onProgress: (progress) => setUploadProgresses((prev) => ({ ...prev, [key]: progress })),
        });
        setUploadProgresses((p) => {
          const n = { ...p };
          delete n[key];
          return n;
        });
        if (refresh) {
          queryClient.invalidateQueries({ queryKey: ['files'] });
          queryClient.invalidateQueries({ queryKey: ['stats'] });
        }
        if (result.deduped) {
          toast({ title: '秒传成功', description: '服务器已有相同文件，未重复占用存储' });
        } else {
          toast({ title: '上传成功' });
        }
        return true;
      } catch (e: any) {
        setUploadProgresses((p) => {
          const n = { ...p };
          delete n[key];
          return n;
        });
        // 断网时把文件留在本地队列，联网后由 main.tsx 的 online 监听自动重放
        if (isNetworkError(e)) {
          try {
            await enqueueOfflineUpload(file, { parentId: folderId || null, bucketId: bucket?.id ?? null });
            toast({
              title: '网络中断，已加入离线队列',
              description: '恢复网络后会自动上传',
            });
            return false;
          } catch {
            // IndexedDB 不可用时退回普通失败提示
          }
        }
        toast({
          title: '上传失败',
          description: getErrorMessage(e, '请检查网络后重试'),
          variant: 'destructive',
        });
        return false;
      }
    },
    [folderId, queryClient, toast, setUploadProgresses, checkTelegramLimit, getEffectiveBucket]
  );

  const { isDragActive, handleDragOver, handleDragLeave, handleDrop } = useFileDragDrop({
    folderId: folderId ?? null,
    bucketId: getEffectiveBucket()?.id ?? null,
    setUploadProgresses,
  });

  // 只读共享目录不允许写入：在拖拽入口直接拦截，避免发出注定 403 的上传请求。
  const handleDropWithPermissionCheck = useCallback(
    (e: React.DragEvent) => {
      if (folderId && currentFolderInfo && !currentFolderInfo.canWrite) {
        toast({ title: '无法上传', description: '当前文件夹没有写入权限', variant: 'destructive' });
        return;
      }
      handleDrop(e);
    },
    [folderId, currentFolderInfo, handleDrop, toast]
  );

  const { uploadFilesWithRelativePath } = useFolderUpload({
    currentFolderId: folderId ?? undefined,
    bucketId: getEffectiveBucket()?.id ?? null,
    onFileStart: (name, key) => setUploadProgresses((p) => ({ ...p, [key]: 0 })),
    onFileProgress: (key, progress) => setUploadProgresses((p) => ({ ...p, [key]: progress })),
    onFileDone: (key) => {
      setUploadProgresses((p) => {
        const n = { ...p };
        delete n[key];
        return n;
      });
    },
    onFileError: (key, error) => {
      setUploadProgresses((p) => {
        const n = { ...p };
        delete n[key];
        return n;
      });
      toast({
        title: '上传失败',
        description: error?.response?.data?.error?.message || error?.message,
        variant: 'destructive',
      });
    },
    onAllDone: (stats) => {
      if (stats) {
        const dedupedText = stats.deduped ? `，其中 ${stats.deduped} 个秒传` : '';
        if (stats.failed === 0) {
          toast({ title: '文件夹上传完成', description: `成功上传 ${stats.uploaded} 个文件${dedupedText}` });
        } else {
          toast({
            title: '文件夹上传完成（部分失败）',
            description: `成功 ${stats.uploaded} 个${dedupedText}，失败 ${stats.failed} 个`,
            variant: 'destructive',
          });
        }
      }
    },
  });

  // 文件选择器统一的批量上传入口：整批结束只失效一次列表，避免 N 个文件触发 N 次请求
  const handleUploadFilesInput = useCallback(
    (files: File[]) => {
      void runWithConcurrency(files, 3, async (file) => {
        const key = `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        await handleUpload(file, key, false);
      }).then(() => {
        queryClient.invalidateQueries({ queryKey: ['files'] });
        queryClient.invalidateQueries({ queryKey: ['stats'] });
      });
    },
    [handleUpload, queryClient]
  );

  const handleFolderInputChange = useCallback(
    (files: FileList) => {
      const rootFolderName = (files[0] as any).webkitRelativePath?.split('/')[0] || '文件夹';
      const folderCount = new Set(
        Array.from(files)
          .map((f) => (f as any).webkitRelativePath?.split('/').slice(0, -1).join('/'))
          .filter(Boolean)
      ).size;
      toast({
        title: `开始上传文件夹 "${rootFolderName}"`,
        description: `${folderCount} 个文件夹，${files.length} 个文件`,
      });
      uploadFilesWithRelativePath(files);
    },
    [toast, uploadFilesWithRelativePath]
  );

  // ── 系统分享（Web Share Target）：SW 暂存文件后重定向到 /files?shareTarget=<token> ──
  const shareTargetToken = searchParams.get('shareTarget');
  const [sharedFiles, setSharedFiles] = useState<SharedFile[]>([]);
  const [showShareTargetDialog, setShowShareTargetDialog] = useState(false);
  const [shareTargetUploading, setShareTargetUploading] = useState(false);

  useEffect(() => {
    if (!shareTargetToken) return;
    let cancelled = false;

    readSharedFiles(shareTargetToken)
      .then((entries) => {
        if (cancelled) return;
        if (entries.length === 0) {
          toast({ title: '未找到分享的文件', description: '请重新从系统分享面板发送', variant: 'destructive' });
          return;
        }
        setSharedFiles(entries);
        setShowShareTargetDialog(true);
      })
      .catch(() => {
        if (!cancelled) toast({ title: '读取分享内容失败', variant: 'destructive' });
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareTargetToken]);

  const closeShareTargetDialog = useCallback(() => {
    setShowShareTargetDialog(false);
    setSharedFiles([]);
    if (shareTargetToken) clearSharedFiles(shareTargetToken);
    const next = new URLSearchParams(searchParams);
    next.delete('shareTarget');
    next.delete('shareTargetEmpty');
    next.delete('shareTargetError');
    setSearchParams(next, { replace: true });
  }, [shareTargetToken, searchParams, setSearchParams]);

  useEffect(() => {
    const isEmpty = searchParams.has('shareTargetEmpty');
    const isError = searchParams.has('shareTargetError');
    if (!isEmpty && !isError) return;

    toast({
      title: isEmpty ? '分享内容为空' : '接收分享失败',
      description: isEmpty ? '请选择文件后再分享' : '请重试或换一种分享方式',
      variant: 'destructive',
    });

    const next = new URLSearchParams(searchParams);
    next.delete('shareTargetEmpty');
    next.delete('shareTargetError');
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const handleShareTargetUpload = useCallback(async () => {
    if (sharedFiles.length === 0) {
      closeShareTargetDialog();
      return;
    }

    setShareTargetUploading(true);
    const failedEntries: SharedFile[] = [];

    await runWithConcurrency(sharedFiles, 3, async (entry) => {
      const key = `${entry.name}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const ok = await handleUpload(entry.file, key, false);
      if (!ok) failedEntries.push(entry);
    });
    queryClient.invalidateQueries({ queryKey: ['files'] });
    queryClient.invalidateQueries({ queryKey: ['stats'] });

    setShareTargetUploading(false);

    // 失败项保留在暂存缓存中，避免文件被清理后永久丢失；成功项不再重传
    if (failedEntries.length > 0) {
      setSharedFiles(failedEntries);
      toast({
        title: '部分分享文件上传失败',
        description: `${failedEntries.length}/${sharedFiles.length} 个文件未上传，可重试上传`,
        variant: 'destructive',
      });
      return;
    }

    closeShareTargetDialog();
  }, [sharedFiles, handleUpload, closeShareTargetDialog, toast, queryClient]);

  // ── file_handlers：系统「用本应用打开」交付的本地文件，直接进入预览 ──────────
  const [launchFiles, setLaunchFiles] = useState<File[]>([]);
  const [launchFileIndex, setLaunchFileIndex] = useState(0);

  const handleLaunchFiles = useCallback((incoming: File[]) => {
    setLaunchFiles(incoming);
    setLaunchFileIndex(0);
  }, []);

  useFileHandlers(handleLaunchFiles);

  // ── manifest 入口参数：?action=upload 触发上传选择器 / ?action=open 清理参数 ──
  useEffect(() => {
    const action = searchParams.get('action');
    if (!action) return;

    const next = new URLSearchParams(searchParams);
    next.delete('action');
    setSearchParams(next, { replace: true });

    if (action === 'upload') {
      // 浏览器要求文件选择器必须由用户激活触发；快捷方式冷启动时无激活，改为提示用户手动点击
      const hasActivation = !('userActivation' in navigator) || navigator.userActivation.isActive;
      if (hasActivation) {
        fileInputRef.current?.click();
      } else {
        toast({
          title: '请点击「上传」按钮选择文件',
          description: '当前浏览器要求由用户操作打开文件选择器',
        });
      }
    }

    if (action === 'new-folder') {
      setShowNewFolderDialog(true);
    }

    if (action === 'open') {
      // file_handlers 入口：支持 launchQueue 的浏览器由 useFileHandlers 交付文件；
      // 不支持的浏览器给出明确提示，避免入口看起来失效。
      if (!('launchQueue' in window)) {
        toast({
          title: '当前浏览器不支持直接打开本地文件',
          description: '请使用「上传」后再从列表中预览',
          variant: 'destructive',
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  // ── protocol_handlers：web+osshelf://<目录路径>，按名称逐级解析后打开 ──────────
  useEffect(() => {
    const rawPath = searchParams.get('path');
    if (rawPath === null) return;

    const segments = parseProtocolPath(rawPath);
    const next = new URLSearchParams(searchParams);
    next.delete('path');
    setSearchParams(next, { replace: true });

    // 空路径或 `/` 回根目录
    if (segments.length === 0) {
      navigate('/files');
      return;
    }

    let cancelled = false;
    resolveProtocolFolder(segments)
      .then((result) => {
        if (cancelled) return;

        if (result.missingAt) {
          toast({
            title: '未找到目录',
            description: `路径中的「${result.missingAt}」不存在，已返回根目录`,
            variant: 'destructive',
          });
          navigate('/files');
          return;
        }

        if (result.duplicateAt) {
          toast({
            title: '存在同名目录',
            description: `已打开同级第一个「${result.duplicateAt}」`,
          });
        }

        navigate(result.folderId ? `/files/${result.folderId}` : '/files');
      })
      .catch(() => {
        if (!cancelled) {
          toast({ title: '打开目录失败', description: '请稍后重试', variant: 'destructive' });
        }
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const handleDownload = useCallback(
    async (file: FileItem) => {
      try {
        await downloadFile({ id: file.id, name: file.name, size: file.size });
      } catch (e) {
        toast({
          title: '下载失败',
          description: e instanceof DownloadTooLargeError ? e.message : undefined,
          variant: 'destructive',
        });
      }
    },
    [toast]
  );

  const handleFileClick = useCallback(
    (file: FileItem) => {
      if (file.isFolder) {
        clearSelection();
        navigate(`/files/${file.id}`);
      } else setPreviewFile(file);
    },
    [clearSelection, navigate, setPreviewFile]
  );

  // ── 跨桶移动确认状态 ──────────────────────────────────────────────
  const [crossBucketMove, setCrossBucketMove] = useState<{
    fileIds: string[];
    targetBucketId: string;
    targetFolderId?: string;
    sourceBucketId: string;
  } | null>(null);

  // ── 文件详情面板状态（功能4）──────────────────────────────────────
  const [detailFile, setDetailFile] = useState<FileItem | null>(null);
  const [batchTagOpen, setBatchTagOpen] = useState(false);
  const [batchPermissionOpen, setBatchPermissionOpen] = useState(false);
  const [batchRenameOpen, setBatchRenameOpen] = useState(false);
  const [batchMoveOpen, setBatchMoveOpen] = useState(false);
  const lastSelectedIdRef = useRef<string | null>(null);
  const shiftPressedRef = useRef(false);

  useEffect(() => {
    const onKeyChange = (e: KeyboardEvent) => {
      shiftPressedRef.current = e.shiftKey;
    };
    const onBlur = () => {
      shiftPressedRef.current = false;
    };
    window.addEventListener('keydown', onKeyChange);
    window.addEventListener('keyup', onKeyChange);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyChange);
      window.removeEventListener('keyup', onKeyChange);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const batchMoveMutation = useMutation({
    mutationFn: ({ fileIds, targetParentId }: { fileIds: string[]; targetParentId: string | null }) =>
      batchApi.move(fileIds, targetParentId),
    onSuccess: (res) => {
      const data = res.data?.data;
      queryClient.invalidateQueries({ queryKey: ['files'] });
      queryClient.invalidateQueries({ queryKey: ['breadcrumbs'] });
      queryClient.invalidateQueries({ queryKey: ['folder-info'] });
      setBatchMoveOpen(false);
      clearSelection();
      toast({
        title: `已移动 ${data?.success ?? 0} 个项目`,
        description: data?.failed ? `${data.failed} 个项目移动失败` : undefined,
      });
    },
    onError: (err: unknown) => {
      toast({
        title: '批量移动失败',
        description: err instanceof Error ? err.message : '请稍后重试',
        variant: 'destructive',
      });
    },
  });

  // ── 换桶对话框状态（功能5）────────────────────────────────────────
  const [migrateBucketFile, setMigrateBucketFile] = useState<FileItem | null>(null);
  // ── 改默认桶对话框状态────────────────────────────────────────────
  const [changeFolderBucketFile, setChangeFolderBucketFile] = useState<FileItem | null>(null);
  const [changeFolderBucketTargetId, setChangeFolderBucketTargetId] = useState('');
  const [changingFolderBucket, setChangingFolderBucket] = useState(false);

  const handleBatchDelete = useCallback(async () => {
    if (!selectedFiles.length) return;
    const ok = await confirmAction({
      title: '批量移入回收站',
      description: `确定将选中的 ${selectedFiles.length} 个项目移入回收站？`,
      level: 'warn',
      confirmText: '移入回收站',
    });
    if (ok) batchDeleteMutation.mutate(selectedFiles);
  }, [selectedFiles, batchDeleteMutation]);

  // 批量删除与单条删除同一口径：共享文件需要 admin 权限。
  // 选择阶段就给出原因，避免用户点下去才收到逐项失败。
  // 搜索接口不返回 isOwner/accessPermission，缺省时按「未知」处理，不误判为有权限。
  const undeletableSelectedCount = selectedFileItems.filter(
    (f) => f.isOwner === false && f.accessPermission !== 'admin'
  ).length;

  const handleSort = useCallback(
    (field: typeof sortBy) => {
      setSort(field, sortBy === field ? (sortOrder === 'asc' ? 'desc' : 'asc') : 'desc');
      setCurrentPage(1); // C-24：切换排序后重置页码，避免停留在空页
    },
    [sortBy, sortOrder, setSort]
  );

  const { ContextMenuComponent, handleContextMenu } = useFileContextMenu();

  const fileContextMenuCallbacks = {
    onOpen: handleFileClick,
    onDownload: handleDownload,
    onShare: (file: FileItem) => {
      setShareFileItem({ id: file.id, isFolder: file.isFolder });
      setShareFileId(file.id);
    },
    onUploadLink: (file: FileItem) => {
      if (file.isFolder) {
        setUploadLinkFolder({ id: file.id, name: file.name });
      }
    },
    onDirectLink: (file: FileItem) => {
      if (!file.isFolder) {
        setDirectLinkFile({ id: file.id, name: file.name });
      }
    },
    onVersionHistory: (file: FileItem) => {
      if (!file.isFolder) {
        setVersionHistoryFile(file);
      }
    },
    onTags: (file: FileItem) => setTagsFile(file),
    onPermissions: (file: FileItem) => setPermissionFile(file),
    onFolderSettings: (file: FileItem) => setFolderSettingsFile(file),
    onRename: (file: FileItem) => setRenameFile(file),
    onMove: (file: FileItem) => setMoveFile(file),
    onDetail: (file: FileItem) => setDetailFile(file),
    onMigrateBucket: (file: FileItem) => setMigrateBucketFile(file),
    onChangeFolderBucket: (file: FileItem) => {
      setChangeFolderBucketTargetId('');
      setChangeFolderBucketFile(file);
    },
    onDelete: async (file: FileItem) => {
      const ok = await confirmAction({
        title: '移入回收站',
        description: `将「${decodeFileName(file.name)}」移入回收站？`,
        level: 'warn',
        confirmText: '移入回收站',
      });
      if (ok) deleteMutation.mutate(file.id);
    },
    onStar: async (file: FileItem) => {
      try {
        if ((file as any).isStarred) {
          await filesApi.unstar(file.id);
          toast({ title: '已取消收藏' });
        } else {
          await filesApi.star(file.id);
          toast({ title: '已收藏' });
        }
        refetch();
      } catch {
        toast({ title: '操作失败', variant: 'destructive' });
      }
    },
    bucketsCount: allBuckets.length,
  };

  const backgroundContextMenuCallbacks = {
    onRefresh: () => refetch(),
    onSelectAll: () => selectAll(displayFiles),
    onUpload: () => fileInputRef.current?.click(),
    onNewFolder: () => setShowNewFolderDialog(true),
    onNewFile: () => setShowNewFileDialog(true),
  };

  const onContextMenu = useCallback(
    (e: React.MouseEvent, file?: FileItem) => {
      handleContextMenu(e, file, fileContextMenuCallbacks, backgroundContextMenuCallbacks);
    },
    [handleContextMenu, fileContextMenuCallbacks, backgroundContextMenuCallbacks]
  );

  useFileKeyboardShortcuts({
    onSelectAll: () => selectAll(displayFiles),
    onClearSelection: clearSelection,
    onDelete: handleBatchDelete,
    onRename: () => {
      const file = selectedFileItems[0];
      if (selectedFileItems.length === 1 && file) {
        setRenameFile(file);
      }
    },
    onOpen: () => {
      const file = selectedFileItems[0];
      if (selectedFileItems.length === 1 && file) {
        handleFileClick(file);
      }
    },
    onNavigateUp: () => {
      const nextId = getNextFileId(displayFiles, 'up');
      if (!nextId) return;
      setFocusedFile(nextId);
      const nextFile = displayFiles.find((f) => f.id === nextId);
      // 导航是「移动选中」，不是累加选择：同时替换 id 与 item，
      // 否则后续 F2/Enter 会作用到 selectedFileItems 里的旧文件。
      if (nextFile) setSelectedFiles([nextId], [nextFile]);
    },
    onNavigateDown: () => {
      const nextId = getNextFileId(displayFiles, 'down');
      if (!nextId) return;
      setFocusedFile(nextId);
      const nextFile = displayFiles.find((f) => f.id === nextId);
      if (nextFile) setSelectedFiles([nextId], [nextFile]);
    },
    onNavigateLeft: () => {
      const nextId = getNextFileId(displayFiles, 'up');
      if (!nextId) return;
      setFocusedFile(nextId);
      const nextFile = displayFiles.find((f) => f.id === nextId);
      if (nextFile) setSelectedFiles([nextId], [nextFile]);
    },
    onNavigateRight: () => {
      const nextId = getNextFileId(displayFiles, 'down');
      if (!nextId) return;
      setFocusedFile(nextId);
      const nextFile = displayFiles.find((f) => f.id === nextId);
      if (nextFile) setSelectedFiles([nextId], [nextFile]);
    },
    onNewFolder: () => setShowNewFolderDialog(true),
    onUpload: () => fileInputRef.current?.click(),
    onToggleGridView: () => {
      setViewMode('grid');
    },
    onToggleListView: () => {
      setViewMode('list');
    },
    onFocusSearch: () => searchInputRef.current?.focus(),
    selectedCount: selectedFiles.length,
    hasFiles: displayFiles.length > 0,
  });

  const activeUploads = Object.entries(uploadProgresses);

  const handleShareConfirm = useCallback(
    (params: { password?: string; expiresAt?: string; downloadLimit?: number }) => {
      if (!shareFileId) return;
      shareMutation.mutate({ fileId: shareFileId, ...params }, { onSuccess: () => setShareFileId(null) });
    },
    [shareFileId, shareMutation, setShareFileId]
  );

  return (
    <div
      // 移动端底部有一条固定的文件操作栏（约 3.5rem，见 .mobile-action-bar），
      // 它悬浮在底部导航之上；这里补足滚动余量，避免最后一行文件/分页被操作栏压住。
      className="space-y-6 pb-[calc(3.5rem+1rem)] lg:pb-0"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDropWithPermissionCheck}
    >
      <ContextMenuComponent />

      {isDragActive && (
        <div className="fixed inset-0 z-overlay bg-primary/10 flex items-center justify-center pointer-events-none">
          <div className="bg-card border-2 border-dashed border-primary rounded-xl p-12 text-center shadow-2xl">
            <Upload className="h-14 w-14 mx-auto mb-4 text-primary" />
            <p className="text-lg font-semibold">松开上传（支持整个文件夹）</p>
          </div>
        </div>
      )}

      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-xl lg:text-2xl font-bold">文件管理</h1>
            <p className="text-muted-foreground text-sm mt-0.5">管理您的文件与文件夹</p>
          </div>
          <OfflineQueueButton />
        </div>
        <div className="text-muted-foreground text-sm">
          <BreadcrumbNav items={breadcrumbs} />
        </div>

        <MobileSearchPanel
          searchInput={searchInput}
          tagSearchQuery={tagSearchQuery}
          showAdvancedSearch={showAdvancedSearch}
          advancedLogic={advancedLogic}
          advancedConditions={advancedConditions}
          searchSuggestions={searchSuggestions}
          showSuggestions={showSuggestions}
          showSearchHistory={showSearchHistory}
          searchHistoryData={searchHistoryData ?? []}
          aiConfigured={aiConfigured}
          semanticSearch={semanticSearch}
          onSearchInputChange={handleSearchInput}
          onClearSearch={() => {
            setSearchInput('');
            setSearchQuery('');
            setTagSearchQuery(null);
            setShowSuggestions(false);
            setShowSearchHistory(false);
          }}
          onToggleAdvancedSearch={() => setShowAdvancedSearch(!showAdvancedSearch)}
          onSuggestionClick={(suggestion) => {
            setSearchInput(suggestion);
            setSearchQuery(suggestion);
            setShowSuggestions(false);
            setShowSearchHistory(false);
          }}
          onAdvancedLogicChange={(logic) => setAdvancedLogic(logic)}
          onAddCondition={() => {
            setAdvancedConditions([...advancedConditions, { field: 'name', operator: 'contains', value: '' }]);
          }}
          onRemoveCondition={(idx) => {
            setAdvancedConditions(advancedConditions.filter((_, i) => i !== idx));
          }}
          onUpdateCondition={(idx, key, value) => {
            const newConditions = [...advancedConditions];
            const current = newConditions[idx];
            if (!current) return;
            if (key === 'field') {
              newConditions[idx] = {
                field: value as AdvancedSearchCondition['field'],
                operator: current.operator,
                value: current.value,
              };
            } else if (key === 'operator') {
              newConditions[idx] = {
                field: current.field,
                operator: value as AdvancedSearchCondition['operator'],
                value: current.value,
              };
            } else {
              newConditions[idx] = {
                field: current.field,
                operator: current.operator,
                value,
              };
            }
            setAdvancedConditions(newConditions);
          }}
          onClearConditions={() => setAdvancedConditions([])}
          onToggleSemanticSearch={() => setSemanticSearch(!semanticSearch)}
          ftsSearch={ftsSearch}
          onToggleFtsSearch={() => setFtsSearch(!ftsSearch)}
          onClearTagSearch={clearTagSearch}
          onClearHistory={handleClearSearchHistory}
          onDeleteHistoryItem={handleDeleteSearchHistoryItem}
          onFocus={() => {
            if (searchInput.length >= 2 && searchSuggestions.length > 0) {
              setShowSuggestions(true);
            } else if (searchInput.length === 0) {
              refetchHistory();
              setShowSearchHistory(true);
            }
          }}
          onBlur={() => {
            setTimeout(() => {
              setShowSuggestions(false);
              setShowSearchHistory(false);
            }, 200);
          }}
        />

        <MobileFilesToolbar
          viewMode={viewMode}
          hasImages={hasImages}
          sortBy={sortBy}
          sortOrder={sortOrder}
          onViewModeChange={(mode) => {
            setViewMode(mode);
          }}
          onSort={handleSort}
          onNewFile={() => setShowNewFileDialog(true)}
          onNewFolder={() => setShowNewFolderDialog(true)}
          onUpload={() => fileInputRef.current?.click()}
          onUploadFolder={() => folderInputRef.current?.click()}
          onAiOrganize={() => setShowAiOrganize(true)}
        />

        <FilesDesktopToolbar
          search={fileSearch}
          pageState={pageState}
          showSearchHistory={showSearchHistory}
          setShowSearchHistory={setShowSearchHistory}
          searchHistoryData={searchHistoryData ?? []}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          sortBy={sortBy}
          sortOrder={sortOrder}
          onSort={handleSort}
          folderId={folderId}
          canWrite={currentFolderInfo?.canWrite ?? false}
          onRefetch={() => refetch()}
          onUploadFiles={handleUploadFilesInput}
          onUploadFolder={handleFolderInputChange}
          onNavigateAiChat={() => navigate("/ai-chat?folderId=" + folderId)}
          onAiOrganize={() => setShowAiOrganize(true)}
          onClearHistory={handleClearSearchHistory}
          onDeleteHistoryItem={handleDeleteSearchHistoryItem}
        />

        <AiOrganizeDialog
          open={showAiOrganize}
          onClose={() => setShowAiOrganize(false)}
          folderId={folderId ?? null}
          folderName={currentFolderInfo?.name}
          onApplied={() => refetch()}
        />
      </div>

      {selectedFiles.length > 0 && (
        <FilesSelectionBar
          selectedIds={selectedFiles}
          allSelected={displayFiles.length > 0 && displayFiles.every((f) => selectedFiles.includes(f.id))}
          undeletableCount={undeletableSelectedCount}
          isZipPending={batchZipMutation.isPending}
          isDeletePending={batchDeleteMutation.isPending}
          isMovePending={batchMoveMutation.isPending}
          onClear={clearSelection}
          onSelectAll={() => {
            if (displayFiles.length > 0 && displayFiles.every((f) => selectedFiles.includes(f.id))) {
              clearSelection();
            } else {
              selectAll(displayFiles);
            }
          }}
          onBatchDelete={handleBatchDelete}
          onBatchMove={() => setBatchMoveOpen(true)}
          onBatchZip={() => batchZipMutation.mutate({ fileIds: selectedFiles })}
          onBatchTag={() => setBatchTagOpen(true)}
          onBatchPermission={() => setBatchPermissionOpen(true)}
          onBatchRename={() => setBatchRenameOpen(true)}
          onAiProcessed={clearSelection}
        />
      )}

      {batchTagOpen && (
        <BatchTagDialog
          fileIds={selectedFiles}
          onClose={() => setBatchTagOpen(false)}
          onDone={clearSelection}
        />
      )}

      {batchPermissionOpen && selectedFiles.length > 0 && (
        <FilePermissionsDialog
          fileId={selectedFiles[0] ?? ''}
          fileName={selectedFileItems[0]?.name ?? ''}
          isFolder={false}
          fileIds={selectedFiles}
          onClose={() => setBatchPermissionOpen(false)}
        />
      )}

      {batchRenameOpen && (
        <BatchRenameRulesDialog
          items={selectedFileItems}
          onClose={() => setBatchRenameOpen(false)}
          onDone={clearSelection}
        />
      )}

      {batchMoveOpen && selectedFiles.length > 0 && (
        <FolderPickerDialog
          title={`移动选中的 ${selectedFiles.length} 个项目`}
          excludeIds={selectedFileItems.filter((f) => f.isFolder).map((f) => f.id)}
          isPending={batchMoveMutation.isPending}
          onConfirm={(selection) =>
            batchMoveMutation.mutate({
              fileIds: selectedFiles,
              targetParentId: selection.id ?? null,
            })
          }
          onCancel={() => setBatchMoveOpen(false)}
        />
      )}

      {activeUploads.length > 0 && <FilesUploadProgress uploads={activeUploads} />}

      <ShareTargetInbox
        open={showShareTargetDialog}
        files={sharedFiles}
        uploading={shareTargetUploading}
        onConfirm={handleShareTargetUpload}
        onCancel={closeShareTargetDialog}
      />

      {launchFiles.length > 0 && (
        <LocalFilePreviewDialog
          files={launchFiles}
          index={launchFileIndex}
          onIndexChange={setLaunchFileIndex}
          onClose={() => setLaunchFiles([])}
        />
      )}

      <NewFolderDialog
        open={showNewFolderDialog}
        isRoot={!folderId}
        name={newFolderName}
        bucketId={newFolderBucketId}
        onNameChange={setNewFolderName}
        onBucketChange={setNewFolderBucketId}
        onConfirm={() => {
          if (!newFolderName.trim()) return;
          createFolderMutation.mutate(
            {
              name: newFolderName.trim(),
              parentId: folderId || null,
              bucketId: newFolderBucketId,
            },
            {
              onSuccess: () => resetNewFolderDialog(),
            }
          );
        }}
        onCancel={resetNewFolderDialog}
        loading={createFolderMutation.isPending}
      />

      {showNewFileDialog && (
        <NewFileDialog
          isRoot={!folderId}
          name={newFileName}
          content={newFileContent}
          selectedExtension={newFileExtension}
          parentId={newFileParentId}
          onNameChange={setNewFileName}
          onContentChange={setNewFileContent}
          onExtensionChange={setNewFileExtension}
          onParentIdChange={setNewFileParentId}
          onConfirm={() => {
            if (!newFileName.trim()) return;
            const trimmedName = newFileName.trim();
            const finalName = trimmedName.includes('.') ? trimmedName : `${trimmedName}${newFileExtension}`;
            const selectedTemplate = FILE_TEMPLATES.find((t) => t.extension === newFileExtension);
            createFileMutation.mutate(
              {
                name: finalName,
                content: newFileContent,
                parentId: folderId || null,
                mimeType: selectedTemplate?.mimeType,
              },
              {
                onSuccess: () => resetNewFileDialog(),
              }
            );
          }}
          onCancel={resetNewFileDialog}
          loading={createFileMutation.isPending}
        />
      )}

      {shareFileId && (
        <ShareDialog
          fileId={shareFileId}
          isFolder={shareFileItem?.isFolder ?? false}
          isPending={shareMutation.isPending}
          onConfirm={handleShareConfirm}
          onCancel={() => {
            setShareFileId(null);
            setShareFileItem(null);
          }}
        />
      )}

      {/* Upload link folder picker */}
      {showFolderPicker && (
        <FolderPickerDialog
          mode="upload"
          onConfirm={(selection) => {
            if (!selection.id) return;
            setUploadLinkFolder({ id: selection.id, name: selection.name });
            setShowFolderPicker(false);
          }}
          onCancel={() => setShowFolderPicker(false)}
        />
      )}

      {/* Upload link config dialog */}
      {uploadLinkFolder && (
        <UploadLinkDialog
          folderId={uploadLinkFolder.id}
          folderName={uploadLinkFolder.name}
          isPending={createUploadLinkMutation.isPending}
          onConfirm={(params) => createUploadLinkMutation.mutate({ folderId: uploadLinkFolder.id, ...params })}
          onCancel={() => setUploadLinkFolder(null)}
        />
      )}

      {/* Migrate bucket dialog */}
      {showMigrateDialog && <MigrateBucketDialog onClose={() => setShowMigrateDialog(false)} />}

      {/* 文件详情面板（功能4）- Phase 4 实现 */}
      {detailFile && <FileDetailPanel file={detailFile} onClose={() => setDetailFile(null)} />}

      {/* 换桶对话框（功能5）- Phase 5 实现 */}
      {migrateBucketFile && <MigrateBucketDialog file={migrateBucketFile} onClose={() => setMigrateBucketFile(null)} />}

      {/* 改默认桶对话框 — 仅修改文件夹的 bucketId，不迁移实体文件 */}
      {changeFolderBucketFile && (
        <MobileDialog
          open={!!changeFolderBucketFile}
          onClose={() => setChangeFolderBucketFile(null)}
          title="改默认桶"
          mode="sheet"
          className="sm:max-w-sm"
        >
          <div className="space-y-4 mt-2">
            <p className="text-sm text-muted-foreground">
              修改文件夹{' '}
              <span className="font-medium text-foreground">「{decodeFileName(changeFolderBucketFile.name)}」</span>{' '}
              的默认存储桶。 新上传到此文件夹的文件将使用新桶，<span className="font-medium">已有文件不会移动</span>。
            </p>
            <select
              className="w-full h-9 px-3 text-sm border rounded-lg bg-background"
              value={changeFolderBucketTargetId}
              onChange={(e) => setChangeFolderBucketTargetId(e.target.value)}
            >
              <option value="">请选择目标存储桶...</option>
              {allBuckets
                .filter((b) => b.id !== (changeFolderBucketFile as any).bucketId)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
            </select>
          </div>
          <MobileDialogFooter>
            <MobileDialogAction variant="default" onClick={() => setChangeFolderBucketFile(null)}>
              取消
            </MobileDialogAction>
            <MobileDialogAction
              variant="primary"
              disabled={!changeFolderBucketTargetId || changingFolderBucket}
              onClick={async () => {
                if (!changeFolderBucketTargetId) return;
                setChangingFolderBucket(true);
                try {
                  const res = await filesApi.changeFolderBucket(changeFolderBucketFile.id, changeFolderBucketTargetId);
                  if (res.data.success) {
                    toast({ title: '默认桶已更新', description: res.data.data?.message });
                    queryClient.invalidateQueries({ queryKey: ['files'] });
                    setChangeFolderBucketFile(null);
                  }
                } catch (e) {
                  toast({
                    title: '更新失败',
                    description: getErrorMessage(e, '请稍后重试'),
                    variant: 'destructive',
                  });
                } finally {
                  setChangingFolderBucket(false);
                }
              }}
            >
              {changingFolderBucket ? '更新中...' : '确认'}
            </MobileDialogAction>
          </MobileDialogFooter>
        </MobileDialog>
      )}

      {/* 跨桶移动确认对话框（功能1）*/}
      {crossBucketMove && (
        <MobileDialog open={!!crossBucketMove} onClose={() => setCrossBucketMove(null)} title="跨桶移动确认">
          <p className="text-sm text-muted-foreground pb-2">目标文件夹位于不同存储桶，需要迁移文件内容。是否继续？</p>
          <MobileDialogFooter>
            <MobileDialogAction variant="default" onClick={() => setCrossBucketMove(null)}>
              取消
            </MobileDialogAction>
            <MobileDialogAction
              variant="primary"
              onClick={() => {
                migrateApi
                  .start({
                    sourceBucketId: crossBucketMove.sourceBucketId,
                    targetBucketId: crossBucketMove.targetBucketId,
                    fileIds: crossBucketMove.fileIds,
                    targetFolderId: crossBucketMove.targetFolderId,
                    deleteSource: true,
                  })
                  .then((res) => {
                    const id = res.data.data?.migrationId;
                    toast({ title: '迁移任务已启动' });
                    setCrossBucketMove(null);
                    if (!id) return;
                    migrateApi
                      .runToCompletion(id)
                      .then((status) => {
                        toast({
                          title: status.status === 'completed' ? '迁移完成' : '迁移失败',
                          description:
                            status.status === 'completed'
                              ? `${status.done} 个文件已迁移${status.failed ? `，${status.failed} 个失败` : ''}`
                              : undefined,
                          variant: status.status === 'completed' ? 'default' : 'destructive',
                        });
                        queryClient.invalidateQueries({ queryKey: ['files'] });
                        queryClient.invalidateQueries({ queryKey: ['buckets'] });
                        refetch();
                      })
                      .catch(() => {
                        toast({ title: '迁移执行失败', variant: 'destructive' });
                      });
                  })
                  .catch(() => {
                    toast({ title: '迁移启动失败', variant: 'destructive' });
                  });
              }}
            >
              确认迁移
            </MobileDialogAction>
          </MobileDialogFooter>
        </MobileDialog>
      )}

      {/* Direct link dialog */}
      {directLinkFile && (
        <DirectLinkDialog
          fileId={directLinkFile.id}
          fileName={directLinkFile.name}
          onClose={() => setDirectLinkFile(null)}
        />
      )}

      {/* Version history dialog */}
      {versionHistoryFile && (
        <VersionHistory
          fileId={versionHistoryFile.id}
          fileName={versionHistoryFile.name}
          mimeType={versionHistoryFile.mimeType}
          onClose={() => setVersionHistoryFile(null)}
          onVersionRestored={() => {
            refetch();
            toast({ title: '版本已恢复' });
          }}
        />
      )}

      <RenameDialog
        open={!!renameFile}
        currentName={renameFile?.name || ''}
        isPending={renameMutation.isPending}
        onConfirm={(name) =>
          renameMutation.mutate({ id: renameFile!.id, name }, { onSuccess: () => setRenameFile(null) })
        }
        onCancel={() => setRenameFile(null)}
      />

      {moveFile && (
        <FolderPickerDialog
          mode="move"
          excludeIds={[moveFile.id]}
          isPending={moveMutation.isPending}
          sourceBucketId={(moveFile as any).bucketId}
          onConfirm={(selection) =>
            moveMutation.mutate(
              { id: moveFile.id, targetParentId: selection.id },
              {
                onSuccess: () => setMoveFile(null),
                onError: (error: any) => {
                  // 检查是否为跨桶移动错误；补充字段统一放在 error.details 里
                  if (error?.response?.data?.error?.code === ERROR_CODES.CROSS_BUCKET.code) {
                    setCrossBucketMove({
                      fileIds: [moveFile.id],
                      targetBucketId: error.response.data.error.details?.targetBucketId,
                      targetFolderId: selection.id ?? undefined,
                      sourceBucketId: error.response.data.error.details?.sourceBucketId,
                    });
                    setMoveFile(null);
                  }
                },
              }
            )
          }
          onCancel={() => setMoveFile(null)}
        />
      )}

      {previewFile && (
        <FilePreview
          file={previewFile}
          files={displayFiles}
          token={token || ''}
          onClose={() => setPreviewFile(null)}
          onSelectFile={setPreviewFile}
          onDownload={handleDownload}
          onShare={(id) => {
            setPreviewFile(null);
            setShareFileItem({ id, isFolder: false });
            setShareFileId(id);
          }}
          onEdit={() => {
            // 编辑功能已集成在 FilePreview 内部
          }}
          onVersionHistory={(file) => {
            if (!file.isFolder) {
              setVersionHistoryFile(file);
            }
          }}
        />
      )}

      {tagsFile && (
        <AppDialog
          open
          onClose={() => setTagsFile(null)}
          stackId="files-tags-dialog"
          title="标签管理"
          widthClass="max-w-md"
          footer={
            <Button variant="outline" onClick={() => setTagsFile(null)}>
              关闭
            </Button>
          }
        >
          <p className="text-sm text-muted-foreground mb-4 truncate">文件: {decodeFileName(tagsFile.name)}</p>
          <FileTagsManager fileId={tagsFile.id} />
        </AppDialog>
      )}

      {permissionFile && (
        <AppDialog
          open
          onClose={() => setPermissionFile(null)}
          stackId="files-permission-dialog"
          title="权限管理"
          widthClass="max-w-md"
          footer={
            <Button variant="outline" onClick={() => setPermissionFile(null)}>
              关闭
            </Button>
          }
        >
          <p className="text-sm text-muted-foreground mb-4 truncate">文件: {decodeFileName(permissionFile.name)}</p>
          <FilePermissionManager
            fileId={permissionFile.id}
            isOwner={permissionFile.isOwner === true || permissionFile.accessPermission === 'admin'}
            isFolder={permissionFile.isFolder ?? false}
          />
        </AppDialog>
      )}

      {folderSettingsFile && (
        <AppDialog
          open
          onClose={() => setFolderSettingsFile(null)}
          stackId="files-folder-settings-dialog"
          title="文件夹设置"
          widthClass="max-w-md"
        >
          <p className="text-sm text-muted-foreground mb-4 truncate">
            文件夹: {decodeFileName(folderSettingsFile.name)}
          </p>
          <FolderSettings
            folderId={folderSettingsFile.id}
            folderName={decodeFileName(folderSettingsFile.name)}
            currentAllowedTypes={
              (folderSettingsFile as any).allowedMimeTypes
                ? JSON.parse((folderSettingsFile as any).allowedMimeTypes)
                : null
            }
            onClose={() => setFolderSettingsFile(null)}
          />
        </AppDialog>
      )}

      {/* 首次加载失败必须明确报错：否则 filesData 为空会被渲染成“暂无文件”，用户误以为文件丢失。
          已有缓存数据时后台刷新失败不覆盖列表，避免把可用内容换成错误页。 */}
      {isError && !filesData ? (
        <ErrorState
          title="文件列表加载失败"
          message={getErrorMessage(error)}
          onRetry={() => {
            void refetch();
          }}
        />
      ) : (
        <FileListContainer
          viewMode={viewMode}
          displayFiles={displayFiles}
          isLoading={isLoading}
          searchQuery={searchQuery}
          selectedFiles={selectedFiles}
          fileTagsMap={fileTagsMap}
          token={token || ''}
          onFileClick={handleFileClick}
          onToggleSelect={(id, item) => {
            if (shiftPressedRef.current && lastSelectedIdRef.current) {
              const startIdx = displayFiles.findIndex((f) => f.id === lastSelectedIdRef.current);
              const endIdx = displayFiles.findIndex((f) => f.id === id);
              if (startIdx !== -1 && endIdx !== -1) {
                const [from, to] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
                const rangeItems = displayFiles.slice(from, to + 1);
                const mergedMap = new Map<string, FileItem>();
                for (const existing of selectedFileItems) mergedMap.set(existing.id, existing);
                for (const r of rangeItems) mergedMap.set(r.id, r);
                const merged = Array.from(mergedMap.values());
                setSelectedFiles(
                  merged.map((m) => m.id),
                  merged
                );
                lastSelectedIdRef.current = id;
                return;
              }
            }
            toggleFileSelection(id, item);
            lastSelectedIdRef.current = id;
          }}
          onDownload={handleDownload}
          onShare={(id) => {
            // Find file in displayFiles to get isFolder
            const f = displayFiles.find((x) => x.id === id);
            setShareFileItem(f ? { id, isFolder: f.isFolder } : { id, isFolder: false });
            setShareFileId(id);
          }}
          onDelete={(file) => deleteMutation.mutate(file.id)}
          onRename={setRenameFile}
          onPreview={setPreviewFile}
          onMove={setMoveFile}
          onContextMenu={onContextMenu}
          onTagClick={handleTagClick}
          onUploadLink={(file) => {
            if (file.isFolder) {
              setUploadLinkFolder({ id: file.id, name: file.name });
            }
          }}
          onDirectLink={(file) => {
            if (!file.isFolder) {
              setDirectLinkFile({ id: file.id, name: file.name });
            }
          }}
          onVersionHistory={(file) => {
            if (!file.isFolder) {
              setVersionHistoryFile(file);
            }
          }}
        />
      )}

      {!isSearchActive && !(isError && !filesData) && (
        <Pagination
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={totalFiles}
          pageSize={effectivePageSize}
          onPageChange={setCurrentPage}
          onPageSizeChange={handlePageSizeChange}
        />
      )}
    </div>
  );
}
