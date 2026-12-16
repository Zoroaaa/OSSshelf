/**
 * CorsConfigTab.test.tsx — 管理后台跨域配置：加载、添加规范化、保存与重置
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CorsConfigTab } from './CorsConfigTab';

const mocks = vi.hoisted(() => ({
  getCors: vi.fn(),
  setCors: vi.fn(),
  resetCors: vi.fn(),
}));

vi.mock('@/services/api', () => ({
  adminApi: {
    getCors: mocks.getCors,
    setCors: mocks.setCors,
    resetCors: mocks.resetCors,
  },
}));

function apiResponse(origins: string[], source: 'kv' | 'env') {
  return {
    data: {
      success: true,
      data: {
        origins,
        source,
        envOrigins: ['https://env.example.com'],
        defaultOrigins: ['http://localhost:3000'],
      },
    },
  };
}

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CorsConfigTab />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  mocks.getCors.mockReset();
  mocks.setCors.mockReset();
  mocks.resetCors.mockReset();
  mocks.getCors.mockResolvedValue(apiResponse(['https://env.example.com'], 'env'));
  mocks.setCors.mockResolvedValue(apiResponse(['https://env.example.com', 'https://new.example.com'], 'kv'));
  mocks.resetCors.mockResolvedValue(apiResponse(['https://env.example.com'], 'env'));
});

afterEach(() => {
  cleanup();
});

describe('CorsConfigTab', () => {
  it('添加来源时规范化并保存，恢复环境变量按钮在后台配置后可用', async () => {
    renderTab();

    await waitFor(() => expect(screen.getByText('https://env.example.com').textContent).toBe('https://env.example.com'));

    fireEvent.change(screen.getByLabelText('新增跨域来源'), { target: { value: 'https://new.example.com/' } });
    fireEvent.click(screen.getByText('添加'));
    expect(screen.getByText('https://new.example.com').textContent).toBe('https://new.example.com');

    fireEvent.click(screen.getByText('保存配置'));
    await waitFor(() =>
      expect(mocks.setCors).toHaveBeenCalledWith(['https://env.example.com', 'https://new.example.com'])
    );
    await waitFor(() => expect(screen.getByText('后台配置生效中')).toBeTruthy());

    fireEvent.click(screen.getByText('恢复使用环境变量'));
    await waitFor(() => expect(mocks.resetCors).toHaveBeenCalledTimes(1));
  });

  it('拒绝带路径的非法来源且不加入列表', async () => {
    renderTab();
    await waitFor(() => expect(screen.getByText('https://env.example.com')).toBeTruthy());

    fireEvent.change(screen.getByLabelText('新增跨域来源'), { target: { value: 'https://bad.example.com/path' } });
    fireEvent.click(screen.getByText('添加'));
    expect(screen.queryByText('https://bad.example.com/path')).toBeNull();
  });
});
