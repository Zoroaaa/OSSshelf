/**
 * MediaLibrary.tsx
 * 媒体库：相册 / 视频 / 音频 / 文档四个入口共用的浏览页。
 *
 * 设计取舍：
 * - 相册用按日期分组的缩略图网格，其他类型用列表，避免为视频生成 poster 的高成本；
 * - 图片缩略图直接复用 `/api/files/:id/preview`（服务端缩略图目前不做缩放），
 *   通过 token 查询参数让 `<img>` 可以鉴权；
 * - 点击条目复用文件预览弹窗，播放/编辑/分享能力与文件页保持一致。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { Clapperboard, Download, FileText, Images, Music, Play, Search, SkipBack, SkipForward, X } from 'lucide-react';
import { filesApi, shareApi } from '@/services/api';
import { useMediaSession } from '@/hooks/useMediaSession';
import { downloadFile } from '@/services/downloadFile';
import { useAuthStore } from '@/stores/auth';
import { useToast } from '@/components/ui/useToast';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/AsyncState';
import { FileIcon } from '@/components/files/FileIcon';
import { FilePreview } from '@/components/files/FilePreview';
import { ShareDialog } from '@/components/files';
import { copyToClipboard, decodeFileName, formatBytes, formatDate, getErrorMessage } from '@/utils';
import type { FileItem } from '@osshelf/shared';

export type MediaCategory = 'image' | 'video' | 'audio' | 'document';

const PAGE_SIZE = 60;

const CATEGORY_META: Record<
  MediaCategory,
  {
    title: string;
    description: string;
    emptyTitle: string;
    emptyDescription: string;
    icon: React.ElementType;
  }
> = {
  image: {
    title: '相册',
    description: '按上传时间浏览所有图片',
    emptyTitle: '还没有图片',
    emptyDescription: '上传 JPG、PNG、WebP 等图片后会自动出现在这里',
    icon: Images,
  },
  video: {
    title: '视频',
    description: '在线播放与下载视频文件',
    emptyTitle: '还没有视频',
    emptyDescription: '上传 MP4、WebM、MOV 等视频后会自动出现在这里',
    icon: Clapperboard,
  },
  audio: {
    title: '音频',
    description: '在线播放与下载音频文件',
    emptyTitle: '还没有音频',
    emptyDescription: '上传 MP3、AAC、FLAC 等音频后会自动出现在这里',
    icon: Music,
  },
  document: {
    title: '文档',
    description: '浏览 PDF、Office、Markdown 等文档',
    emptyTitle: '还没有文档',
    emptyDescription: '上传 PDF、Word、Excel、Markdown 等文档后会自动出现在这里',
    icon: FileText,
  },
};

function apiBase() {
  return import.meta.env.VITE_API_URL || '';
}

function dayKey(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '未知时间';
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(d, today)) return '今天';
  if (sameDay(d, yesterday)) return '昨天';
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

interface MediaLibraryProps {
  category: MediaCategory;
}

export default function MediaLibrary({ category }: MediaLibraryProps) {
  const meta = CATEGORY_META[category];
  const HeaderIcon = meta.icon;
  const token = useAuthStore((state) => state.token);
  const { toast } = useToast();

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [previewFile, setPreviewFile] = useState<FileItem | null>(null);
  const [shareFileId, setShareFileId] = useState<string | null>(null);

  // 音频播放列表：点击列表项从该位置开始连续播放，播完自动下一首
  const [playIndex, setPlayIndex] = useState<number | null>(null);
  const playlistAudioRef = useRef<HTMLAudioElement | null>(null);
  const lastSavedAt = useRef(0);

  // 输入停顿 300ms 再请求，避免逐字触发列表查询
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const query = useInfiniteQuery({
    queryKey: ['media', category, search],
    queryFn: ({ pageParam }) =>
      filesApi
        .listMedia({ type: category, page: pageParam, limit: PAGE_SIZE, search: search || undefined })
        .then((res) => ({
          items: res.data.data ?? [],
          pagination: res.data.pagination,
        })),
    initialPageParam: 1,
    getNextPageParam: (lastPage) => {
      const p = lastPage.pagination;
      return p && p.page < p.totalPages ? p.page + 1 : undefined;
    },
    staleTime: 30_000,
  });

  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const total = query.data?.pages[0]?.pagination?.total ?? items.length;

  const photoGroups = useMemo(() => {
    if (category !== 'image') return [];
    const groups: Array<{ key: string; label: string; items: FileItem[] }> = [];
    for (const file of items) {
      const key = dayKey(file.createdAt);
      const last = groups[groups.length - 1];
      if (last && last.key === key) {
        last.items.push(file);
      } else {
        groups.push({ key, label: dayLabel(file.createdAt), items: [file] });
      }
    }
    return groups;
  }, [category, items]);

  // 月份锚点：用于相册顶部时间线跳转
  const photoMonths = useMemo(() => {
    const months: Array<{ key: string; label: string; anchor: string }> = [];
    for (const group of photoGroups) {
      const first = group.items[0];
      if (!first) continue;
      const d = new Date(first.createdAt);
      if (Number.isNaN(d.getTime())) continue;
      const key = `${d.getFullYear()}-${d.getMonth()}`;
      if (months.some((m) => m.key === key)) continue;
      months.push({
        key,
        label: `${d.getFullYear()}年${d.getMonth() + 1}月`,
        anchor: `photo-${group.key}`,
      });
    }
    return months;
  }, [photoGroups]);

  const playlistFile = playIndex != null ? items[playIndex] : undefined;

  useMediaSession(playlistAudioRef, {
    title: playlistFile ? decodeFileName(playlistFile.name) : '音频',
    artist: 'OSSshelf',
  });

  // 切换曲目时恢复上次进度
  useEffect(() => {
    if (!playlistFile) return;
    let cancelled = false;
    filesApi
      .getProgress(playlistFile.id)
      .then((progress) => {
        if (cancelled || !progress || progress.position <= 5) return;
        const audio = playlistAudioRef.current;
        if (!audio) return;
        const apply = () => {
          if (audio.duration && progress.position < audio.duration - 5) audio.currentTime = progress.position;
        };
        if (audio.readyState >= 1) apply();
        else audio.addEventListener('loadedmetadata', apply, { once: true });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [playlistFile]);

  // 切换曲目时自动播放（用户点击触发，浏览器允许）
  useEffect(() => {
    if (!playlistFile) return;
    const audio = playlistAudioRef.current;
    if (audio) void audio.play().catch(() => {});
  }, [playlistFile]);

  const savePlaylistProgress = (force: boolean) => {
    const audio = playlistAudioRef.current;
    if (!playlistFile || !audio || !Number.isFinite(audio.currentTime)) return;
    const now = Date.now();
    if (!force && now - lastSavedAt.current < 10_000) return;
    lastSavedAt.current = now;
    filesApi
      .saveProgress(playlistFile.id, audio.currentTime, Number.isFinite(audio.duration) ? audio.duration : undefined)
      .catch(() => {});
  };

  const playNext = () => {
    setPlayIndex((current) => {
      if (current == null) return current;
      return current + 1 < items.length ? current + 1 : null;
    });
  };

  const shareMutation = useMutation({
    mutationFn: (params: { password?: string; expiresAt?: string; downloadLimit?: number }) => {
      if (!shareFileId) throw new Error('缺少文件');
      return shareApi.create({ fileId: shareFileId, ...params });
    },
    onSuccess: async (res) => {
      const shareId = res.data.data?.id;
      setShareFileId(null);
      if (!shareId) {
        toast({ title: '分享已创建', description: '但未获取到分享 ID，请到分享页查看' });
        return;
      }
      const url = `${window.location.origin}/share/${shareId}`;
      const copied = await copyToClipboard(url);
      toast({
        title: copied ? '分享链接已复制' : '分享已创建',
        description: copied ? url : `复制失败，请手动复制：${url}`,
        variant: copied ? undefined : 'destructive',
      });
    },
    onError: (e) =>
      toast({ title: '创建分享失败', description: getErrorMessage(e), variant: 'destructive' }),
  });

  const handleDownload = async (file: FileItem) => {
    try {
      await downloadFile({ id: file.id, name: file.name, size: file.size });
    } catch (e) {
      toast({ title: '下载失败', description: getErrorMessage(e), variant: 'destructive' });
    }
  };

  const previewUrl = (file: FileItem) =>
    `${apiBase()}/api/files/${file.id}/preview?token=${encodeURIComponent(token || '')}`;

  // 缩略图：服务端绑定 Cloudflare Images 时真正缩放，未绑定时回退原图
  const thumbnailUrl = (file: FileItem) =>
    `${apiBase()}/api/files/${file.id}/thumbnail?w=480&token=${encodeURIComponent(token || '')}`;

  const isPhoto = category === 'image';

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl lg:text-2xl font-bold flex items-center gap-2">
            <HeaderIcon className="h-5 w-5 lg:h-6 lg:w-6 text-primary" />
            {meta.title}
          </h1>
          <p className="text-muted-foreground text-sm mt-0.5">
            {query.isLoading ? '加载中…' : query.isError ? '加载失败' : `共 ${total} 个文件 · ${meta.description}`}
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={`搜索${meta.title}…`}
            className="pl-9 pr-8"
            aria-label={`搜索${meta.title}`}
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => setSearchInput('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-muted-foreground hover:text-foreground"
              aria-label="清空搜索"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {query.isLoading ? (
        <LoadingState label={`正在加载${meta.title}…`} rows={6} />
      ) : query.isError ? (
        <ErrorState
          title={`${meta.title}加载失败`}
          message={getErrorMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : items.length === 0 ? (
        <EmptyState
          title={search ? `没有匹配的${meta.title}` : meta.emptyTitle}
          description={search ? '换个关键词试试' : meta.emptyDescription}
        />
      ) : isPhoto ? (
        <div className="space-y-6">
          {photoMonths.length > 1 && (
            <div className="sticky top-0 z-10 -mx-1 flex gap-1.5 overflow-x-auto bg-background/90 px-1 py-2 backdrop-blur">
              {photoMonths.map((month) => (
                <button
                  key={month.key}
                  type="button"
                  onClick={() => document.getElementById(month.anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  className="flex-shrink-0 rounded-full border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  {month.label}
                </button>
              ))}
            </div>
          )}
          {photoGroups.map((group) => (
            <section key={group.key} id={`photo-${group.key}`} aria-label={group.label} className="space-y-2 scroll-mt-14">
              <h2 className="text-sm font-medium text-muted-foreground">
                {group.label}
                <span className="ml-1.5 text-xs">({group.items.length})</span>
              </h2>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 md:grid-cols-4 lg:grid-cols-6">
                {group.items.map((file) => (
                  <button
                    key={file.id}
                    type="button"
                    onClick={() => setPreviewFile(file)}
                    className="group relative aspect-square overflow-hidden rounded-lg bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    aria-label={`预览 ${decodeFileName(file.name)}`}
                  >
                    <img
                      src={thumbnailUrl(file)}
                      alt={decodeFileName(file.name)}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                      onError={(e) => {
                        e.currentTarget.style.opacity = '0';
                      }}
                    />
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-2 pb-1.5 pt-6 text-left text-[11px] leading-tight text-white line-clamp-2">
                      {decodeFileName(file.name)}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className="divide-y rounded-xl border bg-card">
          {items.map((file, index) => (
            <div
              key={file.id}
              className="flex items-center gap-3 p-3 sm:px-4 hover:bg-accent/50 transition-colors"
            >
              <button
                type="button"
                onClick={() => (category === 'audio' ? setPlayIndex(index) : setPreviewFile(file))}
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
                aria-label={`预览 ${decodeFileName(file.name)}`}
              >
                <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-muted">
                  <FileIcon mimeType={file.mimeType} size="sm" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{decodeFileName(file.name)}</p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {formatBytes(file.size)} · {formatDate(file.createdAt)}
                  </p>
                </div>
                {(category === 'video' || category === 'audio') && (
                  <Play className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
                )}
              </button>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 flex-shrink-0"
                title="下载"
                aria-label={`下载 ${decodeFileName(file.name)}`}
                onClick={() => void handleDownload(file)}
              >
                <Download className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>
      )}

      {category === 'audio' && playlistFile && playIndex != null && (
        <div className="sticky bottom-20 z-10 rounded-xl border bg-card/95 p-3 shadow-lg backdrop-blur lg:bottom-4">
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 flex-shrink-0"
              title="上一首"
              disabled={playIndex === 0}
              onClick={() => setPlayIndex(Math.max(0, playIndex - 1))}
            >
              <SkipBack className="h-4 w-4" />
            </Button>
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 truncate text-sm font-medium">
                <Music className="h-3.5 w-3.5 flex-shrink-0 text-primary" />
                {decodeFileName(playlistFile.name)}
              </p>
              <p className="truncate text-[11px] text-muted-foreground">
                {playIndex + 1} / {items.length} · 播完自动下一首
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 flex-shrink-0"
              title="下一首"
              disabled={playIndex + 1 >= items.length}
              onClick={playNext}
            >
              <SkipForward className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 flex-shrink-0"
              title="关闭播放器"
              onClick={() => setPlayIndex(null)}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
          <audio
            ref={playlistAudioRef}
            key={playlistFile.id}
            src={previewUrl(playlistFile)}
            controls
            autoPlay
            preload="metadata"
            className="mt-2 w-full"
            onTimeUpdate={() => savePlaylistProgress(false)}
            onPause={() => savePlaylistProgress(true)}
            onEnded={() => {
              filesApi.saveProgress(playlistFile.id, 0).catch(() => {});
              playNext();
            }}
          />
        </div>
      )}

      {items.length > 0 && (
        <div className="flex flex-col items-center gap-2">
          {query.hasNextPage ? (
            <Button
              variant="outline"
              className="w-full sm:w-auto"
              onClick={() => void query.fetchNextPage()}
              disabled={query.isFetchingNextPage}
            >
              {query.isFetchingNextPage ? '加载中…' : '加载更多'}
            </Button>
          ) : (
            <p className="text-xs text-muted-foreground">已加载全部 {total} 个文件</p>
          )}
        </div>
      )}

      {previewFile && (
        <FilePreview
          file={previewFile}
          files={items}
          token={token || ''}
          onClose={() => setPreviewFile(null)}
          onSelectFile={setPreviewFile}
          onDownload={(file) => void handleDownload(file)}
          onShare={(id) => {
            setPreviewFile(null);
            setShareFileId(id);
          }}
        />
      )}

      {shareFileId && (
        <ShareDialog
          fileId={shareFileId}
          isFolder={false}
          isPending={shareMutation.isPending}
          onConfirm={(params) => shareMutation.mutate(params)}
          onCancel={() => setShareFileId(null)}
        />
      )}
    </div>
  );
}
