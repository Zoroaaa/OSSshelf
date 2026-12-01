/**
 * NoteEditor.tsx
 * 笔记编辑器组件
 *
 * 功能:
 * - Markdown 编辑
 * - 实时预览
 * - @用户 提及
 */

import React, { useState, useEffect, useRef } from 'react';
import { Button } from '../ui/Button';
import { AppDialog } from '../ui/AppDialog';
import { SafeMarkdown } from '../ui/SafeMarkdown';

interface NoteEditorProps {
  initialContent: string;
  title: string;
  onSave: (content: string) => Promise<void>;
  onClose: () => void;
}

const NoteEditor: React.FC<NoteEditorProps> = ({ initialContent, title, onSave, onClose }) => {
  const [content, setContent] = useState(initialContent);
  const [isSaving, setIsSaving] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.focus();
    }
  }, []);

  const handleSave = async () => {
    if (!content.trim()) return;
    setIsSaving(true);
    try {
      await onSave(content);
    } finally {
      setIsSaving(false);
    }
  };

  const insertMarkdown = (prefix: string, suffix: string = prefix) => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selectedText = content.substring(start, end);
    const newText = content.substring(0, start) + prefix + selectedText + suffix + content.substring(end);

    setContent(newText);
    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(start + prefix.length, end + prefix.length);
    }, 0);
  };

  const toolbarButtons = [
    { label: 'B', title: '粗体', action: () => insertMarkdown('**') },
    { label: 'I', title: '斜体', action: () => insertMarkdown('*') },
    { label: 'S', title: '删除线', action: () => insertMarkdown('~~') },
    { label: '</>', title: '代码', action: () => insertMarkdown('`') },
    { label: '@', title: '提及用户', action: () => insertMarkdown('@', '') },
  ];

  return (
    <AppDialog
      open
      onClose={onClose}
      title={title}
      widthClass="max-w-2xl"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button onClick={handleSave} disabled={!content.trim() || isSaving}>
            {isSaving ? '保存中...' : '保存'}
          </Button>
        </>
      }
    >
        <div className="flex items-center gap-1 p-2 border-b border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800">
          {toolbarButtons.map((btn, i) => (
            <button
              key={i}
              onClick={btn.action}
              className="px-2 py-1 rounded hover:bg-gray-200 dark:hover:bg-gray-700 text-sm font-mono"
              title={btn.title}
            >
              {btn.label}
            </button>
          ))}
          <div className="flex-1" />
          <button
            onClick={() => setShowPreview(!showPreview)}
            className={`px-3 py-1 rounded text-sm ${
              showPreview ? 'bg-blue-500 text-white' : 'hover:bg-gray-200 dark:hover:bg-gray-700'
            }`}
          >
            {showPreview ? '编辑' : '预览'}
          </button>
        </div>

        <div className="pt-3">
          {showPreview ? (
            <div className="max-h-[50vh] overflow-y-auto">
              <SafeMarkdown content={content} />
            </div>
          ) : (
            <textarea
              ref={textareaRef}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              className="w-full min-h-[300px] p-2 border border-gray-200 dark:border-gray-700 rounded-lg resize-none focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-gray-800"
              placeholder="输入笔记内容...&#10;&#10;支持 Markdown 格式:&#10;**粗体** *斜体* ~~删除线~~ `代码`&#10;@user@example.com 提及用户"
            />
          )}
        </div>
    </AppDialog>
  );
};

export default NoteEditor;
