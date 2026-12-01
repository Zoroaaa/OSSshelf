/**
 * PreviewSidebar.tsx — 文件预览右侧面板
 *
 * 统一承载 AI 摘要 / 评论 / 笔记，替代原先散落在预览各处的浮层入口。
 * 桌面端由 FilePreview 以固定宽度展示；移动端作为覆盖层铺满预览区。
 */
import { useState } from 'react';
import { MessageSquare, Sparkles, StickyNote, X } from 'lucide-react';
import type { FileItem } from '@osshelf/shared';
import { cn } from '@/utils';
import { AISummaryCard, ImageTagsDisplay } from '@/components/ai';
import { FileComments } from './FileComments';
import { NotePanel } from '@/components/notes';

type PreviewTab = 'ai' | 'comments' | 'notes';

const TABS: Array<{ key: PreviewTab; label: string; icon: typeof Sparkles }> = [
  { key: 'ai', label: 'AI 摘要', icon: Sparkles },
  { key: 'comments', label: '评论', icon: MessageSquare },
  { key: 'notes', label: '笔记', icon: StickyNote },
];

interface PreviewSidebarProps {
  file: FileItem;
  /** 文件所有者才可新建笔记 */
  isOwner: boolean;
  aiSummary: string | null;
  aiSummaryAt: string | null;
  aiTags: string[];
  canGenerateSummary: boolean;
  onGenerateSummary: () => void;
  onGenerateTags: () => void;
  isGeneratingSummary: boolean;
  isGeneratingTags: boolean;
  onClose: () => void;
}

export function PreviewSidebar({
  file,
  isOwner,
  aiSummary,
  aiSummaryAt,
  aiTags,
  canGenerateSummary,
  onGenerateSummary,
  onGenerateTags,
  isGeneratingSummary,
  isGeneratingTags,
  onClose,
}: PreviewSidebarProps) {
  const [activeTab, setActiveTab] = useState<PreviewTab>('ai');
  const isImage = file.mimeType?.startsWith('image/');

  return (
    <div className="flex flex-col h-full w-full min-h-0 bg-card">
      <div className="flex items-center border-b flex-shrink-0">
        <div className="flex flex-1 min-w-0" role="tablist" aria-label="文件预览侧边栏">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.key)}
                className={cn(
                  'flex-1 flex items-center justify-center gap-1.5 px-2 py-2.5 text-xs font-medium border-b-2 transition-colors touch-target-sm',
                  active
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭侧边栏"
          className="m-1 p-1.5 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground touch-target-sm flex items-center justify-center"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 min-h-0 flex flex-col">
        {activeTab === 'notes' ? (
          <NotePanel fileId={file.id} canCreate={isOwner} />
        ) : (
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {activeTab === 'ai' ? (
              <>
                <AISummaryCard
                  summary={aiSummary}
                  summaryAt={aiSummaryAt}
                  onGenerate={onGenerateSummary}
                  isGenerating={isGeneratingSummary}
                  showGenerateButton={canGenerateSummary}
                  emptyText={canGenerateSummary ? '暂无摘要，点击生成' : '暂无可用的 AI 摘要'}
                />
                {isImage && (
                  <ImageTagsDisplay
                    tags={aiTags}
                    onGenerate={onGenerateTags}
                    isGenerating={isGeneratingTags}
                    showGenerateButton
                  />
                )}
              </>
            ) : (
              <FileComments fileId={file.id} hideHeader />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
