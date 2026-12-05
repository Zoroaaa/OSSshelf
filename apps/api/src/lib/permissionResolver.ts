/**
 * permissionResolver.ts
 * 权限解析器模块
 *
 * 功能:
 * - 解析有效权限（递归 CTE 方案）
 * - 带缓存的权限检查
 * - 权限缓存失效
 * - 支持用户和组的权限继承
 */

import { eq, and, or, sql, inArray } from 'drizzle-orm';
import { files, filePermissions, groupMembers, teams, teamMembers, getDb } from '../db';
import type { DrizzleDb } from '../db';
import type { Env } from '../types/env';
import { logger } from '@osshelf/shared';
import { capPermissionByTeamRole, teamRoleToPermission } from './teamPolicy';
import { pathPrefixCondition } from './pathUtils';

export type PermissionLevel = 'read' | 'write' | 'admin';

export interface PermissionResolution {
  hasAccess: boolean;
  permission: PermissionLevel | null;
  source: 'explicit' | 'inherited' | 'owner' | 'team_role';
  sourceFileId?: string;
  sourceFilePath?: string;
  expiresAt?: string;
  subjectType?: 'user' | 'group' | 'team';
  groupId?: string;
  groupName?: string;
  teamId?: string;
  teamName?: string;
}

const PERMISSION_LEVELS: Record<PermissionLevel, number> = {
  read: 1,
  write: 2,
  admin: 3,
};

const CACHE_TTL = 300;

export async function resolveEffectivePermission(
  db: DrizzleDb,
  env: Env,
  fileId: string,
  userId: string,
  requiredLevel: PermissionLevel
): Promise<PermissionResolution> {
  const file = await db.select().from(files).where(eq(files.id, fileId)).get();

  if (!file) {
    return {
      hasAccess: false,
      permission: null,
      source: 'explicit',
    };
  }

  if (file.userId === userId) {
    return {
      hasAccess: true,
      permission: 'admin',
      source: 'owner',
      sourceFileId: file.id,
      sourceFilePath: file.path,
    };
  }

  const userGroupIds = await getUserGroupIds(db, userId);
  const teamRoles = await getTeamMemberRoles(db, userId);

  const explicitPermission = await findExplicitPermission(db, fileId, userId, userGroupIds);
  if (explicitPermission) {
    const hasAccess = checkPermissionLevel(explicitPermission.permission as PermissionLevel, requiredLevel);
    return {
      hasAccess,
      permission: explicitPermission.permission as PermissionLevel,
      source: 'explicit',
      sourceFileId: file.id,
      sourceFilePath: file.path,
      expiresAt: explicitPermission.expiresAt ?? undefined,
      subjectType: explicitPermission.subjectType as 'user' | 'group' | undefined,
      groupId: explicitPermission.groupId ?? undefined,
    };
  }

  // team 维度显式权限查找（优先级低于 user/group 显式权限）
  const teamExplicitPerm = await findTeamPermission(db, fileId, teamRoles);
  if (teamExplicitPerm) {
    // 团队角色决定权限上限：viewer 只读、member 读写、admin/owner 管理
    const effectivePermission = capPermissionByTeamRole(
      teamExplicitPerm.permission as PermissionLevel,
      teamRoles.get(teamExplicitPerm.teamId ?? '')
    );
    const hasAccess = checkPermissionLevel(effectivePermission, requiredLevel);
    const teamInfo = teamExplicitPerm.teamId ? await getTeamInfo(db, teamExplicitPerm.teamId) : null;
    return {
      hasAccess,
      permission: effectivePermission,
      source: 'explicit',
      sourceFileId: file.id,
      sourceFilePath: file.path,
      expiresAt: teamExplicitPerm.expiresAt ?? undefined,
      subjectType: 'team',
      teamId: teamExplicitPerm.teamId ?? undefined,
      teamName: teamInfo?.name,
    };
  }

  const inheritedPermission = await findInheritedPermission(db, env, fileId, userId, userGroupIds, teamRoles);
  if (inheritedPermission) {
    // 继承链路若来自团队授权，同样受团队角色上限约束
    const effectivePermission =
      inheritedPermission.subjectType === 'team'
        ? capPermissionByTeamRole(
            inheritedPermission.permission as PermissionLevel,
            teamRoles.get(inheritedPermission.teamId ?? '')
          )
        : (inheritedPermission.permission as PermissionLevel);
    const hasAccess = checkPermissionLevel(effectivePermission, requiredLevel);
    const sourceFile = await db.select().from(files).where(eq(files.id, inheritedPermission.fileId)).get();
    const isInheritedTeam = inheritedPermission.subjectType === 'team';
    const inheritedTeamInfo =
      isInheritedTeam && inheritedPermission.teamId ? await getTeamInfo(db, inheritedPermission.teamId) : null;
    return {
      hasAccess,
      permission: effectivePermission,
      source: 'inherited',
      sourceFileId: inheritedPermission.fileId,
      sourceFilePath: sourceFile?.path,
      expiresAt: inheritedPermission.expiresAt ?? undefined,
      subjectType: inheritedPermission.subjectType as 'user' | 'group' | 'team' | undefined,
      groupId: inheritedPermission.groupId ?? undefined,
      teamId: inheritedPermission.teamId ?? undefined,
      teamName: inheritedTeamInfo?.name,
    };
  }

  // 团队自有资源：无独立授权时按团队角色判定（与团队工作区展示规则一致）
  if (file.teamId && teamRoles.has(file.teamId)) {
    const rolePermission = teamRoleToPermission(teamRoles.get(file.teamId));
    const teamInfo = await getTeamInfo(db, file.teamId);
    return {
      hasAccess: checkPermissionLevel(rolePermission, requiredLevel),
      permission: rolePermission,
      source: 'team_role',
      sourceFileId: file.id,
      sourceFilePath: file.path,
      subjectType: 'team',
      teamId: file.teamId,
      teamName: teamInfo?.name,
    };
  }

  return {
    hasAccess: false,
    permission: null,
    source: 'explicit',
  };
}

