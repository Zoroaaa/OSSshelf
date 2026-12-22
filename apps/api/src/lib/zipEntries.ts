/**
 * zipEntries.ts — 文件夹递归展开为 ZIP 条目
 *
 * parentId 是目录结构的唯一事实：files.path 只是逻辑缓存，共享/团队挂载下可能跨命名空间，
 * 不能用 path 前缀查询替代 parentId 递归。权限校验由调用方在进入前完成。
 */

import { eq, and, isNull } from 'drizzle-orm';
import { files, type getDb } from '../db';

/** 单次 ZIP 打包的文件数上限（总量另受 ZIP32 4GB 上限约束） */
export const MAX_ZIP_FILES = 200;

export type ZipFileRow = typeof files.$inferSelect;

export interface ZipEntryFile {
  file: ZipFileRow;
  /** ZIP 内路径，可含子目录（用 / 分隔） */
  relativePath: string;
}

export interface CollectFolderOptions {
  /** 仅收集指定归属者的文件（公开分享场景） */
  ownerId?: string;
}

/**
 * 递归收集文件夹下的所有非文件夹文件。
 * basePath 用于给条目加顶层目录前缀（如批量下载选中的文件夹名）。
 */
export async function collectFolderFiles(
  db: ReturnType<typeof getDb>,
  folderId: string,
  basePath = '',
  options: CollectFolderOptions = {}
): Promise<ZipEntryFile[]> {
  const result: ZipEntryFile[] = [];
  const visited = new Set<string>();

  async function walk(id: string, base: string): Promise<void> {
    // 防脏数据造成 parentId 环导致无限递归
    if (visited.has(id)) return;
    visited.add(id);

    const conditions = [eq(files.parentId, id), isNull(files.deletedAt)];
    if (options.ownerId) conditions.push(eq(files.userId, options.ownerId));

    const children = await db
      .select()
      .from(files)
      .where(and(...conditions))
      .all();

    for (const child of children) {
      if (child.isFolder) {
        await walk(child.id, `${base}${child.name}/`);
      } else {
        result.push({ file: child, relativePath: `${base}${child.name}` });
      }
    }
  }

  await walk(folderId, basePath);
  return result;
}
