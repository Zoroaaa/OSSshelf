/**
 * NotePanel.tsx
 * 文件笔记面板（嵌入预览侧边栏）
 *
 * 约束:
 * - 仅文件所有者可创建顶层笔记，其他用户只能回复（后端 noteService 同步校验）
 * - 编辑/删除/置顶仍只允许笔记作者本人操作
 */

import React, { useState, useEffect, useCallback } from 'react';
import { Button } from '../ui/Button';
import { useToast } from '../ui/useToast';
import { ErrorState } from '../ui/AsyncState';
import { confirmAction } from '../ui/useConfirm';
import NoteEditor from './NoteEditor';
import NoteCard from './NoteCard';
import { notesApi, type FileNote } from '@/services/api';
import { useAuthStore } from '@/stores/auth';

interface NotePanelProps {
  fileId: string;
  /** 是否为文件所有者：决定能否创建顶层笔记 */
  canCreate: boolean;
}

const NotePanel: React.FC<NotePanelProps> = ({ fileId, canCreate }) => {
  const [notes, setNotes] = useState<FileNote[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  // E-08：单独记录加载失败，避免把失败伪装成「暂无笔记」
  const [error, setError] = useState<string | null>(null);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<FileNote | null>(null);
  const [replyTo, setReplyTo] = useState<FileNote | null>(null);
  const { toast } = useToast();
  const { user } = useAuthStore();
  const currentUserId = user?.id;

  const fetchNotes = useCallback(async () => {
    if (!fileId) return;
    setIsLoading(true);
    setError(null);
    try {
      const res = await notesApi.list(fileId, 1, 50);
      if (res.data.success && res.data.data) {
        setNotes(res.data.data.notes);
      }
    } catch (err) {
      console.error('Failed to fetch notes:', err);
      // E-08：记录错误态供 UI 显示重试入口
      setError('加载笔记失败，请稍后重试');
      toast({ title: '加载笔记失败', variant: 'destructive' });
    } finally {
      setIsLoading(false);
    }
  }, [fileId, toast]);

  useEffect(() => {
    fetchNotes();
  }, [fetchNotes]);

  const handleCreateNote = () => {
    setEditingNote(null);
    setReplyTo(null);
    setIsEditorOpen(true);
  };

  const handleEditNote = (note: FileNote) => {
    setEditingNote(note);
    setReplyTo(null);
    setIsEditorOpen(true);
  };

  const handleReplyNote = (note: FileNote) => {
    setEditingNote(null);
    setReplyTo(note);
    setIsEditorOpen(true);
  };

  const handleDeleteNote = async (noteId: string) => {
    const ok = await confirmAction({
      title: '删除笔记',
      description: '确定要删除这条笔记吗？此操作不可恢复。',
      level: 'danger',
      confirmText: '删除',
    });
    if (!ok) return;

    try {
      const res = await notesApi.delete(fileId, noteId);
      if (res.data.success) {
        toast({ title: '笔记已删除' });
        fetchNotes();
      }
    } catch (error) {
      console.error('Failed to delete note:', error);
      toast({ title: '删除失败', variant: 'destructive' });
    }
  };

  const handleTogglePin = async (noteId: string) => {
    try {
      const res = await notesApi.pin(fileId, noteId);
      if (res.data.success && res.data.data) {
        toast({ title: res.data.data.message });
        fetchNotes();
      }
    } catch (error) {
      console.error('Failed to toggle pin:', error);
      toast({ title: '操作失败', variant: 'destructive' });
    }
  };

  const handleDeleteReply = async (replyId: string) => {
    try {
      const res = await notesApi.delete(fileId, replyId);
      if (res.data.success) {
        toast({ title: '回复已删除' });
        fetchNotes();
      }
    } catch (error) {
      console.error('Failed to delete reply:', error);
      toast({ title: '删除失败', variant: 'destructive' });
    }
  };

  const handleEditorSave = async (content: string) => {
    try {
      if (editingNote) {
        const res = await notesApi.update(fileId, editingNote.id, content);
        if (res.data.success) {
          toast({ title: '笔记已更新' });
          setIsEditorOpen(false);
          setEditingNote(null);
          setReplyTo(null);
          fetchNotes();
        }
      } else {
        const res = await notesApi.create(fileId, content, replyTo?.id);
        if (res.data.success) {
          toast({ title: '笔记已创建' });
          setIsEditorOpen(false);
          setEditingNote(null);
          setReplyTo(null);
          fetchNotes();
        }
      }
    } catch (error) {
      console.error('Failed to save note:', error);
      toast({ title: '保存失败', variant: 'destructive' });
    }
  };

  const pinnedNotes = notes.filter((n) => n.isPinned && !n.parentId);
  const regularNotes = notes.filter((n) => !n.isPinned && !n.parentId);
  const replyMap = new Map<string, FileNote[]>();
  notes.forEach((n) => {
    if (n.parentId) {
      const replies = replyMap.get(n.parentId) || [];
      replies.push(n);
      replyMap.set(n.parentId, replies);
    }
  });

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center justify-between px-4 py-3 border-b border-border flex-shrink-0">
        <h2 className="text-sm font-semibold">笔记</h2>
        {canCreate && (
          <Button size="sm" onClick={handleCreateNote}>
            新建笔记
          </Button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {isLoading ? (
          <div className="flex items-center justify-center py-8">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
          </div>
        ) : error ? (
          // E-08：失败态独立呈现并提供重试，与「暂无笔记」空态明确区分
          <ErrorState title="加载笔记失败" message={error} onRetry={fetchNotes} />
        ) : notes.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground">
            <p>暂无笔记</p>
            <p className="text-sm mt-1">{canCreate ? '点击「新建笔记」添加第一条笔记' : '文件所有者创建笔记后，你可以在这里回复'}</p>
          </div>
        ) : (
          <>
            {pinnedNotes.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-sm font-medium text-muted-foreground flex items-center gap-1">置顶</h3>
                {pinnedNotes.map((note) => (
                  <NoteCard
                    key={note.id}
                    note={note}
                    replies={replyMap.get(note.id)}
                    onEdit={() => handleEditNote(note)}
                    onDelete={() => handleDeleteNote(note.id)}
                    onReply={() => handleReplyNote(note)}
                    onTogglePin={() => handleTogglePin(note.id)}
                    onDeleteReply={handleDeleteReply}
                    currentUserId={currentUserId}
                    canManage={note.userId === currentUserId}
                  />
                ))}
              </div>
            )}

            {regularNotes.length > 0 && (
              <div className="space-y-3">
                {pinnedNotes.length > 0 && <h3 className="text-sm font-medium text-muted-foreground">其他笔记</h3>}
                {regularNotes.map((note) => (
                  <NoteCard
                    key={note.id}
                    note={note}
                    replies={replyMap.get(note.id)}
                    onEdit={() => handleEditNote(note)}
                    onDelete={() => handleDeleteNote(note.id)}
                    onReply={() => handleReplyNote(note)}
                    onTogglePin={() => handleTogglePin(note.id)}
                    onDeleteReply={handleDeleteReply}
                    currentUserId={currentUserId}
                    canManage={note.userId === currentUserId}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {isEditorOpen && (
        <NoteEditor
          initialContent={editingNote?.content || ''}
          title={editingNote ? '编辑笔记' : replyTo ? '回复笔记' : '新建笔记'}
          onSave={handleEditorSave}
          onClose={() => {
            setIsEditorOpen(false);
            setEditingNote(null);
            setReplyTo(null);
          }}
        />
      )}
    </div>
  );
};

export default NotePanel;