export async function checkPermissionWithCache(
  db: DrizzleDb,
  env: Env,
  fileId: string,
  userId: string,
  requiredLevel: PermissionLevel
): Promise<PermissionResolution> {
  const cacheKey = `perm:${fileId}:${userId}:${requiredLevel}`;

  try {
    const cached = await env.KV.get(cacheKey);
    if (cached) {
      const result = JSON.parse(cached) as PermissionResolution;
      if (result.expiresAt) {
        const expiresAt = new Date(result.expiresAt);
        if (expiresAt < new Date()) {
          await env.KV.delete(cacheKey);
        } else {
          return result;
        }
      } else {
        return result;
      }
    }
  } catch {
    // 缓存读取失败，继续解析
  }

  const result = await resolveEffectivePermission(db, env, fileId, userId, requiredLevel);

  try {
    await env.KV.put(cacheKey, JSON.stringify(result), { expirationTtl: CACHE_TTL });
  } catch {
    // 缓存写入失败，忽略
  }

  return result;
}

async function deletePermissionKeysForFile(env: Env, fileId: string): Promise<void> {
  let cursor: string | undefined;
  let listComplete = false;

  do {
    const list = await env.KV.list({ prefix: `perm:${fileId}:`, limit: 1000, cursor });
    const keys = list.keys.map((k) => k.name);

    if (keys.length > 0) {
      await Promise.all(keys.map((key) => env.KV.delete(key)));
    }

    listComplete = list.list_complete ?? true;
    cursor = !listComplete && 'cursor' in list ? (list as { cursor?: string }).cursor : undefined;
    if (!listComplete && !cursor) break;
  } while (!listComplete);
}

export async function invalidatePermissionCache(env: Env, fileId: string): Promise<void> {
  try {
    await deletePermissionKeysForFile(env, fileId);

    // 若目标为文件夹，级联清理子孙节点的权限缓存，防止继承权限变更后子文件仍命中旧缓存
    if (env.DB) {
      const db = getDb(env.DB);
      const target = await db
        .select({ isFolder: files.isFolder, path: files.path, teamId: files.teamId })
        .from(files)
        .where(eq(files.id, fileId))
        .get();

      if (target?.isFolder && target.path) {
        const descendants = await db
          .select({ id: files.id })
          .from(files)
          .where(
            and(
              target.teamId ? eq(files.teamId, target.teamId) : sql`${files.teamId} IS NULL`,
              pathPrefixCondition(files.path, target.path)
            )
          )
          .all();

        for (let i = 0; i < descendants.length; i += 20) {
          await Promise.all(descendants.slice(i, i + 20).map((d) => deletePermissionKeysForFile(env, d.id)));
        }
      }
    }
  } catch (error) {
    logger.error('PERMISSION', '权限缓存失效失败', { fileId }, error);
  }
}

