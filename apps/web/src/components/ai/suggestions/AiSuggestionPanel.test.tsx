/**
 * AiSuggestionPanel.test.tsx
 * 验证建议面板渲染真实建议，并把 action 交给执行 API（非只展示文案）。
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiSuggestionPanel } from './AiSuggestionPanel';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  apply: vi.fn(),
  confirmAction: vi.fn(),
}));

vi.mock('@/services/api', () => ({
  aiApi: {
    suggestions: {
      list: mocks.list,
      apply: mocks.apply,
    },
  },
}));

vi.mock('@/components/ui/useConfirm', () => ({ confirmAction: mocks.confirmAction }));

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AiSuggestionPanel />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  mocks.list.mockReset();
  mocks.apply.mockReset();
  mocks.confirmAction.mockReset();

  mocks.list.mockResolvedValue({
    data: {
      data: {
        generatedAt: '2026-12-01T00:00:00.000Z',
        counts: { total: 1, warning: 0, critical: 0 },
        suggestions: [
          {
            id: 'unread-notifications',
            category: 'notification',
            severity: 'info',
            title: '处理未读通知',
            description: '2 条通知未读',
            reason: 'notifications.is_read = false',
            count: 2,
            targets: [{ id: 'n1', label: '权限申请' }],
            actions: [
              {
                id: 'mark-read',
                label: '全部标记为已读',
                toolName: 'mark_notifications_read',
                items: [{ label: '全部未读', args: {} }],
                destructive: false,
                estimatedAiCalls: 0,
              },
            ],
          },
        ],
      },
    },
  });
  mocks.confirmAction.mockResolvedValue(true);
  mocks.apply.mockResolvedValue({
    data: { data: { successCount: 1, failCount: 0, results: [] } },
  });
});

describe('AiSuggestionPanel', () => {
  it('渲染真实建议并提供可执行按钮', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByText('处理未读通知')).toBeTruthy());
    expect(screen.getByText('全部标记为已读')).toBeTruthy();
  });

  it('点击建议后调用执行 API，而不是只发聊天文本', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByText('全部标记为已读')).toBeTruthy());

    fireEvent.click(screen.getByText('全部标记为已读'));

    await waitFor(() => expect(mocks.apply).toHaveBeenCalledTimes(1));
    expect(mocks.apply).toHaveBeenCalledWith({
      toolName: 'mark_notifications_read',
      items: [{ _label: '全部未读' }],
      confirm: false,
    });
  });
});
