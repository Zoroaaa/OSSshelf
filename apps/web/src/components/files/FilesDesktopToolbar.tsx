/**
 * FilesDesktopToolbar.tsx
 * 文件页桌面端工具条（搜索 / 高级搜索 / 排序 / 视图切换 / 上传入口）
 *
 * 约束：
 * - 仅在 lg 及以上显示；移动端工具条见 MobileFilesToolbar，两者断点必须一致，
 *   否则 768–1023px 会出现两套工具条。
 * - 隐藏的 file input 由本组件承载，ref 仍由页面传入，供移动端与快捷键点击。
 */

import { FolderInput, FolderPlus, Search, SlidersHorizontal, RefreshCw, History } from 'lucide-react';
import { FilePlus, X, Upload, CheckSquare, Tag, SortAsc, SortDesc, Grid, List, Sparkles, MessageSquare, Wand2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { cn } from '@/utils';
import type { ViewMode, SortField, SortOrder } from '@/stores/files';
import type { AdvancedSearchCondition } from '@/types/files';
import type { useFileSearch } from '@/hooks/useFileSearch';
import type { useFilesPageState } from '@/hooks/useFilesPageState';

interface FilesDesktopToolbarProps {
  search: ReturnType<typeof useFileSearch>;
  pageState: ReturnType<typeof useFilesPageState>;
  showSearchHistory: boolean;
  setShowSearchHistory: (show: boolean) => void;
  searchHistoryData: { id: string; query: string }[];
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  sortBy: SortField;
  sortOrder: SortOrder;
  onSort: (field: SortField) => void;
  folderId: string | undefined;
  canWrite: boolean;
  displayFileCount: number;
  onSelectAll: () => void;
  onRefetch: () => void;
  onUploadFiles: (files: File[]) => void;
  onUploadFolder: (files: FileList) => void;
  onNavigateAiChat: () => void;
  onAiOrganize?: () => void;
  onClearHistory: () => void;
  onDeleteHistoryItem: (id: string) => void;
}

const viewModes: { mode: ViewMode; icon: typeof List; label: string }[] = [
  { mode: 'list', icon: List, label: '列表' },
  { mode: 'grid', icon: Grid, label: '网格' },
];

export function FilesDesktopToolbar({
  search,
  pageState,
  showSearchHistory,
  setShowSearchHistory,
  searchHistoryData,
  viewMode,
  onViewModeChange,
  sortBy,
  sortOrder,
  onSort,
  folderId,
  canWrite,
  displayFileCount,
  onSelectAll,
  onRefetch,
  onUploadFiles,
  onUploadFolder,
  onNavigateAiChat,
  onAiOrganize,
  onClearHistory,
  onDeleteHistoryItem,
}: FilesDesktopToolbarProps) {
  const {
    searchInput,
    setSearchInput,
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
    handleSearchInput,
    handleSuggestionClick,
    clearTagSearch,
    semanticSearch,
    setSemanticSearch,
    ftsSearch,
    setFtsSearch,
    aiConfigured,
  } = search;
  const { searchInputRef, fileInputRef, folderInputRef } = pageState;

  const resetSearch = () => {
    setSearchInput('');
    setSearchQuery('');
    setTagSearchQuery(null);
    setShowSuggestions(false);
    setShowSearchHistory(false);
  };

  return (
    <div className="hidden lg:flex items-center gap-2 flex-wrap">
      <div className="relative">
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
        <input
          ref={searchInputRef}
          className={cn(
            'pl-8 pr-16 h-9 w-40 sm:w-52 rounded-md border bg-background text-sm outline-none focus:ring-2 focus:ring-ring',
            tagSearchQuery && 'border-primary ring-2 ring-primary/20'
          )}
          placeholder={tagSearchQuery ? `标签: ${tagSearchQuery}` : '搜索文件...'}
          value={searchInput}
          onChange={(e) => handleSearchInput(e.target.value)}
          onBlur={() =>
            setTimeout(() => {
              setShowSuggestions(false);
              setShowSearchHistory(false);
            }, 200)
          }
          onFocus={() => {
            if (searchInput.length >= 2 && searchSuggestions.length > 0) {
              setShowSuggestions(true);
            } else if (searchInput.length === 0) {
              setShowSearchHistory(true);
            }
          }}
        />
        {(searchInput || tagSearchQuery) && (
          <button
            className="absolute right-9 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            onClick={resetSearch}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          className={cn(
            'absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded transition-colors',
            showAdvancedSearch ? 'text-primary bg-primary/10' : 'text-muted-foreground hover:text-foreground'
          )}
          onClick={() => setShowAdvancedSearch(!showAdvancedSearch)}
          title="高级搜索"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
        </button>
        {/* 自动补全建议 */}
        {showSuggestions && searchSuggestions.length > 0 && (
          <div className="absolute top-full left-0 right-0 mt-1 bg-card border rounded-md shadow-lg z-overlay max-h-48 overflow-auto">
            {searchSuggestions.map((suggestion, idx) => (
              <button
                key={idx}
                className="w-full px-3 py-2 text-left text-sm hover:bg-muted/50 transition-colors"
                onMouseDown={() => handleSuggestionClick(suggestion)}
              >
                {suggestion}
              </button>
            ))}
          </div>
        )}
        {/* 搜索历史下拉（仅输入框为空时显示） */}
        {showSearchHistory && !showSuggestions && searchInput.length === 0 && (
          <div className="absolute top-full left-0 right-0 mt-1 bg-card border rounded-md shadow-lg z-overlay max-h-56 overflow-auto">
            <div className="flex items-center justify-between px-3 py-1.5 border-b">
              <span className="text-xs text-muted-foreground flex items-center gap-1">
                <History className="h-3 w-3" />
                搜索历史
              </span>
              <button
                className="text-xs text-muted-foreground hover:text-destructive transition-colors"
                onMouseDown={onClearHistory}
              >
                清空
              </button>
            </div>
            {searchHistoryData.map((item) => (
              <div key={item.id} className="flex items-center group hover:bg-muted/50 transition-colors">
                <button
                  className="flex-1 px-3 py-2 text-left text-sm"
                  onMouseDown={() => {
                    handleSuggestionClick(item.query);
                    setShowSearchHistory(false);
                  }}
                >
                  {item.query}
                </button>
                <button
                  className="px-2 py-2 opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-destructive transition-all touch-visible"
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    onDeleteHistoryItem(item.id);
                  }}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {aiConfigured && (
        <Button
          variant={semanticSearch ? 'default' : 'outline'}
          size="sm"
          onClick={() => setSemanticSearch(!semanticSearch)}
          title={semanticSearch ? '语义搜索已开启' : '开启语义搜索'}
        >
          <Sparkles className="h-3.5 w-3.5 mr-1" />
          {semanticSearch ? '语义' : '关键词'}
        </Button>
      )}

      <Button
        variant={ftsSearch ? 'default' : 'outline'}
        size="sm"
        onClick={() => setFtsSearch(!ftsSearch)}
        title={ftsSearch ? 'FTS5全文搜索已开启' : '开启FTS5全文搜索'}
      >
        <Search className="h-3.5 w-3.5 mr-1" />
        {ftsSearch ? 'FTS5' : '普通'}
      </Button>

      {showAdvancedSearch && (
        <div className="flex items-center gap-2 p-2 bg-muted/30 border rounded-md">
          <select
            className="h-7 px-2 text-xs border rounded bg-background"
            value={advancedLogic}
            onChange={(e) => setAdvancedLogic(e.target.value as 'and' | 'or')}
          >
            <option value="and">且</option>
            <option value="or">或</option>
          </select>
          <button
            className="h-7 px-2 text-xs border rounded bg-background hover:bg-muted/50"
            onClick={() => {
              setAdvancedConditions([...advancedConditions, { field: 'name', operator: 'contains', value: '' }]);
            }}
          >
            + 添加条件
          </button>
          {advancedConditions.length > 0 && (
            <button
              className="h-7 px-2 text-xs border rounded bg-background hover:bg-muted/50"
              onClick={() => setAdvancedConditions([])}
            >
              清除
            </button>
          )}
        </div>
      )}

      {advancedConditions.map((condition, idx) => (
        <div key={idx} className="flex items-center gap-1 p-1.5 bg-muted/20 border rounded text-xs">
          <select
            className="h-6 px-1.5 border rounded bg-background"
            value={condition.field}
            onChange={(e) => {
              const newConditions = [...advancedConditions];
              newConditions[idx] = { ...condition, field: e.target.value as AdvancedSearchCondition['field'] };
              setAdvancedConditions(newConditions);
            }}
          >
            <option value="name">文件名</option>
            <option value="mimeType">类型</option>
            <option value="size">大小</option>
            <option value="createdAt">创建时间</option>
            <option value="updatedAt">修改时间</option>
            <option value="tags">标签</option>
          </select>
          <select
            className="h-6 px-1.5 border rounded bg-background"
            value={condition.operator}
            onChange={(e) => {
              const newConditions = [...advancedConditions];
              newConditions[idx] = { ...condition, operator: e.target.value as AdvancedSearchCondition['operator'] };
              setAdvancedConditions(newConditions);
            }}
          >
            <option value="contains">包含</option>
            <option value="equals">等于</option>
            <option value="startsWith">开头是</option>
            <option value="endsWith">结尾是</option>
            {condition.field === 'size' && (
              <>
                <option value="gt">大于</option>
                <option value="lt">小于</option>
              </>
            )}
          </select>
          <input
            className="h-6 w-24 px-1.5 border rounded bg-background"
            value={condition.value as string}
            onChange={(e) => {
              const newConditions = [...advancedConditions];
              newConditions[idx] = { ...condition, value: e.target.value };
              setAdvancedConditions(newConditions);
            }}
            placeholder="输入值..."
          />
          <button
            className="h-6 w-6 flex items-center justify-center hover:bg-muted/50 rounded"
            onClick={() => {
              setAdvancedConditions(advancedConditions.filter((_, i) => i !== idx));
            }}
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ))}

      {tagSearchQuery && (
        <div className="flex items-center gap-1.5 px-2.5 py-1 bg-primary/10 border border-primary/20 rounded-md text-sm">
          <Tag className="h-3.5 w-3.5 text-primary" />
          <span className="text-primary font-medium">{tagSearchQuery}</span>
          <button onClick={clearTagSearch} className="ml-1 hover:bg-primary/20 rounded p-0.5">
            <X className="h-3 w-3 text-primary" />
          </button>
        </div>
      )}

      <Button variant="outline" size="sm" onClick={() => onSort('name')} className="hidden sm:flex gap-1">
        名称{' '}
        {sortBy === 'name' && (
          <>{sortOrder === 'asc' ? <SortAsc className="h-3.5 w-3.5" /> : <SortDesc className="h-3.5 w-3.5" />}</>
        )}
      </Button>
      <Button variant="outline" size="sm" onClick={() => onSort('size')} className="hidden sm:flex gap-1">
        大小{' '}
        {sortBy === 'size' && (
          <>{sortOrder === 'asc' ? <SortAsc className="h-3.5 w-3.5" /> : <SortDesc className="h-3.5 w-3.5" />}</>
        )}
      </Button>

      <div className="flex border rounded-md overflow-hidden">
        {viewModes.map(({ mode, icon: Icon, label }) => (
          <Button
            key={mode}
            variant="ghost"
            size="icon"
            className={cn('rounded-none h-9 w-9', viewMode === mode && 'bg-accent')}
            onClick={() => onViewModeChange(mode)}
            title={label}
          >
            <Icon className="h-4 w-4" />
          </Button>
        ))}
      </div>

      <Button variant="outline" size="sm" onClick={onSelectAll} disabled={displayFileCount === 0}>
        <CheckSquare className="h-4 w-4 mr-1.5" />
        全选
      </Button>

      <Button variant="outline" size="sm" onClick={onRefetch} title="刷新当前目录">
        <RefreshCw className="h-4 w-4" />
      </Button>

      <Button variant="outline" size="sm" onClick={pageState.openNewFileDialog} className="hidden sm:flex">
        <FilePlus className="h-4 w-4 mr-1.5" />
        新建文件
      </Button>

      <Button variant="outline" size="sm" onClick={pageState.openNewFolderDialog} className="hidden sm:flex">
        <FolderPlus className="h-4 w-4 mr-1.5" />
        新建文件夹
      </Button>

      {onAiOrganize && (
        <Button
          variant="outline"
          size="sm"
          onClick={onAiOrganize}
          className="hidden sm:flex"
          title="AI 整理当前文件夹：先生成预览，确认后移动，可撤销"
        >
          <Wand2 className="h-4 w-4 mr-1.5" />
          AI 整理
        </Button>
      )}

      {aiConfigured && folderId && (
        <Button
          variant="outline"
          size="sm"
          onClick={onNavigateAiChat}
          className="hidden sm:flex"
          title="对此文件夹提问，AI 将优先在此目录内搜索和操作"
        >
          <MessageSquare className="h-4 w-4 mr-1.5" />
          AI 提问
        </Button>
      )}

      <label className="inline-flex">
        <Button variant="outline" size="sm" asChild disabled={!!folderId && !canWrite}>
          <span>
            <Upload className="h-4 w-4 mr-1.5" />
            上传文件
          </span>
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          multiple
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = '';
            onUploadFiles(files);
          }}
        />
      </label>

      <label className="inline-flex">
        <Button variant="outline" size="sm" asChild disabled={!!folderId && !canWrite}>
          <span>
            <FolderInput className="h-4 w-4 mr-1.5" />
            上传文件夹
          </span>
        </Button>
        <input
          ref={folderInputRef}
          type="file"
          className="hidden"
          webkitdirectory=""
          directory=""
          multiple
          onChange={(e) => {
            const files = e.target.files;
            if (files && files.length > 0) onUploadFolder(files);
            e.target.value = '';
          }}
        />
      </label>
    </div>
  );
}
