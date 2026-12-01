/**
 * MediaLibrary.test.tsx — 媒体库入口的加载/错误/空态与基础渲染
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MediaLibrary from './MediaLibrary';
import type { FileItem } from '@osshelf/shared';

const mocks = vi.hoisted(() => ({
  listMedia: vi.fn(),
  getProgress: vi.fn(),
  saveProgress: vi.fn(),
}));

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    filesApi: {
      ...actual.filesApi,
      listMedia: mocks.listMedia,
      getProgress: mocks.getProgress,
      saveProgress: mocks.saveProgress,
    },
  };
});

vi.mock('@/services/downloadFile', () => ({
  downloadFile: vi.fn().mockResolvedValue(undefined),
}));

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  mocks.listMedia.mockReset();
  mocks.getProgress.mockReset();
  mocks.saveProgress.mockReset();
  mocks.getProgress.mockResolvedValue(null);
  mocks.saveProgress.mockResolvedValue({});
  // jsdom 没有实现媒体播放
  Object.defineProperty(window.HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: vi.fn().mockResolvedValue(undefined),
  });
});

function file(overrides: Partial<FileItem>): FileItem {
  return {
    id: 'f1',
    userId: 'u1',
    parentId: null,
    name: 'summer.jpg',
    path: '/summer.jpg',
    type: 'file',
    size: 1024,
    r2Key: 'key-f1',
    mimeType: 'image/jpeg',
    hash: null,
    isFolder: false,
    bucketId: null,
    createdAt: '2026-12-01T08:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

function pageOf(items: FileItem[], total = items.length) {
  return {
    data: {
      success: true,
      data: items,
      pagination: { page: 1, limit: 60, total, totalPages: total > 0 ? 1 : 0 },
    },
  };
}

function renderPage(category: 'image' | 'video' | 'audio' | 'document' = 'image') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MediaLibrary category={category} />
    </QueryClientProvider>
  );
}

describe('MediaLibrary', () => {
  it('相册加载成功后展示图片与总数', async () => {
    mocks.listMedia.mockResolvedValue(pageOf([file({})]));

    renderPage('image');

    expect(await screen.findByText(/共 1 个文件/)).toBeTruthy();
    const img = screen.getByAltText('summer.jpg') as HTMLImageElement;
    expect(img.src).toContain('/api/files/f1/thumbnail?w=480&token=');
    expect(mocks.listMedia).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'image', page: 1, limit: 60 })
    );
  });

  it('请求失败时显示错误态而不是空态', async () => {
    mocks.listMedia.mockRejectedValue(new Error('boom'));

    renderPage('image');

    expect(await screen.findByText('相册加载失败')).toBeTruthy();
    expect(screen.queryByText('还没有图片')).toBeNull();
  });

  it('无数据时展示分类专属空态', async () => {
    mocks.listMedia.mockResolvedValue(pageOf([]));

    renderPage('video');

    expect(await screen.findByText('还没有视频')).toBeTruthy();
  });

  it('视频入口用列表渲染并提供下载按钮', async () => {
    mocks.listMedia.mockResolvedValue(
      pageOf([file({ id: 'v1', name: 'demo.mp4', mimeType: 'video/mp4', size: 2048 })])
    );

    renderPage('video');

    expect(await screen.findByText('demo.mp4')).toBeTruthy();
    expect(screen.getByRole('button', { name: '下载 demo.mp4' })).toBeTruthy();
    expect(mocks.listMedia).toHaveBeenCalledWith(expect.objectContaining({ type: 'video' }));
  });

  it('点击音频进入连续播放器并显示队列位置', async () => {
    mocks.listMedia.mockResolvedValue(
      pageOf([
        file({ id: 'a1', name: 'one.mp3', mimeType: 'audio/mpeg', size: 1024 }),
        file({ id: 'a2', name: 'two.mp3', mimeType: 'audio/mpeg', size: 2048 }),
      ])
    );

    renderPage('audio');

    fireEvent.click(await screen.findByText('one.mp3'));

    expect(await screen.findByText(/1 \/ 2 · 播完自动下一首/)).toBeTruthy();
    const audio = document.querySelector('audio') as HTMLAudioElement;
    expect(audio).toBeTruthy();
    expect(audio.getAttribute('src')).toContain('/api/files/a1/preview?token=');
  });
});
