/**
 * collab.ts — 协作与系统触达工具
 *
 * 补的是原工具体系没有覆盖的域：团队、文件评论、通知、回收站。
 * 约束：所有查询都带 userId 归属过滤；写操作不绕过既有业务表语义。
 */

import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import {
  getDb,
  files,
  teams,
  teamMembers,
  teamResources,
  users,
  fileComments,
  notifications,
} from '../../../db';
import type { Env } from '../../../types/env';
import { getTrashRetentionDays } from '../../../types/env';
import type { ToolDefinition } from './types';

export const definitions: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'list_teams',
      description: `【团队列表】列出我参与或拥有的团队及成员数量、存储用量。
适用场景："我加入了哪些团队"、"团队空间用了多少"、"看看团队"`,
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: '返回数量，默认 20' },
        },
      },
      examples: [{ user_query: '我加入了哪些团队', tool_call: {} }],
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_team_details',
      description: `【团队详情】查看团队成员、挂载资源和存储使用情况。
适用场景："开发组有哪些人"、"团队挂了哪些文件"、"团队空间详情"`,
      parameters: {
        type: 'object',
        properties: {
          teamId: { type: 'string', description: '团队 ID' },
          includeResources: { type: 'boolean', description: '是否返回挂载资源，默认 true' },
        },
        required: ['teamId'],
      },
      examples: [{ user_query: '开发组有哪些人', tool_call: { teamId: '<team_id>' } }],
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_file_comments',
      description: `【查看评论】查看某个文件下的评论与批注。
适用场景："这个文件有什么评论"、"看看批注"、"评论解决了吗"`,
      parameters: {
        type: 'object',
        properties: {
          fileId: { type: 'string', description: '文件 ID' },
          includeResolved: { type: 'boolean', description: '是否包含已解决评论，默认 false' },
          limit: { type: 'number', description: '返回数量，默认 50' },
        },
        required: ['fileId'],
      },
      examples: [{ user_query: '这个文件有什么评论', tool_call: { fileId: '<file_id>' } }],
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_file_comment',
      description: `【发表评论】在文件下新增一条评论或回复。
适用场景："给这个文档评论一句"、"回复这条评论"、"标记一个批注"`,
      parameters: {
        type: 'object',
        properties: {
          fileId: { type: 'string', description: '文件 ID' },
          body: { type: 'string', description: '评论内容' },
          parentId: { type: 'string', description: '回复的父评论 ID（可选）' },
          anchor: { type: 'string', description: '定位锚点（可选，如页码或文本片段）' },
          _confirmed: { type: 'boolean', description: '用户确认' },
        },
        required: ['fileId', 'body'],
      },
      examples: [{ user_query: '给这个文档评论“方案可行”', tool_call: { fileId: '<file_id>', body: '方案可行' } }],
    },
  },
  {
    type: 'function',
    function: {
      name: 'resolve_file_comment',
      description: `【解决评论】把某条评论标记为已解决或重新打开。
适用场景："这条评论已处理"、"重新打开评论"`,
      parameters: {
        type: 'object',
        properties: {
          commentId: { type: 'string', description: '评论 ID' },
          resolved: { type: 'boolean', description: 'true=已解决, false=重新打开' },
          _confirmed: { type: 'boolean', description: '用户确认' },
        },
        required: ['commentId', 'resolved'],
      },
      examples: [{ user_query: '把这条评论标记为已解决', tool_call: { commentId: '<comment_id>', resolved: true } }],
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_notifications',
      description: `【查看通知】查看系统通知（权限申请、评论提及、配额预警等）。
适用场景："我有什么通知"、"未读消息"、"有没有权限申请"`,
      parameters: {
        type: 'object',
        properties: {
          unreadOnly: { type: 'boolean', description: '只看未读，默认 false' },
          limit: { type: 'number', description: '返回数量，默认 20' },
        },
      },
      examples: [{ user_query: '我有什么未读通知', tool_call: { unreadOnly: true } }],
    },
  },
  {
    type: 'function',
    function: {
      name: 'mark_notifications_read',
      description: `【标记通知已读】把指定通知或全部未读通知标记为已读。
适用场景："通知都读过了"、"清掉未读红点"`,
      parameters: {
        type: 'object',
        properties: {
          notificationId: { type: 'string', description: '指定通知 ID（不传则全部标记已读）' },
          _confirmed: { type: 'boolean', description: '用户确认' },
        },
      },
      examples: [{ user_query: '把通知都标记为已读', tool_call: { _confirmed: true } }],
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_trash',
      description: `【回收站】列出回收站中的文件及其永久删除倒计时。
适用场景："回收站有什么"、"哪些文件快被清理了"、"恢复误删文件前先看看"`,
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: '返回数量，默认 50' },
        },
      },
      examples: [{ user_query: '回收站里有什么', tool_call: {} }],
    },
  },
];

