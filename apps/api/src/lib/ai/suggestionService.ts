/**
 * suggestionService.ts — 可执行 AI 建议
 *
 * 约束：
 * - 建议全部由真实数据聚合得出（不做 LLM 编故事），每条都带可被 AgentToolExecutor 执行的工具调用；
 * - 只读建议可直接执行，写/破坏性建议必须由调用方显式 confirm；
 * - 本模块不直接改文件，执行统一走 `agentTools` 的既有执行器，保证权限、审计与软删语义一致。
 */

import { and, count, desc, eq, gte, isNotNull, isNull, like, lt, lte, or, sql, inArray } from 'drizzle-orm';
import { getDb, files, shares, filePermissions, notifications } from '../../db';
import { getTrashRetentionDays } from '../../types/env';
import type { Env } from '../../types/env';

export type SuggestionCategory = 'metadata' | 'index' | 'storage' | 'security' | 'trash' | 'notification';
export type SuggestionSeverity = 'info' | 'warning' | 'critical';

export interface SuggestionActionItem {
  label: string;
  args: Record<string, unknown>;
}

export interface SuggestionAction {
  id: string;
  label: string;
  toolName: string;
  /** 每次工具调用对应一个 item；执行端按顺序调用 */
  items: SuggestionActionItem[];
  destructive: boolean;
  estimatedAiCalls: number;
}

export interface SuggestionTarget {
  id: string;
  label: string;
}

export interface AiSuggestion {
  id: string;
  category: SuggestionCategory;
  severity: SuggestionSeverity;
  title: string;
  description: string;
  reason: string;
  count: number;
  targets: SuggestionTarget[];
  actions: SuggestionAction[];
}

export interface SuggestionReport {
  generatedAt: string;
  counts: { total: number; warning: number; critical: number };
  suggestions: AiSuggestion[];
}

export interface ApplyResultItem {
  toolName: string;
  label: string;
  ok: boolean;
  result: unknown;
}

export interface ApplyResult {
  successCount: number;
  failCount: number;
  results: ApplyResultItem[];
}

const PREVIEW_TARGET_LIMIT = 20;
const PREVIEW_ACTION_LIMIT = 50;
const LARGE_FILE_BYTES = 100 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 只允许建议面板发起的工具；避免把任意工具暴露成 HTTP 入口 */
export const APPLY_ALLOWED_TOOLS = new Set([
  'search_duplicates',
  'get_large_files',
  'list_trash',
  'list_notifications',
  'list_file_comments',
  'list_teams',
  'get_team_details',
  'trigger_ai_summary',
  'trigger_ai_tags',
  'rebuild_vector_index',
  'auto_tag_files',
  'batch_delete',
  'revoke_share',
  'purge_expired_shares',
  'revoke_permission',
  'restore_file',
  'mark_notifications_read',
  'add_file_comment',
  'resolve_file_comment',
]);

/** 不可恢复动作：执行端必须带 confirm=true */
export const DESTRUCTIVE_APPLY_TOOLS = new Set([
  'batch_delete',
  'revoke_share',
  'purge_expired_shares',
  'revoke_permission',
]);

function isoNow(): string {
  return new Date().toISOString();
}

function isoOffsetDays(days: number, from = Date.now()): string {
  return new Date(from + days * DAY_MS).toISOString();
}

function textLikeCondition() {
  return or(
    like(files.mimeType, 'text/%'),
    like(files.mimeType, 'application/pdf'),
    like(files.mimeType, 'application/msword'),
    like(files.mimeType, 'application/vnd.openxmlformats%'),
    like(files.mimeType, 'application/vnd.oasis.opendocument%'),
    like(files.mimeType, 'application/rtf')
  );
}

