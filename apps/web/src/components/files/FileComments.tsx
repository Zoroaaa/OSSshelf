/**
 * FileComments.tsx — 文件评论/批注
 *
 * 复用 /api/comments；权限由后端 checkFilePermission 判定。
 * showModeration=false 用于分享页：只允许回复，不允许标记解决/删除（匿名或只读访客）。
 */
import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { commentsApi, type FileComment } from '@/services/api';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/useToast';
import { formatDate, getErrorMessage } from '@/utils';
import { CheckCircle2, CornerDownRight, MessageSquare, Trash2 } from 'lucide-react';

interface FileCommentsProps {
  fileId: string;
  showModeration?: boolean;
  /** 嵌入侧边栏 tab 时隐藏自带标题，避免与 tab 文案重复 */
  hideHeader?: boolean;
}

export function FileComments({ fileId, showModeration = true, hideHeader = false }: FileCommentsProps) {
  const { toast } = useToast();
  const [body, setBody] = useState('');
  const [replyTo, setReplyTo] = useState<FileComment | null>(null);

  const {
    data: comments,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['file-comments', fileId],
    queryFn: async () => (await commentsApi.list(fileId)).data.data ?? [],
  });

  const createMutation = useMutation({
    mutationFn: () => commentsApi.create({ fileId, body: body.trim(), parentId: replyTo?.id }),
    onSuccess: () => {
      setBody('');
      setReplyTo(null);
      refetch();
    },
    onError: (error) =>
      toast({ title: '评论失败', description: getErrorMessage(error), variant: 'destructive' }),
  });

  const resolveMutation = useMutation({
    mutationFn: (comment: FileComment) => commentsApi.resolve(comment.id, !comment.resolvedAt),
    onSuccess: () => refetch(),
    onError: (error) => toast({ title: '操作失败', description: getErrorMessage(error), variant: 'destructive' }),
  });

  const deleteMutation = useMutation({
    mutationFn: (commentId: string) => commentsApi.remove(commentId),
    onSuccess: () => refetch(),
    onError: (error) => toast({ title: '删除失败', description: getErrorMessage(error), variant: 'destructive' }),
  });

  const list = comments ?? [];

  return (
    <section>
      {!hideHeader && (
        <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
          <MessageSquare className="h-4 w-4" />
          评论
        </h3>
      )}
      <div className="space-y-3 text-sm bg-muted/30 rounded-lg p-3">
        {replyTo && (
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>回复 {replyTo.authorName || replyTo.authorEmail}</span>
            <button className="hover:text-foreground" onClick={() => setReplyTo(null)}>
              取消
            </button>
          </div>
        )}
        <textarea
          className="w-full min-h-[72px] rounded-lg border bg-background px-3 py-2 text-sm resize-y"
          placeholder="写下评论或批注…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          maxLength={4000}
        />
        <div className="flex justify-end">
          <Button
            size="sm"
            onClick={() => createMutation.mutate()}
            disabled={createMutation.isPending || !body.trim()}
          >
            {createMutation.isPending ? '发送中…' : '发表评论'}
          </Button>
        </div>

        {isLoading ? (
          <p className="text-xs text-muted-foreground py-2">加载中…</p>
        ) : isError ? (
          <p className="text-xs text-muted-foreground py-2">{getErrorMessage(error, '评论加载失败')}</p>
        ) : list.length === 0 ? (
          <p className="text-xs text-muted-foreground py-2">暂无评论</p>
        ) : (
          <div className="space-y-2">
            {list.map((comment) => (
              <div
                key={comment.id}
                className={`rounded-lg bg-background/60 p-2.5 ${comment.parentId ? 'ml-5 border-l-2 border-primary/20' : ''}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium truncate">
                    {comment.authorName || comment.authorEmail}
                  </span>
                  <span className="text-[11px] text-muted-foreground flex-shrink-0">
                    {formatDate(comment.createdAt)}
                  </span>
                </div>
                <p className={`text-xs mt-1 whitespace-pre-wrap ${comment.resolvedAt ? 'line-through opacity-60' : ''}`}>
                  {comment.body}
                </p>
                <div className="flex items-center gap-3 mt-2 text-[11px] text-muted-foreground">
                  {!comment.parentId && (
                    <button className="flex items-center gap-1 hover:text-foreground" onClick={() => setReplyTo(comment)}>
                      <CornerDownRight className="h-3 w-3" />
                      回复
                    </button>
                  )}
                  {showModeration && (
                    <>
                      <button
                        className="flex items-center gap-1 hover:text-foreground"
                        onClick={() => resolveMutation.mutate(comment)}
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        {comment.resolvedAt ? '取消解决' : '标记解决'}
                      </button>
                      <button
                        className="flex items-center gap-1 hover:text-destructive"
                        onClick={() => deleteMutation.mutate(comment.id)}
                      >
                        <Trash2 className="h-3 w-3" />
                        删除
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
