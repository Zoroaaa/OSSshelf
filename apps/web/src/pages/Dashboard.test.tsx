/**
 * Dashboard.test.tsx — 首页概览统计渲染回归测试
 *
 * 布局与 Dashboard 共用 ['stats'] 缓存，缓存里存的是解包后的 DashboardStats。
 * 回归：Dashboard 曾按 AxiosResponse 读取 .data.data，只拿到 undefined 导致全部显示 0。
 */
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Dashboard from './Dashboard';

vi.mock('@/components/ai/suggestions/AiSuggestionPanel', () => ({
  AiSuggestionPanel: () => null,
}));

afterEach(() => {
  cleanup();
});

describe('Dashboard', () => {
  it('直接从共享 stats 缓存渲染概览数据', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(['stats'], {
      fileCount: 395,
      folderCount: 47,
      trashCount: 3,
      storageUsed: 2308295729,
      storageQuota: 10737418240,
      recentFiles: [],
      typeBreakdown: { text: 1024 },
      bucketBreakdown: [],
    });

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Dashboard />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect((await screen.findByText('395')).textContent).toBe('395');
    expect(screen.getByText('47').textContent).toBe('47');
    expect(screen.getByText('3').textContent).toBe('3');
    expect(screen.getByText('2.15 GB').textContent).toBe('2.15 GB');
  });
});
