/**
 * Files.test.tsx — 文件列表的失败态与空态必须可区分
 *
 * 请求失败时若仍渲染“暂无文件”，用户会误以为文件丢失；
 * 只有请求成功且 total=0 才允许展示空目录。
 */

import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Files from './Files';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  bucketsList: vi.fn(),
  aiStatus: vi.fn(),
}));

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    filesApi: { ...actual.filesApi, list: mocks.list },
    bucketsApi: { ...actual.bucketsApi, list: mocks.bucketsList },
    aiApi: { ...actual.aiApi, getStatus: mocks.aiStatus },
  };
});

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  mocks.list.mockReset();
  mocks.bucketsList.mockReset();
  mocks.aiStatus.mockReset();
  mocks.bucketsList.mockResolvedValue({ data: { data: [] } });
  mocks.aiStatus.mockResolvedValue({ data: { data: { configured: false } } });
});

function renderFiles() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/files']}>
        <Routes>
          <Route path="/files" element={<Files />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Files 列表状态', () => {
  it('请求失败时显示错误态而不是空目录', async () => {
    mocks.list.mockRejectedValue({ response: { status: 500 } });

    renderFiles();

    expect(await screen.findByText('文件列表加载失败')).toBeTruthy();
    expect(screen.queryByText('暂无文件')).toBeNull();
  });

  it('请求成功且无数据时才显示空目录', async () => {
    mocks.list.mockResolvedValue({ data: { data: { items: [], total: 0, page: 1, limit: 20 } } });

    renderFiles();

    expect(await screen.findByText('暂无文件')).toBeTruthy();
    expect(screen.queryByText('文件列表加载失败')).toBeNull();
  });
});
