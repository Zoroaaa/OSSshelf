/**
 * offlineUploadQueue.ts — 离线上传队列（N-4）
 *
 * 网络中断时把 File 存进 IndexedDB，恢复在线后按入队顺序重放 presignUpload。
 * 约束：
 * - 只缓存文件本身与 parentId/bucketId，不缓存上传 URL（预签名会过期）；
 * - 重放遇到网络错误立即停止，避免把剩余文件全部标记为失败；
 * - 非网络错误（权限/配额/文件不存在）也保留在队列，交由用户手动处理。
 */
import { presignUpload } from './presignUpload';

const DB_NAME = 'osshelf-offline-uploads';
const STORE = 'uploads';
const DB_VERSION = 1;

export interface OfflineUploadRecord {
  id: string;
  file: File;
  parentId: string | null;
  bucketId: string | null;
  createdAt: number;
  attempts: number;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前环境不支持 IndexedDB'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('打开离线队列失败'));
  });
}

async function withStore<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = fn(tx.objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('离线队列操作失败'));
    });
  } finally {
    db.close();
  }
}

export async function enqueueOfflineUpload(
  file: File,
  options: { parentId?: string | null; bucketId?: string | null } = {}
): Promise<void> {
  const record: OfflineUploadRecord = {
    id: crypto.randomUUID(),
    file,
    parentId: options.parentId ?? null,
    bucketId: options.bucketId ?? null,
    createdAt: Date.now(),
    attempts: 0,
  };
  await withStore('readwrite', (store) => store.put(record));
}

export async function listOfflineUploads(): Promise<OfflineUploadRecord[]> {
  const rows = await withStore<OfflineUploadRecord[]>('readonly', (store) => store.getAll());
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}

export async function removeOfflineUpload(id: string): Promise<void> {
  await withStore('readwrite', (store) => store.delete(id));
}

/** 手动重试单条：成功才出队，失败保留并抛出，供界面提示具体原因 */
export async function retryOfflineUpload(id: string): Promise<void> {
  const item = (await listOfflineUploads()).find((row) => row.id === id);
  if (!item) return;
  await presignUpload({
    file: item.file,
    parentId: item.parentId,
    bucketId: item.bucketId,
  });
  await removeOfflineUpload(id);
}

export function isNetworkError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  const err = error as { code?: string; message?: string; response?: unknown };
  if (err?.response) return false;
  return err?.code === 'ERR_NETWORK' || /network|failed to fetch|timeout/i.test(err?.message ?? '');
}

/** 重放队列；返回本次成功与剩余数量，供调用方提示与刷新列表 */
export async function flushOfflineUploads(): Promise<{ uploaded: number; remaining: number }> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { uploaded: 0, remaining: (await listOfflineUploads().catch(() => [])).length };
  }

  const items = await listOfflineUploads().catch(() => []);
  let uploaded = 0;
  for (const item of items) {
    try {
      await presignUpload({
        file: item.file,
        parentId: item.parentId,
        bucketId: item.bucketId,
      });
      await removeOfflineUpload(item.id);
      uploaded += 1;
    } catch (error) {
      if (isNetworkError(error)) break;
      // 非网络错误（如配额/权限失效）：跳过当前项继续重放后续文件，避免卡死整条队列
      continue;
    }
  }

  const remaining = (await listOfflineUploads().catch(() => [])).length;
  return { uploaded, remaining };
}
