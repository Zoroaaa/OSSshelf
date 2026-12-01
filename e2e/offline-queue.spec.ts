/**
 * offline-queue.spec.ts — 离线上传队列（N-4）真实浏览器验证
 *
 * 覆盖：断网上传 → 入队 IndexedDB → 恢复在线触发重放请求。
 * 限制：本地 D1 未配置存储桶，重放会在 presign 阶段失败且按设计保留队列，
 * 因此“上传完成、队列清空、文件出现在列表”需要真实桶，见文件末尾 fixme。
 */
import { expect, test } from '@playwright/test';

const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;
const hasCredentials = Boolean(email && password);

async function loginAndOpenFiles(page: import('@playwright/test').Page) {
  if (!email || !password) throw new Error('缺少 E2E_EMAIL / E2E_PASSWORD');
  await page.goto('/login');
  await page.getByLabel('邮箱').fill(email);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto('/files');
  await expect(page.getByRole('heading', { name: '文件管理' })).toBeVisible();
}

async function countQueuedUploads(page: import('@playwright/test').Page): Promise<number> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('osshelf-offline-uploads');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const count = await new Promise<number>((resolve, reject) => {
      const tx = db.transaction('uploads', 'readonly');
      const req = tx.objectStore('uploads').count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return count;
  });
}

test.describe('离线上传队列', () => {
  test.skip(!hasCredentials, '需要 E2E_EMAIL / E2E_PASSWORD 且本地服务已启动');

  test('断网时上传入队，恢复在线后发出重放请求', async ({ page, context }) => {
    await loginAndOpenFiles(page);

    // 断网后上传：presign 请求抛网络错误，文件应进入 IndexedDB 队列
    await context.setOffline(true);
    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles({
      name: 'offline-demo.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('hello offline queue'),
    });
    await expect(page.getByText('网络中断，已加入离线队列', { exact: true })).toBeVisible({ timeout: 15000 });
    expect(await countQueuedUploads(page)).toBe(1);

    // 恢复在线：main.tsx 的 online 监听会立即 flush，先挂请求监听再切回在线。
    // 上传入口是 /api/tasks/create（见 services/presignUpload.ts）。
    const replayed = page
      .waitForRequest((req) => req.url().includes('/api/tasks/create'), { timeout: 15000 })
      .catch(() => null);
    await context.setOffline(false);
    expect(await replayed).not.toBeNull();

    // 无存储桶时 presign 失败属于“非网络错误”，队列按设计保留而不是静默丢弃
    expect(await countQueuedUploads(page)).toBe(1);

    // 清理，避免污染后续用例的队列
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('osshelf-offline-uploads');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('uploads', 'readwrite');
        tx.objectStore('uploads').clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    });
  });

  test.fixme('队列重放完成后文件出现在列表且队列清空', async () => {
    // TODO(e2e): 需要本地可用对象存储（S3/MinIO）并配置默认桶，
    // 使 presign + PUT 真正成功；当前本地 D1 的 storage_buckets 为空，无法闭环。
  });
});
