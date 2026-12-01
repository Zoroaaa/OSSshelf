/**
 * smoke.spec.ts — E2E 最小链路（T-6）
 *
 * 覆盖登录、文件页可用、管理接口权限拒绝三条不依赖存储桶的链路；
 * 上传/分享需要真实桶与匿名访问配置，先以 fixme 固定用例骨架，
 * 待测试环境接入对象存储后取消 fixme（不要删除用例）。
 */
import { expect, test } from '@playwright/test';

const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;
const hasCredentials = Boolean(email && password);

async function login(request: import('@playwright/test').APIRequestContext): Promise<string> {
  const res = await request.post('/api/auth/login', { data: { email, password } });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { data: { token: string } };
  return body.data.token;
}

async function loginViaUi(page: import('@playwright/test').Page) {
  if (!email || !password) throw new Error('缺少 E2E_EMAIL / E2E_PASSWORD');
  await page.goto('/login');
  await page.getByLabel('邮箱').fill(email);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

test.describe('登录与文件页', () => {
  test.skip(!hasCredentials, '需要 E2E_EMAIL / E2E_PASSWORD 且本地服务已启动');

  test('邮箱密码登录后进入文件页', async ({ page }) => {
    await loginViaUi(page);
    await page.goto('/files');
    // 用页面标题判定文件页就绪：桌面/移动两套搜索框只有一套可见，
    // 直接取 placeholder 的 first() 可能命中隐藏的移动端输入框。
    await expect(page.getByRole('heading', { name: '文件管理' })).toBeVisible();
  });

  test('新建文件弹窗使用 AppDialog 且可关闭', async ({ page }) => {
    await loginViaUi(page);
    await page.goto('/files');
    await page.getByRole('button', { name: '新建文件', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: '取消' })).toBeVisible();
    await dialog.getByRole('button', { name: '取消' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('普通用户访问管理接口返回 403', async ({ request }) => {
    const token = await login(request);
    const res = await request.get('/api/admin/users', { headers: { Authorization: `Bearer ${token}` } });
    // 若测试账号是管理员，此断言不成立：用专门的普通用户账号做 E2E
    expect(res.status()).toBe(403);
  });
});

test.describe('依赖对象存储的链路', () => {
  test.skip(!hasCredentials, '需要 E2E_EMAIL / E2E_PASSWORD 且本地服务已启动');

  test.fixme('上传文件后出现在列表', async ({ page }) => {
    // TODO(e2e): 接入测试桶后实现 multipart 上传并断言列表可见
    await page.goto('/files');
  });

  test.fixme('创建分享后匿名访问可下载', async ({ page }) => {
    // TODO(e2e): 创建分享链接，在无 Cookie 的 context 中打开并断言可下载
    await page.goto('/files');
  });
});
