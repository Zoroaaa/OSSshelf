/**
 * FilePreview.tsx
 * 文件预览组件
 *
 * 功能:
 * - 图片/视频/音频预览
 * - PDF文档预览
 * - 文本/代码预览（带语法高亮）
 * - Markdown 渲染预览（带代码高亮、表格样式、架构图支持）
 * - Office文档预览（Word/Excel本地渲染，保留样式）
 * - EPUB电子书预览
 * - 字体文件预览
 * - ZIP压缩包内容列表预览
 * - CSV表格预览
 * - PowerPoint幻灯片预览
 * - 预览信息展示
 *
 * ============================================================================
 * 【重要提醒】修改此文件后必须同步更新：
 *   - apps/web/src/components/share/ShareFilePreview.tsx  # 分享预览组件
 *   - packages/shared/src/constants/previewTypes.ts      # 预览类型配置
 * ============================================================================
 */

import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { useIsMobile, useMediaQuery } from '@/hooks/useResponsive';
import { useDialogRegistration } from '@/lib/dialogStack';
import {
  X,
  Download,
  Share2,
  FileText,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Minimize2,
  RotateCcw,
  PanelRight,
  Edit3,
  History,
  Sparkles,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/useToast';
import { FileIcon } from '@/components/files/FileIcon';
import { filesApi, previewApi, aiApi } from '@/services/api';
import { getPresignedPreviewUrl } from '@/services/presignUpload';
import { formatBytes, formatDate, decodeFileName } from '@/utils';
import { isPreviewable } from '@/utils/fileTypes';
import type { FileItem } from '@osshelf/shared';
import { isEditableFile } from '@osshelf/shared';
import { cn } from '@/utils';
import { FileEditor } from '@/components/editor';
import { SmartRenameDialog } from '@/components/ai';
import { PreviewSidebar } from './PreviewSidebar';

import { ImagePreview } from './filepreview/ImagePreview';
import { VideoPreview } from './filepreview/VideoPreview';
import { AudioPreview } from './filepreview/AudioPreview';
import { PdfPreview, MarkdownPreview, CodePreview, OfficePreview, CsvPreview, ZipPreview, FontPreview, EpubPreview } from './filepreview/lazyPreviews';
import { WINDOW_SIZE_CONFIG, WindowSize, getLanguageFromExtension, isCodeFile } from './filepreview/previewUtils';

/** 服务端 documentExtract 支持的文档类型；旧版 .doc/.xls/.ppt 不在内 */
const AI_SUMMARY_DOC_EXTENSIONS = new Set(['pdf', 'docx', 'pptx', 'xlsx']);
const AI_SUMMARY_DOC_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

interface PreviewInfo {
  id: string;
  name: string;
  size: number;
  mimeType: string | null;
  previewable: boolean;
  previewType: string;
  language: string | null;
  extension: string;
  canPreview: boolean;
}

interface FilePreviewProps {
  file: FileItem;
  files?: FileItem[];
  token: string;
  onClose: () => void;
  onSelectFile?: (file: FileItem) => void;
  onDownload: (file: FileItem) => void;
  onShare: (fileId: string) => void;
  onEdit?: (file: FileItem) => void;
  onVersionHistory?: (file: FileItem) => void;
}

export function FilePreview({
  file,
  files: fileList,
  token,
  onClose,
  onSelectFile,
  onDownload,
  onShare,
  onEdit,
  onVersionHistory,
}: FilePreviewProps) {
  const { toast } = useToast();
  const [textContent, setTextContent] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [subtitleUrl, setSubtitleUrl] = useState<string | null>(null);
  const [previewInfo, setPreviewInfo] = useState<PreviewInfo | null>(null);
  const [zoomLevel, setZoomLevel] = useState(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 75 : 100
  );
  const [windowSize, setWindowSize] = useState<WindowSize>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'fullscreen' : 'medium'
  );
  const [showEditor, setShowEditor] = useState(false);
  const [showSmartRename, setShowSmartRename] = useState(false);
  // 侧边栏：桌面端默认展开，small 窗口与移动端默认收起
  const [sidebarOpen, setSidebarOpen] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1024);
  const [isOwner, setIsOwner] = useState(file.isOwner === true);
  // 移动端全屏时底部操作栏显示状态（Phase 3）
  const [showMobileBar, setShowMobileBar] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  // 侧边栏在 <lg 时以覆盖层呈现，避免 aside 与覆盖层同时挂载导致重复请求
  const isBelowLg = useMediaQuery('(max-width: 1023px)');

  // 移动端全屏判断（Phase 3）
  const isMobileFullscreen = windowSize === 'fullscreen' && typeof window !== 'undefined' && window.innerWidth < 768;
  const toggleMobileBar = useCallback(() => {
    setShowMobileBar((prev) => !prev);
  }, []);

  const [aiSummary, setAiSummary] = useState<string | null>(file.aiSummary ?? null);
  const [aiSummaryAt, setAiSummaryAt] = useState<string | null>(file.aiSummaryAt ?? null);
  const [aiTags, setAiTags] = useState<string[]>(() => {
    if (!file.aiTags) return [];
    try {
      return JSON.parse(file.aiTags);
    } catch {
      return [];
    }
  });
  const [isGeneratingSummary, setIsGeneratingSummary] = useState(false);
  const [isGeneratingTags, setIsGeneratingTags] = useState(false);

  const handleGenerateSummary = useCallback(async () => {
    if (!file.id) return;
    setIsGeneratingSummary(true);
    try {
      // 已有摘要时按钮是「重新生成」，必须强制重跑，否则会命中 24h KV 缓存拿回旧摘要
      const res = await aiApi.summarize(file.id, Boolean(aiSummary));
      if (res.data.data?.summary) {
        setAiSummary(res.data.data.summary);
        setAiSummaryAt(new Date().toISOString());
      }
    } catch (e: any) {
      console.error('Failed to generate summary:', e);
      const message = e?.response?.data?.error?.message || e?.message || '生成摘要失败';
      toast({ title: message, variant: 'destructive' }); // C-28：统一 toast 反馈
    } finally {
      setIsGeneratingSummary(false);
    }
  }, [file.id, aiSummary, toast]);

  const handleGenerateTags = useCallback(async () => {
    if (!file.id) return;
    setIsGeneratingTags(true);
    try {
      const res = await aiApi.generateTags(file.id);
      if (res.data.data?.tags) setAiTags(res.data.data.tags);
      if (res.data.data?.caption) {
        setAiSummary(res.data.data.caption);
        setAiSummaryAt(new Date().toISOString());
      }
    } catch (e: any) {
      console.error('Failed to generate tags:', e);
      const message = e?.response?.data?.error?.message || e?.message || '生成标签失败';
      toast({ title: message, variant: 'destructive' }); // C-28
    } finally {
      setIsGeneratingTags(false);
    }
  }, [file.id, toast]);

  const summaryDocumentExt = file.name.split('.').pop()?.toLowerCase() ?? '';
  const canGenerateSummary =
    isEditableFile(file.mimeType, file.name) ||
    AI_SUMMARY_DOC_EXTENSIONS.has(summaryDocumentExt) ||
    (file.mimeType ? AI_SUMMARY_DOC_MIMES.has(file.mimeType) : false);
  const canPreview = isPreviewable(file.mimeType);

  const isImage = file.mimeType?.startsWith('image/');
  const isVideo = file.mimeType?.startsWith('video/');
  const isAudio = file.mimeType?.startsWith('audio/');
  const isPdf = file.mimeType === 'application/pdf';
  const isMarkdown = file.mimeType === 'text/markdown' || file.name.endsWith('.md');
  const isPlainText = file.mimeType === 'text/plain' || file.name.endsWith('.txt');
  const isCsv = file.mimeType === 'text/csv' || file.name.endsWith('.csv');
  const isText =
    file.mimeType?.startsWith('text/') ||
    file.mimeType === 'application/json' ||
    file.mimeType === 'application/xml' ||
    previewInfo?.previewType === 'code';
  const isWord =
    file.mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    file.mimeType === 'application/msword';
  const isExcel =
    file.mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    file.mimeType === 'application/vnd.ms-excel';
  const isPpt =
    file.mimeType === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    file.mimeType === 'application/vnd.ms-powerpoint';
  const isOffice = isWord || isExcel || isPpt;
  const isCode = isText && !isMarkdown && !isPlainText && !isCsv && isCodeFile(file.name);
  const isEpub = file.mimeType === 'application/epub+zip' || file.name.endsWith('.epub');
  const isFont =
    file.mimeType?.startsWith('font/') ||
    ['.ttf', '.otf', '.woff', '.woff2'].some((ext) => file.name.toLowerCase().endsWith(ext));
  const isZip =
    file.mimeType === 'application/zip' ||
    file.mimeType === 'application/x-zip-compressed' ||
    file.mimeType === 'application/x-zip' ||
    file.name.toLowerCase().endsWith('.zip');

  const detectedLanguage = useMemo(() => {
    if (previewInfo?.language) return previewInfo.language;
    return getLanguageFromExtension(file.name);
  }, [file.name, previewInfo?.language]);

  useEffect(() => {
    let cancelled = false;
    setResolvedUrl(null);
    setLoadError(false);
    setTextContent(null);
    setPreviewInfo(null);
    // C-25 修复：文件切换时保留与初始化一致的移动端默认值（zoom=75/windowSize=fullscreen），
    // 不再无条件重置为桌面默认值 100/medium。
    const mobile = typeof window !== 'undefined' && window.innerWidth < 768;
    setZoomLevel(mobile ? 75 : 100);
    setWindowSize(mobile ? 'fullscreen' : 'medium');
    setSidebarOpen(!mobile && typeof window !== 'undefined' && window.innerWidth >= 1024);

    previewApi
      .getInfo(file.id)
      .then((res) => {
        if (!cancelled && res.data.data) {
          setPreviewInfo(res.data.data);
        }
      })
      .catch(() => {});
    getPresignedPreviewUrl(file.id)
      .then(({ url }) => {
        if (!cancelled) setResolvedUrl(url);
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedUrl(
            `${import.meta.env.VITE_API_URL || ''}/api/files/${file.id}/preview?token=${encodeURIComponent(token)}`
          );
        }
      });

    filesApi
      .get(file.id)
      .then((res) => {
        if (!cancelled && res.data.data) {
          const fileData = res.data.data;
          if (typeof fileData.isOwner === 'boolean') setIsOwner(fileData.isOwner);
          if (fileData.aiSummary) {
            setAiSummary(fileData.aiSummary);
            setAiSummaryAt(fileData.aiSummaryAt ?? null);
          }
          if (fileData.aiTags) {
            try {
              setAiTags(JSON.parse(fileData.aiTags));
            } catch {
              setAiTags([]);
            }
          }
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [file.id, token]);

  useEffect(() => {
    if ((!isText && !isMarkdown && !isCsv) || !canPreview || !resolvedUrl) return;

    previewApi
      .getRaw(file.id)
      .then((res) => {
        if (res.data.data?.content) {
          setTextContent(res.data.data.content);
        }
      })
      .catch(() => {
        fetch(resolvedUrl)
          .then((r) => r.text())
          .then((t) => setTextContent(t))
          .catch(() => setLoadError(true));
      });
  }, [file.id, resolvedUrl, isText, isMarkdown, isCsv, canPreview]);

  // 视频字幕：后端把同目录同名 .vtt/.srt 统一转成 WebVTT 文本，这里转 blob URL 挂到 <track>
  useEffect(() => {
    if (!isVideo) return;
    let cancelled = false;
    let objectUrl: string | null = null;

    filesApi
      .getSubtitle(file.id)
      .then((text) => {
        if (cancelled || !text) return;
        objectUrl = URL.createObjectURL(new Blob([text], { type: 'text/vtt;charset=utf-8' }));
        setSubtitleUrl(objectUrl);
      })
      .catch(() => {
        // 没有字幕或读取失败时保持无字幕播放
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setSubtitleUrl(null);
    };
  }, [file.id, isVideo]);

  const refreshTextContent = useCallback(async () => {
    if (!isText && !isMarkdown && !isCsv) return;
    try {
      const res = await previewApi.getRaw(file.id);
      if (res.data.success && res.data.data?.content) {
        setTextContent(res.data.data.content);
      }
    } catch (error) {
      console.error('Failed to refresh content:', error);
    }
  }, [file.id, isText, isMarkdown, isCsv]);

  const handleZoomIn = useCallback(() => {
    setZoomLevel((prev) => Math.min(prev + 25, 200));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoomLevel((prev) => Math.max(prev - 25, 50));
  }, []);

  const handleZoomReset = useCallback(() => {
    setZoomLevel(100);
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    setWindowSize((prev) => (prev === 'fullscreen' ? 'medium' : 'fullscreen'));
  }, []);

  const cycleWindowSize = useCallback(() => {
    setWindowSize((prev) => {
      const sizes: WindowSize[] = ['small', 'medium', 'large', 'fullscreen'];
      const currentIndex = sizes.indexOf(prev);
      const nextIndex = (currentIndex + 1) % sizes.length;
      return sizes[nextIndex] as WindowSize;
    });
  }, []);

  // C-02 修复：用 ref 追踪编辑器/子弹层状态，Esc 时若子层打开则不关闭外层预览，
  // 交由子层（FileEditor 等）自身的 Esc → 未保存确认处理，避免静默丢失编辑内容。
  const showEditorRef = useRef(showEditor);
  useEffect(() => {
    showEditorRef.current = showEditor;
  }, [showEditor]);

  const previewableList = useMemo(
    () => (fileList ?? []).filter((f) => !f.isFolder && isPreviewable(f.mimeType)),
    [fileList]
  );
  const currentIndex = useMemo(
    () => previewableList.findIndex((f) => f.id === file.id),
    [previewableList, file.id]
  );
  const prevFile = currentIndex > 0 ? previewableList[currentIndex - 1] : null;
  const nextFile =
    currentIndex >= 0 && currentIndex < previewableList.length - 1 ? previewableList[currentIndex + 1] : null;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // 子弹层打开时，Esc 交给子弹层处理，不关闭预览
        if (showEditorRef.current) return;
        onClose();
        return;
      }

      if (!onSelectFile || showEditorRef.current || showSmartRename) return;
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      if (e.key === 'ArrowLeft' && prevFile) {
        e.preventDefault();
        onSelectFile(prevFile);
      } else if (e.key === 'ArrowRight' && nextFile) {
        e.preventDefault();
        onSelectFile(nextFile);
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    if (isMobile && file) {
      document.body.classList.add('preview-fullscreen');
    }

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.classList.remove('preview-fullscreen');
    };
  }, [onClose, isMobile, file, onSelectFile, prevFile, nextFile, showSmartRename]);

  // 接入全局弹窗栈：平板端非全屏预览时同样自动隐藏 AIChatWidget 等浮层并锁定底层滚动
  useDialogRegistration(Boolean(file), `file-preview:${file?.id ?? 'none'}`);

  const sizeConfig = WINDOW_SIZE_CONFIG[windowSize];
  const showZoomControls = isText || isMarkdown || isExcel || isWord || isCsv || isFont || isEpub || isPpt;

  const sidebarContent = (
    <PreviewSidebar
      file={file}
      isOwner={isOwner}
      aiSummary={aiSummary}
      aiSummaryAt={aiSummaryAt}
      aiTags={aiTags}
      canGenerateSummary={canGenerateSummary}
      onGenerateSummary={handleGenerateSummary}
      onGenerateTags={handleGenerateTags}
      isGeneratingSummary={isGeneratingSummary}
      isGeneratingTags={isGeneratingTags}
      onClose={() => setSidebarOpen(false)}
    />
  );

  return (
    <div
      ref={overlayRef}
      className={cn(
        'fixed inset-0 z-overlay flex items-center justify-center bg-black/80 backdrop-blur-sm',
        windowSize === 'fullscreen' ? 'p-0' : 'p-4'
      )}
      onClick={(e) => e.target === overlayRef.current && onClose()}
    >
      <div
        className={cn(
          'relative flex flex-col bg-card border rounded-xl shadow-2xl overflow-hidden transition-all duration-300',
          windowSize === 'fullscreen' ? 'rounded-none' : ''
        )}
        style={{
          width: sizeConfig.width,
          height: sizeConfig.height,
          maxWidth: sizeConfig.maxWidth,
        }}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b flex-shrink-0 safe-top">
          <FileIcon mimeType={file.mimeType} isFolder={file.isFolder} size="sm" />
          <div className="flex-1 min-w-0">
            <p className="font-medium truncate text-sm">{decodeFileName(file.name)}</p>
            <p className="text-xs text-muted-foreground">
              {formatBytes(file.size)} · {formatDate(file.updatedAt)}
              {previewInfo?.language && <span className="ml-2 opacity-60">({previewInfo.language})</span>}
            </p>
          </div>
          {onSelectFile && previewableList.length > 1 && currentIndex >= 0 && (
            <div className="flex items-center gap-0.5 flex-shrink-0 bg-muted/50 rounded-md px-1 py-0.5">
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                title="上一个 (←)"
                disabled={!prevFile}
                onClick={() => prevFile && onSelectFile(prevFile)}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="text-xs text-muted-foreground tabular-nums px-1">
                {currentIndex + 1}/{previewableList.length}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                title="下一个 (→)"
                disabled={!nextFile}
                onClick={() => nextFile && onSelectFile(nextFile)}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          )}
          <div className="hidden lg:flex items-center gap-1 flex-shrink-0">
            {showZoomControls && (
              <div className="flex items-center gap-0.5 mr-2 px-2 py-1 bg-muted/50 rounded-md">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  title="缩小"
                  onClick={handleZoomOut}
                  disabled={zoomLevel <= 50}
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </Button>
                <span className="text-xs min-w-[40px] text-center">{zoomLevel}%</span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  title="放大"
                  onClick={handleZoomIn}
                  disabled={zoomLevel >= 200}
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </Button>
                <Button variant="ghost" size="icon" className="h-6 w-6" title="重置缩放" onClick={handleZoomReset}>
                  <RotateCcw className="h-3.5 w-3.5" />
                </Button>
              </div>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              title={windowSize === 'fullscreen' ? '退出全屏' : '全屏'}
              onClick={handleToggleFullscreen}
            >
              {windowSize === 'fullscreen' ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </Button>
            <Button variant="ghost" size="icon" className="h-8 w-8" title="切换窗口大小" onClick={cycleWindowSize}>
              <span className="text-xs font-medium">
                {windowSize === 'small' ? 'S' : windowSize === 'medium' ? 'M' : windowSize === 'large' ? 'L' : 'F'}
              </span>
            </Button>
            <Button variant="ghost" size="icon" className="h-8 w-8" title="下载" onClick={() => onDownload(file)}>
              <Download className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" className="h-8 w-8" title="分享" onClick={() => onShare(file.id)}>
              <Share2 className="h-4 w-4" />
            </Button>
            {isEditableFile(file.mimeType, file.name) && onEdit && (
              <Button variant="ghost" size="icon" className="h-8 w-8" title="编辑" onClick={() => setShowEditor(true)}>
                <Edit3 className="h-4 w-4" />
              </Button>
            )}
            {isEditableFile(file.mimeType, file.name) && onVersionHistory && (
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                title="版本历史"
                onClick={() => onVersionHistory(file)}
              >
                <History className="h-4 w-4" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              className={cn('h-8 w-8', sidebarOpen && 'text-primary')}
              title={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
              aria-pressed={sidebarOpen}
              onClick={() => setSidebarOpen((prev) => !prev)}
            >
              <PanelRight className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              title="智能重命名"
              onClick={() => setShowSmartRename(true)}
            >
              <Sparkles className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" className="h-8 w-8" title="关闭" onClick={onClose}>
              <X className="h-4 w-4" />
            </Button>
          </div>
          <div className="flex lg:hidden items-center gap-1 flex-shrink-0">
            <Button
              variant="ghost"
              size="icon"
              className={cn('h-8 w-8', sidebarOpen && 'text-primary')}
              title={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
              aria-pressed={sidebarOpen}
              onClick={() => setSidebarOpen((prev) => !prev)}
            >
              <PanelRight className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" className="h-8 w-8" title="关闭" onClick={onClose}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* 预览内容区域 - 点击可切换底部栏显示（Phase 3） */}
        <div className="flex-1 flex min-h-0">
          <div
            className={cn(
              'flex-1 min-w-0 overflow-auto',
              isMobileFullscreen && !showMobileBar ? 'pb-0' : 'pb-[calc(3.5rem+var(--safe-area-inset-bottom,0px))]'
            )}
            onClick={() => isMobileFullscreen && toggleMobileBar()}
          >
          {loadError ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-center py-12 text-muted-foreground px-6">
                <FileText className="h-12 w-12 mx-auto mb-3 opacity-30" />
                <p>预览加载失败</p>
              </div>
            </div>
          ) : !canPreview ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-center py-12 px-6 space-y-4">
                <FileIcon mimeType={file.mimeType} size="lg" className="mx-auto" />
                <div>
                  <p className="font-medium">{decodeFileName(file.name)}</p>
                  <p className="text-sm text-muted-foreground mt-1">{formatBytes(file.size)}</p>
                  <p className="text-sm text-muted-foreground">{file.mimeType || '未知类型'}</p>
                </div>
                <Button onClick={() => onDownload(file)}>
                  <Download className="h-4 w-4 mr-2" />
                  下载文件
                </Button>
              </div>
            </div>
          ) : !resolvedUrl ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-muted-foreground text-sm py-12">加载中...</div>
            </div>
          ) : isImage ? (
            <ImagePreview
              resolvedUrl={resolvedUrl}
              fileName={file.name}
              zoomLevel={zoomLevel}
              onLoadError={() => setLoadError(true)}
              onTap={isMobileFullscreen ? toggleMobileBar : undefined}
            />
          ) : isVideo ? (
            <VideoPreview
              resolvedUrl={resolvedUrl}
              fileName={file.name}
              fileId={file.id}
              subtitleUrl={subtitleUrl ?? undefined}
              onLoadError={() => setLoadError(true)}
            />
          ) : isAudio ? (
            <AudioPreview
              resolvedUrl={resolvedUrl}
              fileName={file.name}
              fileId={file.id}
              onLoadError={() => setLoadError(true)}
            />
          ) : isPdf ? (
            <PdfPreview resolvedUrl={resolvedUrl} zoomLevel={zoomLevel} onLoadError={() => setLoadError(true)} />
          ) : isMarkdown ? (
            <MarkdownPreview textContent={textContent} zoomLevel={zoomLevel} />
          ) : isCode ? (
            <CodePreview textContent={textContent} zoomLevel={zoomLevel} detectedLanguage={detectedLanguage} />
          ) : isText ? (
            <div className="w-full h-full overflow-auto bg-white dark:bg-gray-900 p-4" style={{ fontSize: `${zoomLevel}%` }}>
              {textContent !== null ? (
                <pre className="font-mono whitespace-pre-wrap leading-relaxed text-gray-800 dark:text-gray-200">
                  {textContent}
                </pre>
              ) : (
                <div className="flex items-center justify-center h-full">
                  <p className="text-center text-muted-foreground text-sm py-8">加载中...</p>
                </div>
              )}
            </div>
          ) : isOffice ? (
            <OfficePreview
              resolvedUrl={resolvedUrl}
              fileName={file.name}
              mimeType={file.mimeType}
              zoomLevel={zoomLevel}
              onLoadError={() => setLoadError(true)}
              onDownload={() => onDownload(file)}
            />
          ) : isCsv ? (
            <CsvPreview resolvedUrl={resolvedUrl} onLoadError={() => setLoadError(true)} />
          ) : isZip ? (
            <ZipPreview resolvedUrl={resolvedUrl} onLoadError={() => setLoadError(true)} />
          ) : isFont ? (
            <FontPreview
              resolvedUrl={resolvedUrl}
              fileName={file.name}
              zoomLevel={zoomLevel}
              onLoadError={() => setLoadError(true)}
            />
          ) : isEpub ? (
            <EpubPreview resolvedUrl={resolvedUrl} onLoadError={() => setLoadError(true)} />
          ) : null}
          </div>

          {sidebarOpen && !isBelowLg && (
            <aside className="flex w-80 flex-shrink-0 border-l min-h-0">{sidebarContent}</aside>
          )}
        </div>
      </div>

      {/* 移动端/窄屏侧边栏：覆盖整个预览区 */}
      {sidebarOpen && isBelowLg && (
        <div className="fixed inset-0 z-popover bg-card safe-top safe-bottom">{sidebarContent}</div>
      )}

      {showSmartRename && (
        <SmartRenameDialog
          open={showSmartRename}
          onClose={() => setShowSmartRename(false)}
          fileId={file.id}
          currentName={file.name}
          onRenamed={(newName) => {
            file.name = newName;
            setShowSmartRename(false);
          }}
        />
      )}

      {showEditor && (
        <FileEditor
          fileId={file.id}
          fileName={file.name}
          mimeType={file.mimeType}
          onClose={() => setShowEditor(false)}
          onSaved={() => {
            setShowEditor(false);
            refreshTextContent();
          }}
        />
      )}

      {/* 底部操作栏 - 移动端全屏时可隐藏（Phase 3） */}
      <div
        className={cn(
          'lg:hidden fixed bottom-0 left-0 right-0 z-overlay bg-card border-t safe-bottom transition-transform duration-300',
          isMobileFullscreen && !showMobileBar && 'translate-y-full'
        )}
      >
        {/* 窄屏（≤375px）下缩放组 + 6 个操作按钮会超宽，横向滚动兜底，避免按钮被裁掉 */}
        <div className="flex items-center justify-start gap-1 h-14 px-2 overflow-x-auto no-scrollbar [&>*]:flex-shrink-0">
          {showZoomControls && (
            <div className="flex items-center gap-1 px-2 py-1 bg-muted/50 rounded-md">
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                title="缩小"
                onClick={handleZoomOut}
                disabled={zoomLevel <= 50}
              >
                <ZoomOut className="h-4 w-4" />
              </Button>
              <span className="text-xs min-w-[36px] text-center font-medium">{zoomLevel}%</span>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                title="放大"
                onClick={handleZoomIn}
                disabled={zoomLevel >= 200}
              >
                <ZoomIn className="h-4 w-4" />
              </Button>
            </div>
          )}
          <Button variant="ghost" size="icon" className="h-10 w-10" title="下载" onClick={() => onDownload(file)}>
            <Download className="h-5 w-5" />
          </Button>
          <Button variant="ghost" size="icon" className="h-10 w-10" title="分享" onClick={() => onShare(file.id)}>
            <Share2 className="h-5 w-5" />
          </Button>
          {isEditableFile(file.mimeType, file.name) && onEdit && (
            <Button variant="ghost" size="icon" className="h-10 w-10" title="编辑" onClick={() => setShowEditor(true)}>
              <Edit3 className="h-5 w-5" />
            </Button>
          )}
          {isEditableFile(file.mimeType, file.name) && onVersionHistory && (
            <Button
              variant="ghost"
              size="icon"
              className="h-10 w-10"
              title="版本历史"
              onClick={() => onVersionHistory(file)}
            >
              <History className="h-5 w-5" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className={cn('h-10 w-10', sidebarOpen && 'text-primary')}
            title={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
            aria-pressed={sidebarOpen}
            onClick={() => setSidebarOpen((prev) => !prev)}
          >
            <PanelRight className="h-5 w-5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-10 w-10"
            title="智能重命名"
            onClick={() => setShowSmartRename(true)}
          >
            <Sparkles className="h-5 w-5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-10 w-10"
            title={windowSize === 'fullscreen' ? '退出全屏' : '全屏'}
            onClick={handleToggleFullscreen}
          >
            {windowSize === 'fullscreen' ? <Minimize2 className="h-5 w-5" /> : <Maximize2 className="h-5 w-5" />}
          </Button>
        </div>
      </div>
    </div>
  );
}