export async function invalidatePermissionCacheForUser(env: Env, userId: string): Promise<void> {
  try {
    const userKeySegment = `:${userId}:`;
    let totalDeleted = 0;
    let listComplete = false;
    let cursor: string | undefined;

    // Cloudflare KV list 分页：当 list_complete=false 时必须传入 cursor 才能翻页
    do {
      const result = await env.KV.list({ prefix: `perm:`, limit: 1000, cursor });
      // 匹配 perm:{fileId}:{userId}:{level} 格式
      const keys = result.keys.filter((k) => k.name.includes(userKeySegment)).map((k) => k.name);

      if (keys.length > 0) {
        await Promise.all(keys.map((key) => env.KV.delete(key)));
        totalDeleted += keys.length;
      }

      listComplete = result.list_complete ?? true;
      cursor = !listComplete && 'cursor' in result ? (result as { cursor?: string }).cursor : undefined;
      if (!listComplete && !cursor) break;
    } while (!listComplete);

    if (totalDeleted > 0) {
      logger.info('PERMISSION', '用户权限缓存已失效', { userId, totalDeleted });
    }
  } catch (error) {
    logger.error('PERMISSION', '用户权限缓存失效失败', { userId }, error);
  }
}

async function getUserGroupIds(db: DrizzleDb, userId: string): Promise<string[]> {
  const memberships = await db
    .select({ groupId: groupMembers.groupId })
    .from(groupMembers)
    .where(eq(groupMembers.userId, userId))
    .all();

  return memberships.map((m) => m.groupId);
}

/**
 * 获取用户在所有团队中的角色映射
 * @returns Map<teamId, role>
 */
async function getTeamMemberRoles(db: DrizzleDb, userId: string): Promise<Map<string, string>> {
  const memberships = await db
    .select({ teamId: teamMembers.teamId, role: teamMembers.role })
    .from(teamMembers)
    .where(eq(teamMembers.userId, userId))
    .all();

  const rolesMap = new Map<string, string>();
  for (const m of memberships) {
    rolesMap.set(m.teamId, m.role);
  }
  return rolesMap;
}

async function findExplicitPermission(
  db: DrizzleDb,
  fileId: string,
  userId: string,
  userGroupIds: string[]
): Promise<typeof filePermissions.$inferSelect | null> {
  const now = new Date().toISOString();

  const userPermission = await db
    .select()
    .from(filePermissions)
    .where(
      and(
        eq(filePermissions.fileId, fileId),
        eq(filePermissions.userId, userId),
        eq(filePermissions.subjectType, 'user'),
        sql`(${filePermissions.expiresAt} IS NULL OR ${filePermissions.expiresAt} > ${now})`
      )
    )
    .get();

  if (userPermission) {
    return userPermission;
  }

  if (userGroupIds.length > 0) {
    const groupPermission = await db
      .select()
      .from(filePermissions)
      .where(
        and(
          eq(filePermissions.fileId, fileId),
          inArray(filePermissions.groupId, userGroupIds),
          eq(filePermissions.subjectType, 'group'),
          sql`(${filePermissions.expiresAt} IS NULL OR ${filePermissions.expiresAt} > ${now})`
        )
      )
      .orderBy(
        sql`
        CASE ${filePermissions.permission}
          WHEN 'admin' THEN 3
          WHEN 'write' THEN 2
          ELSE 1
        END DESC
      `
      )
      .get();

    if (groupPermission) {
      return groupPermission;
    }
  }

  return null;
}

/**
 * 查找团队维度的显式权限
 * 在 fileId 上查找 subjectType='team' 且 teamId 匹配用户所在团队的权限记录
 * admin/owner 角色的团队会获得更高的默认权限倾向
 */
async function findTeamPermission(
  db: DrizzleDb,
  fileId: string,
  teamRoles: Map<string, string>
): Promise<typeof filePermissions.$inferSelect | null> {
  if (teamRoles.size === 0) {
    return null;
  }

  const userTeamIds = Array.from(teamRoles.keys());
  const now = new Date().toISOString();

  const teamPermission = await db
    .select()
    .from(filePermissions)
    .where(
      and(
        eq(filePermissions.fileId, fileId),
        eq(filePermissions.subjectType, 'team'),
        inArray(filePermissions.teamId!, userTeamIds),
        sql`(${filePermissions.expiresAt} IS NULL OR ${filePermissions.expiresAt} > ${now})`
      )
    )
    .orderBy(
      sql`
      CASE ${filePermissions.permission}
        WHEN 'admin' THEN 3
        WHEN 'write' THEN 2
        ELSE 1
      END DESC
    `
    )
    .get();

  return teamPermission ?? null;
}

