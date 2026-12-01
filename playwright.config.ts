/**
 * playwright.config.ts — E2E 最小集（T-6）
 *
 * 默认连本地 dev 服务（vite 3000，代理 /api 到 wrangler 8787）：
 *   pnpm dev:api & pnpm dev:web
 * 测试用 E2E_EMAIL / E2E_PASSWORD 登录，未提供时自动 skip。
 * 首次运行需 `pnpm exec playwright install chromium`。
 */
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000',
    trace: 'retain-on-failure',
  },
  // E2E_CHANNEL=chrome 时复用本机已安装的 Chrome，省去下载 ~200MB 的 Playwright 浏览器
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], channel: process.env.E2E_CHANNEL || undefined },
    },
  ],
});
