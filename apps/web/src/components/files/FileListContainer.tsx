/**
 * FileListContainer.tsx
 * 文件列表容器组件
 *
 * 功能:
 * - 根据视图模式渲染不同的列表组件
 * - 列表模式下超过阈值启用窗口虚拟滚动（分页 100 条时避免整表重绘）
 * - 处理空状态和加载状态
 * - 统一处理右键菜单
 */

import { useEffect, useRef, useState } from 'react';
import { useWindowVirtualizer } from '@tanstack/react-virtual';
import type { FileItem } from '@osshelf/shared';
import type { ViewMode } from '@/stores/files';
import { ListItem } from './items';
import { GridItem } from './items';
import { decodeFileName } from '@/utils';
import { confirmAction } from '@/components/ui/useConfirm';

// 低于该数量直接整表渲染：虚拟化收益不足以抵消 offsetTop 测量与布局开销。
const VIRTUALIZE_THRESHOLD = 60;
const LIST_ROW_ESTIMATE = 64;

interface FileListContainerProps {
  viewMode: ViewMode;
  displayFiles: FileItem[];
  isLoading: boolean;
  searchQuery: string;
  selectedFiles: string[];
  fileTagsMap: Record<string, any[]>;
  token: string;
  onFileClick: (file: FileItem) => void;
  onToggleSelect: (id: string, file?: FileItem) => void;
  onDownload: (file: FileItem) => void;
  onShare: (id: string) => void;
  onDelete: (file: FileItem) => void;
  onRename: (file: FileItem) => void;
  onPreview: (file: FileItem) => void;
  onMove: (file: FileItem) => void;
  onContextMenu: (e: React.MouseEvent, file?: FileItem) => void;
  onTagClick: (tagName: string) => void;
  onUploadLink?: (file: FileItem) => void;
  onDirectLink?: (file: FileItem) => void;
  onVersionHistory?: (file: FileItem) => void;
}

export function FileListContainer({
  viewMode,
  displayFiles,
  isLoading,
  searchQuery,
  selectedFiles,
  fileTagsMap,
  token,
  onFileClick,
  onToggleSelect,
  onDownload,
  onShare,
  onDelete,
  onRename,
  onPreview,
  onMove,
  onContextMenu,
  onTagClick,
  onUploadLink,
  onDirectLink,
  onVersionHistory,
}: FileListContainerProps) {
  // C-10 修复：单文件删除确认统一走全局确认服务，替换原生 confirm
  const handleDeleteWithConfirm = async (file: FileItem) => {
    const ok = await confirmAction({
      title: '移入回收站',
      description: `将「${decodeFileName(file.name)}」移入回收站？`,
      level: 'warn',
      confirmText: '移入回收站',
    });
    if (ok) onDelete(file);
  };

  const shouldVirtualize = viewMode === 'list' && displayFiles.length > VIRTUALIZE_THRESHOLD;
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

  // 窗口滚动容器下，虚拟列表需要知道自身在文档中的起始偏移，否则滚动位置会整体错位。
  useEffect(() => {
    if (shouldVirtualize && listRef.current) {
      setScrollMargin(listRef.current.offsetTop);
    }
  }, [shouldVirtualize, displayFiles.length]);

  const virtualizer = useWindowVirtualizer({
    count: shouldVirtualize ? displayFiles.length : 0,
    // 非虚拟化时不启动：避免在 jsdom/无滚动环境里调用 window.scrollTo 产生噪音
    enabled: shouldVirtualize,
    estimateSize: () => LIST_ROW_ESTIMATE,
    overscan: 8,
    scrollMargin,
  });

  if (isLoading) {
    return <div className="text-center py-16 text-muted-foreground">加载中...</div>;
  }

  if (displayFiles.length === 0) {
    return (
      <div className="text-center py-16 text-muted-foreground space-y-2" onContextMenu={(e) => onContextMenu(e)}>
        <div className="text-6xl opacity-20">📂</div>
        <p className="font-medium">{searchQuery ? `没有找到 "${searchQuery}"` : '暂无文件'}</p>
        <p className="text-sm">{searchQuery ? '换个关键词试试' : '拖放文件或整个文件夹到这里上传'}</p>
      </div>
    );
  }

  const renderItem = (file: FileItem) => (
    <ListItem
      key={file.id}
      file={file}
      token={token}
      isSelected={selectedFiles.includes(file.id)}
      tags={fileTagsMap[file.id]}
      onClick={onFileClick}
      onToggleSelect={onToggleSelect}
      onDownload={onDownload}
      onShare={onShare}
      onDelete={handleDeleteWithConfirm}
      onRename={onRename}
      onPreview={onPreview}
      onMove={onMove}
      onContextMenu={onContextMenu}
      onTagClick={onTagClick}
      onUploadLink={onUploadLink}
      onDirectLink={onDirectLink}
      onVersionHistory={onVersionHistory}
    />
  );

  if (viewMode === 'list') {
    if (!shouldVirtualize) {
      return (
        <div className="bg-card border rounded-xl overflow-hidden divide-y" onContextMenu={(e) => onContextMenu(e)}>
          {displayFiles.map(renderItem)}
        </div>
      );
    }

    return (
      <div ref={listRef} className="bg-card border rounded-xl overflow-hidden" onContextMenu={(e) => onContextMenu(e)}>
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const file = displayFiles[virtualRow.index];
            if (!file) return null;
            return (
              <div
                key={virtualRow.key}
                data-index={virtualRow.index}
                ref={virtualizer.measureElement}
                className="border-b last:border-b-0"
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  transform: `translateY(${virtualRow.start - scrollMargin}px)`,
                }}
              >
                {renderItem(file)}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="file-grid" onContextMenu={(e) => onContextMenu(e)}>
      {displayFiles.map((file) => (
        <GridItem
          key={file.id}
          file={file}
          token={token}
          isSelected={selectedFiles.includes(file.id)}
          tags={fileTagsMap[file.id]}
          onClick={onFileClick}
          onToggleSelect={onToggleSelect}
          onDownload={onDownload}
          onShare={onShare}
          onDelete={handleDeleteWithConfirm}
          onRename={onRename}
          onPreview={onPreview}
          onMove={onMove}
          onContextMenu={onContextMenu}
          onTagClick={onTagClick}
          onUploadLink={onUploadLink}
          onDirectLink={onDirectLink}
          onVersionHistory={onVersionHistory}
        />
      ))}
    </div>
  );
}