const SUBJECT_PRIORITY: Record<string, number> = {
  user: 0,
  group: 1,
  team: 2,
};

const LEVEL_WEIGHT: Record<string, number> = {
  admin: 3,
  write: 2,
  read: 1,
};

async function findInheritedPermission(
  db: DrizzleDb,
  _env: Env,
  fileId: string,
  userId: string,
  userGroupIds: string[],
  teamRoles: Map<string, string> = new Map()
): Promise<typeof filePermissions.$inferSelect | null> {
  const ancestors = await getAncestorChain(db, fileId);
  if (ancestors.length === 0) {
    return null;
  }

  const depthMap = new Map(ancestors.map((a) => [a.id, a.depth]));
  const ancestorIds = ancestors.map((a) => a.id);
  const now = new Date().toISOString();

  // 一次批量拉取所有祖先节点的继承权限，替代逐层 N+1 查询
  const subjectClauses = [and(eq(filePermissions.subjectType, 'user'), eq(filePermissions.userId, userId))];
  if (userGroupIds.length > 0) {
    subjectClauses.push(and(eq(filePermissions.subjectType, 'group'), inArray(filePermissions.groupId, userGroupIds)));
  }
  const userTeamIds = Array.from(teamRoles.keys());
  if (userTeamIds.length > 0) {
    subjectClauses.push(and(eq(filePermissions.subjectType, 'team'), inArray(filePermissions.teamId!, userTeamIds)));
  }

  const candidates = await db
    .select()
    .from(filePermissions)
    .where(
      and(
        inArray(filePermissions.fileId, ancestorIds),
        eq(filePermissions.inheritToChildren, true),
        or(...subjectClauses),
        sql`(${filePermissions.expiresAt} IS NULL OR ${filePermissions.expiresAt} > ${now})`
      )
    )
    .all();

  if (candidates.length === 0) {
    return null;
  }

  // 严格保持原有优先级：user > group > team；同维度按祖先由近到远；同层按 admin > write > read
  candidates.sort((a, b) => {
    const subjDiff = (SUBJECT_PRIORITY[a.subjectType] ?? 9) - (SUBJECT_PRIORITY[b.subjectType] ?? 9);
    if (subjDiff !== 0) return subjDiff;
    const depthDiff = (depthMap.get(a.fileId) ?? 999) - (depthMap.get(b.fileId) ?? 999);
    if (depthDiff !== 0) return depthDiff;
    return (LEVEL_WEIGHT[b.permission] ?? 0) - (LEVEL_WEIGHT[a.permission] ?? 0);
  });

  return candidates[0] ?? null;
}

async function getAncestorChain(db: DrizzleDb, fileId: string): Promise<Array<{ id: string; depth: number }>> {
  const rows = await db.all<{ id: string; depth: number }>(sql`
    WITH RECURSIVE ancestors(id, parent_id, depth) AS (
      SELECT p.id, p.parent_id, 1
      FROM files f
      JOIN files p ON p.id = f.parent_id
      WHERE f.id = ${fileId} AND p.deleted_at IS NULL
      UNION ALL
      SELECT p.id, p.parent_id, a.depth + 1
      FROM ancestors a
      JOIN files p ON p.id = a.parent_id
      WHERE a.depth < 20 AND p.deleted_at IS NULL
    )
    SELECT id, depth FROM ancestors ORDER BY depth ASC
  `);

  return rows;
}

function checkPermissionLevel(actual: PermissionLevel, required: PermissionLevel): boolean {
  return PERMISSION_LEVELS[actual] >= PERMISSION_LEVELS[required];
}

/**
 * 获取团队信息
 */
export async function getTeamInfo(db: DrizzleDb, teamId: string): Promise<{ id: string; name: string } | null> {
  const team = await db.select().from(teams).where(eq(teams.id, teamId)).get();

  if (!team) {
    return null;
  }

  return {
    id: team.id,
    name: team.name,
  };
}