/** 建议聚合入口：只读查询，不做任何写入 */
export async function buildSuggestions(env: Env, userId: string): Promise<SuggestionReport> {
  const db = getDb(env.DB);
  const now = isoNow();
  const soon = isoOffsetDays(7);
  const trashCutoff = isoOffsetDays(-(getTrashRetentionDays(env) - 3));

  const [
    summaryTotal,
    summarySample,
    imageTagTotal,
    imageTagSample,
    unindexedTotal,
    unindexedSample,
    duplicateHashRows,
    largeTotal,
    largeSample,
    expiredShareTotal,
    expiredShareSample,
    expiringPermTotal,
    expiringPermSample,
    trashTotal,
    trashSample,
    unreadTotal,
    unreadSample,
  ] = await Promise.all([
    db
      .select({ cnt: count() })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          isNull(files.deletedAt),
          eq(files.isFolder, false),
          isNull(files.aiSummary),
          textLikeCondition()
        )
      )
      .get(),
    db
      .select({ id: files.id, name: files.name })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          isNull(files.deletedAt),
          eq(files.isFolder, false),
          isNull(files.aiSummary),
          textLikeCondition()
        )
      )
      .orderBy(desc(files.createdAt))
      .limit(PREVIEW_TARGET_LIMIT)
      .all(),
    db
      .select({ cnt: count() })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          isNull(files.deletedAt),
          eq(files.isFolder, false),
          isNull(files.aiTags),
          like(files.mimeType, 'image/%')
        )
      )
      .get(),
    db
      .select({ id: files.id, name: files.name })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          isNull(files.deletedAt),
          eq(files.isFolder, false),
          isNull(files.aiTags),
          like(files.mimeType, 'image/%')
        )
      )
      .orderBy(desc(files.createdAt))
      .limit(PREVIEW_TARGET_LIMIT)
      .all(),
    db
      .select({ cnt: count() })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          isNull(files.deletedAt),
          eq(files.isFolder, false),
          isNull(files.vectorIndexedAt),
          sql`${files.size} > 0`
        )
      )
      .get(),
    db
      .select({ id: files.id, name: files.name })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          isNull(files.deletedAt),
          eq(files.isFolder, false),
          isNull(files.vectorIndexedAt),
          sql`${files.size} > 0`
        )
      )
      .orderBy(desc(files.createdAt))
      .limit(PREVIEW_TARGET_LIMIT)
      .all(),
    db
      .select({ hash: files.hash, cnt: count(files.id) })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          isNull(files.deletedAt),
          eq(files.isFolder, false),
          isNotNull(files.hash)
        )
      )
      .groupBy(files.hash)
      .having(sql`count(${files.id}) > 1`)
      .limit(20)
      .all(),
    db
      .select({ cnt: count() })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          isNull(files.deletedAt),
          eq(files.isFolder, false),
          gte(files.size, LARGE_FILE_BYTES)
        )
      )
      .get(),
    db
      .select({ id: files.id, name: files.name, size: files.size })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          isNull(files.deletedAt),
          eq(files.isFolder, false),
          gte(files.size, LARGE_FILE_BYTES)
        )
      )
      .orderBy(desc(files.size))
      .limit(PREVIEW_TARGET_LIMIT)
      .all(),
    db
      .select({ cnt: count() })
      .from(shares)
      .where(and(eq(shares.userId, userId), isNotNull(shares.expiresAt), lt(shares.expiresAt, now)))
      .get(),
    db
      .select({ id: shares.id, fileId: shares.fileId, expiresAt: shares.expiresAt, fileName: files.name })
      .from(shares)
      .innerJoin(files, eq(shares.fileId, files.id))
      .where(and(eq(shares.userId, userId), isNotNull(shares.expiresAt), lt(shares.expiresAt, now)))
      .orderBy(desc(shares.expiresAt))
      .limit(PREVIEW_TARGET_LIMIT)
      .all(),
    db
      .select({ cnt: count() })
      .from(filePermissions)
      .innerJoin(files, eq(filePermissions.fileId, files.id))
      .where(
        and(
          eq(files.userId, userId),
          isNotNull(filePermissions.userId),
          isNotNull(filePermissions.expiresAt),
          gte(filePermissions.expiresAt, now),
          lte(filePermissions.expiresAt, soon)
        )
      )
      .get(),
    db
      .select({
        id: filePermissions.id,
        fileId: filePermissions.fileId,
        targetUserId: filePermissions.userId,
        expiresAt: filePermissions.expiresAt,
        fileName: files.name,
      })
      .from(filePermissions)
      .innerJoin(files, eq(filePermissions.fileId, files.id))
      .where(
        and(
          eq(files.userId, userId),
          isNotNull(filePermissions.userId),
          isNotNull(filePermissions.expiresAt),
          gte(filePermissions.expiresAt, now),
          lte(filePermissions.expiresAt, soon)
        )
      )
      .orderBy(filePermissions.expiresAt)
      .limit(PREVIEW_TARGET_LIMIT)
      .all(),
    db
      .select({ cnt: count() })
      .from(files)
      .where(and(eq(files.userId, userId), isNotNull(files.deletedAt), lt(files.deletedAt, trashCutoff)))
      .get(),
    db
      .select({ id: files.id, name: files.name, deletedAt: files.deletedAt })
      .from(files)
      .where(and(eq(files.userId, userId), isNotNull(files.deletedAt), lt(files.deletedAt, trashCutoff)))
      .orderBy(files.deletedAt)
      .limit(PREVIEW_TARGET_LIMIT)
      .all(),
    db
      .select({ cnt: count() })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), eq(notifications.isRead, false)))
      .get(),
    db
      .select({ id: notifications.id, title: notifications.title, type: notifications.type })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), eq(notifications.isRead, false)))
      .orderBy(desc(notifications.createdAt))
      .limit(PREVIEW_TARGET_LIMIT)
      .all(),
  ]);

  // 重复文件：保留每组最新一份，其余进入批量软删建议
  let duplicateDeleteItems: SuggestionActionItem[] = [];
  let duplicateWastedBytes = 0;
  const duplicateHashes = duplicateHashRows.map((row) => row.hash).filter((hash): hash is string => !!hash);
  if (duplicateHashes.length > 0) {
    const duplicateFiles = await db
      .select({ id: files.id, name: files.name, hash: files.hash, size: files.size, createdAt: files.createdAt })
      .from(files)
      .where(
        and(
          eq(files.userId, userId),
          isNull(files.deletedAt),
          eq(files.isFolder, false),
          inArray(files.hash, duplicateHashes)
        )
      )
      .orderBy(desc(files.createdAt))
      .all();

    const byHash = new Map<string, typeof duplicateFiles>();
    for (const file of duplicateFiles) {
      const hash = file.hash as string;
      const bucket = byHash.get(hash);
      if (bucket) bucket.push(file);
      else byHash.set(hash, [file]);
    }
    for (const group of byHash.values()) {
      // 已按 createdAt 倒序，第一份保留
      for (const file of group.slice(1)) {
        if (duplicateDeleteItems.length >= PREVIEW_ACTION_LIMIT) break;
        duplicateDeleteItems.push({ label: file.name, args: { fileId: file.id } });
        duplicateWastedBytes += file.size ?? 0;
      }
    }
    duplicateDeleteItems = duplicateDeleteItems.slice(0, PREVIEW_ACTION_LIMIT);
  }

  const suggestions: AiSuggestion[] = [];

  if ((summaryTotal?.cnt ?? 0) > 0) {
    suggestions.push({
      id: 'missing-summary',
      category: 'metadata',
      severity: 'info',
      title: '为文本文件补充 AI 摘要',
      description: `${summaryTotal?.cnt ?? 0} 个文档还没有 AI 摘要，补全后语义搜索与问答会更准确。`,
      reason: '这些文件属于可解析文本类型，但 ai_summary 为空。',
      count: summaryTotal?.cnt ?? 0,
      targets: summarySample.map((f) => ({ id: f.id, label: f.name })),
      actions: [
        {
          id: 'generate-summaries',
          label: '生成摘要',
          toolName: 'trigger_ai_summary',
          items: summarySample.map((f) => ({ label: f.name, args: { fileId: f.id } })),
          destructive: false,
          estimatedAiCalls: summarySample.length,
        },
      ],
    });
  }

  if ((imageTagTotal?.cnt ?? 0) > 0) {
    suggestions.push({
      id: 'missing-image-tags',
      category: 'metadata',
      severity: 'info',
      title: '为图片补充 AI 标签',
      description: `${imageTagTotal?.cnt ?? 0} 张图片还没有 AI 标签，补全后可以按内容检索图片。`,
      reason: '图片类型且 ai_tags 为空。',
      count: imageTagTotal?.cnt ?? 0,
      targets: imageTagSample.map((f) => ({ id: f.id, label: f.name })),
      actions: [
        {
          id: 'generate-image-tags',
          label: '生成图片标签',
          toolName: 'trigger_ai_tags',
          items: imageTagSample.map((f) => ({ label: f.name, args: { fileId: f.id } })),
          destructive: false,
          estimatedAiCalls: imageTagSample.length,
        },
      ],
    });
  }

  if ((unindexedTotal?.cnt ?? 0) > 0) {
    suggestions.push({
      id: 'missing-vector-index',
      category: 'index',
      severity: 'warning',
      title: '建立内容索引',
      description: `${unindexedTotal?.cnt ?? 0} 个文件尚未建立向量索引，语义搜索与内容问答无法覆盖它们。`,
      reason: 'vector_indexed_at 为空且文件大小 > 0。',
      count: unindexedTotal?.cnt ?? 0,
      targets: unindexedSample.map((f) => ({ id: f.id, label: f.name })),
      actions: [
        {
          id: 'rebuild-index',
          label: '批量建立索引',
          toolName: 'rebuild_vector_index',
          items: [{ label: '未索引文件', args: {} }],
          destructive: false,
          estimatedAiCalls: 0,
        },
      ],
    });
  }

  if (duplicateHashRows.length > 0) {
    suggestions.push({
      id: 'duplicate-files',
      category: 'storage',
      severity: 'warning',
      title: '清理重复文件',
      description: `发现 ${duplicateHashRows.length} 组重复文件，删除多余副本可释放约 ${formatBytes(duplicateWastedBytes)}。`,
      reason: '按内容 hash 分组后存在多个副本；建议保留每组最新一份。',
      count: duplicateHashRows.length,
      targets: duplicateDeleteItems.map((item) => ({
        id: String(item.args.fileId),
        label: item.label,
      })),
      actions: [
        {
          id: 'delete-duplicates',
          label: `删除 ${duplicateDeleteItems.length} 个重复副本`,
          toolName: 'batch_delete',
          items: duplicateDeleteItems.length > 0 ? [{ label: '重复副本', args: { fileIds: duplicateDeleteItems.map((i) => i.args.fileId) } }] : [],
          destructive: true,
          estimatedAiCalls: 0,
        },
      ],
    });
  }

  if ((largeTotal?.cnt ?? 0) > 0) {
    suggestions.push({
      id: 'large-files',
      category: 'storage',
      severity: 'info',
      title: '检查大文件占用',
      description: `${largeTotal?.cnt ?? 0} 个文件超过 100MB，可下载备份或迁移到其他存储桶。`,
      reason: '单文件体积较大，是空间占用的主要来源。',
      count: largeTotal?.cnt ?? 0,
      targets: largeSample.map((f) => ({ id: f.id, label: `${f.name}（${formatBytes(f.size)}）` })),
      actions: [
        {
          id: 'list-large',
          label: '查看大文件清单',
          toolName: 'get_large_files',
          items: [{ label: '大文件', args: { limit: 20 } }],
          destructive: false,
          estimatedAiCalls: 0,
        },
      ],
    });
  }

  if ((expiredShareTotal?.cnt ?? 0) > 0) {
    suggestions.push({
      id: 'expired-shares',
      category: 'security',
      severity: 'warning',
      title: '清理已过期分享',
      description: `${expiredShareTotal?.cnt ?? 0} 个分享链接已过期，撤销可减少无效入口与误访问风险。`,
      reason: 'shares.expires_at 早于当前时间。',
      count: expiredShareTotal?.cnt ?? 0,
      targets: expiredShareSample.map((s) => ({ id: s.id, label: `${s.fileName}（${s.expiresAt}）` })),
      actions: [
        {
          id: 'purge-expired-shares',
          label: '清理过期分享',
          toolName: 'purge_expired_shares',
          items: [{ label: '全部过期分享', args: { limit: 200 } }],
          destructive: true,
          estimatedAiCalls: 0,
        },
      ],
    });
  }

  if ((expiringPermTotal?.cnt ?? 0) > 0) {
    suggestions.push({
      id: 'expiring-permissions',
      category: 'security',
      severity: 'warning',
      title: '处理即将到期的授权',
      description: `${expiringPermTotal?.cnt ?? 0} 个文件授权将在 7 天内到期，可按需续期或在到期后撤销。`,
      reason: 'file_permissions.expires_at 落在未来 7 天内。',
      count: expiringPermTotal?.cnt ?? 0,
      targets: expiringPermSample.map((p) => ({
        id: p.id,
        label: `${p.fileName} → ${p.targetUserId ?? '未知用户'}（${p.expiresAt}）`,
      })),
      actions: [
        {
          id: 'revoke-expiring-permissions',
          label: '撤销即将到期授权',
          toolName: 'revoke_permission',
          items: expiringPermSample
            .filter((p) => !!p.targetUserId)
            .map((p) => ({
              label: p.fileName,
              args: { fileId: p.fileId, targetUserId: p.targetUserId },
            })),
          destructive: true,
          estimatedAiCalls: 0,
        },
      ],
    });
  }

  if ((trashTotal?.cnt ?? 0) > 0) {
    suggestions.push({
      id: 'trash-expiring',
      category: 'trash',
      severity: 'critical',
      title: '回收站文件即将永久删除',
      description: `${trashTotal?.cnt ?? 0} 个文件将在 3 天内超过保留期被清理，需要保留请立即恢复。`,
      reason: `deleted_at 早于 ${trashCutoff}（保留期 ${getTrashRetentionDays(env)} 天）。`,
      count: trashTotal?.cnt ?? 0,
      targets: trashSample.map((f) => ({ id: f.id, label: `${f.name}（删除于 ${f.deletedAt}）` })),
      actions: [
        {
          id: 'restore-trash',
          label: '恢复文件',
          toolName: 'restore_file',
          items: trashSample.map((f) => ({ label: f.name, args: { fileId: f.id } })),
          destructive: false,
          estimatedAiCalls: 0,
        },
      ],
    });
  }

  if ((unreadTotal?.cnt ?? 0) > 0) {
    suggestions.push({
      id: 'unread-notifications',
      category: 'notification',
      severity: 'info',
      title: '处理未读通知',
      description: `${unreadTotal?.cnt ?? 0} 条通知未读，可能包含权限申请、评论提及或配额预警。`,
      reason: 'notifications.is_read = false。',
      count: unreadTotal?.cnt ?? 0,
      targets: unreadSample.map((n) => ({ id: n.id, label: n.title })),
      actions: [
        {
          id: 'mark-read',
          label: '全部标记为已读',
          toolName: 'mark_notifications_read',
          items: [{ label: '全部未读', args: {} }],
          destructive: false,
          estimatedAiCalls: 0,
        },
      ],
    });
  }

  suggestions.sort((a, b) => severityWeight(b.severity) - severityWeight(a.severity));

  return {
    generatedAt: now,
    counts: {
      total: suggestions.length,
      warning: suggestions.filter((s) => s.severity === 'warning').length,
      critical: suggestions.filter((s) => s.severity === 'critical').length,
    },
    suggestions,
  };
}