type TeamRow = typeof teams.$inferSelect;
type TeamMemberRow = typeof teamMembers.$inferSelect;
type CommentRow = typeof fileComments.$inferSelect;
type NotificationRow = typeof notifications.$inferSelect;

export class CollabTools {
  static async executeListTeams(env: Env, userId: string, args: Record<string, unknown>) {
    const limit = Math.min((args.limit as number) || 20, 50);
    const db = getDb(env.DB);

    const memberRows = await db
      .select({ teamId: teamMembers.teamId })
      .from(teamMembers)
      .where(eq(teamMembers.userId, userId))
      .all();
    const memberTeamIds = memberRows.map((row) => row.teamId);

    const rows = await db
      .select()
      .from(teams)
      .where(memberTeamIds.length > 0 ? inArray(teams.id, memberTeamIds) : eq(teams.ownerId, userId))
      .limit(limit)
      .all();

    const ownedRows = await db
      .select()
      .from(teams)
      .where(eq(teams.ownerId, userId))
      .limit(limit)
      .all();
    const byId = new Map<string, TeamRow>();
    for (const row of [...ownedRows, ...rows]) byId.set(row.id, row);
    const teamList = [...byId.values()].slice(0, limit);

    const enriched = await Promise.all(
      teamList.map(async (team) => {
        const memberCount = await db
          .select({ cnt: sql<number>`COUNT(*)` })
          .from(teamMembers)
          .where(eq(teamMembers.teamId, team.id))
          .get();
        return {
          id: team.id,
          name: team.name,
          description: team.description,
          isOwner: team.ownerId === userId,
          memberCount: Number(memberCount?.cnt ?? 0),
          storageUsed: team.storageUsed,
          storageQuota: team.storageQuota,
          createdAt: team.createdAt,
        };
      })
    );

    return {
      total: enriched.length,
      teams: enriched,
      _next_actions: enriched.length > 0 ? ['使用 get_team_details 查看成员与挂载资源'] : [],
    };
  }

