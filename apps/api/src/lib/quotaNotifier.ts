/**
 * quotaNotifier.ts — 用户存储配额预警
 *
 * 上传完成后检查 storageUsed / storageQuota，命中 80% / 95% 阈值时各写一条通知。
 * 24 小时内同一阈值不重复提醒，避免批量上传时刷屏。
 */

import { and, eq, gt, like } from 'drizzle-orm';
import { getDb, users, notifications } from '../db';
import { formatBytes } from './ai/utils';
import type { Env } from '../types/env';
import { createNotification } from './notificationUtils';

export async function checkStorageQuotaWarning(env: Env, userId: string): Promise<void> {
  const db = getDb(env.DB);
  const row = await db
    .select({ used: users.storageUsed, quota: users.storageQuota })
    .from(users)
    .where(eq(users.id, userId))
    .get();

  if (!row || !row.quota || row.quota <= 0) return;

  const used = row.used ?? 0;
  const ratio = used / row.quota;
  const level = ratio >= 0.95 ? 95 : ratio >= 0.8 ? 80 : null;
  if (!level) return;

  const since = new Date(Date.now() - 86_400_000).toISOString();
  const existing = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.type, 'storage_quota_warning'),
        gt(notifications.createdAt, since),
        like(notifications.body, `%${level}%`)
      )
    )
    .get();
  if (existing) return;

  await createNotification(env, {
    userId,
    type: 'storage_quota_warning',
    title: `存储空间已使用 ${level}%`,
    body: `已用 ${formatBytes(used)} / ${formatBytes(row.quota)}。空间不足时上传会失败，请清理文件或扩容。`,
    data: { level, used, quota: row.quota },
  });
}