function severityWeight(severity: SuggestionSeverity): number {
  return severity === 'critical' ? 3 : severity === 'warning' ? 2 : 1;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, index)).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

/** 执行建议动作：统一走既有 AgentToolExecutor，写/破坏性动作必须 confirm */
export async function applySuggestionActions(
  env: Env,
  userId: string,
  toolName: string,
  items: Array<Record<string, unknown>>,
  options: { confirm: boolean }
): Promise<ApplyResult> {
  if (!APPLY_ALLOWED_TOOLS.has(toolName)) {
    throw new Error(`不建议执行该工具: ${toolName}`);
  }
  if (DESTRUCTIVE_APPLY_TOOLS.has(toolName) && !options.confirm) {
    throw new Error('该操作不可恢复，需要确认后执行');
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('缺少待执行参数');
  }
  if (items.length > PREVIEW_ACTION_LIMIT) {
    throw new Error(`单次最多执行 ${PREVIEW_ACTION_LIMIT} 项`);
  }

  const { AgentToolExecutor } = await import('./agentTools');
  const executor = new AgentToolExecutor(env, userId);
  const results: ApplyResultItem[] = [];

  for (const args of items) {
    const label = typeof args._label === 'string' ? args._label : toolName;
    const safeArgs = { ...args };
    delete safeArgs._label;
    try {
      const result = await executor.executeConfirmed(toolName, safeArgs);
      const ok = !(result && typeof result === 'object' && 'error' in (result as Record<string, unknown>));
      results.push({ toolName, label, ok, result });
    } catch (error) {
      results.push({
        toolName,
        label,
        ok: false,
        result: { error: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  const successCount = results.filter((r) => r.ok).length;
  return { successCount, failCount: results.length - successCount, results };
}