  static async executeGetTeamDetails(env: Env, userId: string, args: Record<string, unknown>) {
    const teamId = args.teamId as string;
    const includeResources = args.includeResources !== false;
    if (!teamId) return { error: '缺少 teamId' };
    const db = getDb(env.DB);

    const team = await db.select().from(teams).where(eq(teams.id, teamId)).get();
    if (!team) return { error: '团队不存在' };

    const membership = await db
      .select()
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)))
      .get();
    if (team.ownerId !== userId && !membership) {
      return { error: '无权查看该团队' };
    }

    const [memberRows, resourceRows] = await Promise.all([
      db
        .select({ member: teamMembers, name: users.name, email: users.email })
        .from(teamMembers)
        .innerJoin(users, eq(teamMembers.userId, users.id))
        .where(eq(teamMembers.teamId, teamId))
        .all(),
      includeResources
        ? db
            .select({ fileId: teamResources.fileId, mountedAt: teamResources.mountedAt, name: files.name })
            .from(teamResources)
            .innerJoin(files, eq(teamResources.fileId, files.id))
            .where(eq(teamResources.teamId, teamId))
            .limit(50)
            .all()
        : Promise.resolve([]),
    ]);

    return {
      team: {
        id: team.id,
        name: team.name,
        description: team.description,
        isOwner: team.ownerId === userId,
        storageUsed: team.storageUsed,
        storageQuota: team.storageQuota,
        createdAt: team.createdAt,
      },
      members: memberRows.map((row: { member: TeamMemberRow; name: string | null; email: string }) => ({
        userId: row.member.userId,
        name: row.name,
        email: row.email,
        role: row.member.role,
        joinedAt: row.member.createdAt,
      })),
      resources: resourceRows,
    };
  }

  static async executeListFileComments(env: Env, userId: string, args: Record<string, unknown>) {
    const fileId = args.fileId as string;
    const includeResolved = args.includeResolved === true;
    const limit = Math.min((args.limit as number) || 50, 100);
    if (!fileId) return { error: '缺少 fileId' };
    const db = getDb(env.DB);

    const file = await db
      .select({ id: files.id })
      .from(files)
      .where(and(eq(files.id, fileId), eq(files.userId, userId), isNull(files.deletedAt)))
      .get();
    if (!file) return { error: '文件不存在或无权访问' };

    const conditions = [eq(fileComments.fileId, fileId)];
    if (!includeResolved) conditions.push(isNull(fileComments.resolvedAt));

    const rows = await db
      .select({ comment: fileComments, name: users.name, email: users.email })
      .from(fileComments)
      .innerJoin(users, eq(fileComments.userId, users.id))
      .where(and(...conditions))
      .orderBy(desc(fileComments.createdAt))
      .limit(limit)
      .all();

    return {
      fileId,
      total: rows.length,
      comments: rows.map((row: { comment: CommentRow; name: string | null; email: string }) => ({
        id: row.comment.id,
        body: row.comment.body,
        author: row.name || row.email,
        parentId: row.comment.parentId,
        anchor: row.comment.anchor,
        resolvedAt: row.comment.resolvedAt,
        createdAt: row.comment.createdAt,
      })),
    };
  }

  static async executeAddFileComment(env: Env, userId: string, args: Record<string, unknown>) {
    const fileId = args.fileId as string;
    const body = ((args.body as string) || '').trim();
    const parentId = args.parentId as string | undefined;
    const anchor = args.anchor as string | undefined;
    if (!fileId) return { error: '缺少 fileId' };
    if (!body) return { error: '评论内容不能为空' };
    const db = getDb(env.DB);

    const file = await db
      .select({ id: files.id, name: files.name })
      .from(files)
      .where(and(eq(files.id, fileId), eq(files.userId, userId), isNull(files.deletedAt)))
      .get();
    if (!file) return { error: '文件不存在或无权访问' };

    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    await db.insert(fileComments).values({
      id,
      fileId,
      userId,
      parentId: parentId ?? null,
      body,
      anchor: anchor ?? null,
      resolvedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    return {
      success: true,
      commentId: id,
      fileId,
      fileName: file.name,
      message: '评论已发表',
      _next_actions: ['可使用 list_file_comments 查看评论列表'],
    };
  }

  static async executeResolveFileComment(env: Env, userId: string, args: Record<string, unknown>) {
    const commentId = args.commentId as string;
    const resolved = args.resolved === true;
    if (!commentId) return { error: '缺少 commentId' };
    const db = getDb(env.DB);

    const row = await db
      .select({ comment: fileComments, ownerId: files.userId })
      .from(fileComments)
      .innerJoin(files, eq(fileComments.fileId, files.id))
      .where(eq(fileComments.id, commentId))
      .get();
    if (!row || row.ownerId !== userId) return { error: '评论不存在或无权操作' };

    await db
      .update(fileComments)
      .set({ resolvedAt: resolved ? new Date().toISOString() : null, updatedAt: new Date().toISOString() })
      .where(eq(fileComments.id, commentId));

    return { success: true, commentId, resolved, message: resolved ? '评论已解决' : '评论已重新打开' };
  }

  static async executeListNotifications(env: Env, userId: string, args: Record<string, unknown>) {
    const unreadOnly = args.unreadOnly === true;
    const limit = Math.min((args.limit as number) || 20, 50);
    const db = getDb(env.DB);

    const conditions = [eq(notifications.userId, userId)];
    if (unreadOnly) conditions.push(eq(notifications.isRead, false));

    const rows = await db
      .select()
      .from(notifications)
      .where(and(...conditions))
      .orderBy(desc(notifications.createdAt))
      .limit(limit)
      .all();

    const unread = await db
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), eq(notifications.isRead, false)))
      .get();

    return {
      total: rows.length,
      unreadCount: Number(unread?.cnt ?? 0),
      notifications: rows.map((row: NotificationRow) => ({
        id: row.id,
        type: row.type,
        title: row.title,
        body: row.body,
        isRead: row.isRead,
        createdAt: row.createdAt,
      })),
    };
  }

  static async executeMarkNotificationsRead(env: Env, userId: string, args: Record<string, unknown>) {
    const notificationId = args.notificationId as string | undefined;
    const db = getDb(env.DB);

    if (notificationId) {
      const existing = await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.id, notificationId), eq(notifications.userId, userId)))
        .get();
      if (!existing) return { error: '通知不存在' };
      await db.update(notifications).set({ isRead: true }).where(eq(notifications.id, notificationId));
      return { success: true, message: '已标记为已读', notificationId };
    }

    await db
      .update(notifications)
      .set({ isRead: true })
      .where(and(eq(notifications.userId, userId), eq(notifications.isRead, false)));

    return { success: true, message: '全部通知已标记为已读' };
  }

  static async executeListTrash(env: Env, userId: string, args: Record<string, unknown>) {
    const limit = Math.min((args.limit as number) || 50, 100);
    const db = getDb(env.DB);
    const retentionDays = getTrashRetentionDays(env);

    const rows = await db
      .select()
      .from(files)
      .where(and(eq(files.userId, userId), isNotNull(files.deletedAt)))
      .orderBy(desc(files.deletedAt))
      .limit(limit)
      .all();

    const now = Date.now();
    return {
      total: rows.length,
      retentionDays,
      files: rows.map((row) => {
        const purgeAt = row.deletedAt ? new Date(row.deletedAt).getTime() + retentionDays * 86_400_000 : null;
        return {
          id: row.id,
          name: row.name,
          isFolder: row.isFolder,
          size: row.size,
          deletedAt: row.deletedAt,
          purgeAt: purgeAt ? new Date(purgeAt).toISOString() : null,
          remainingDays: purgeAt ? Math.max(0, Math.ceil((purgeAt - now) / 86_400_000)) : null,
        };
      }),
      _next_actions: ['如需恢复，使用 restore_file 并传入 fileId'],
    };
  }
}
