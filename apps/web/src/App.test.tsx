/**
 * App.test.tsx — 独立路由的 toast 必须可见
 *
 * /verify-email、/invite、/ai-chat 不经过 MainLayout/AuthLayout，
 * Toaster 必须挂在路由树根部，否则这些页面的 toast 会静默丢失。
 */

import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { toast } from './components/ui/useToast';

const authState = {
  initialize: () => {},
  isAuthenticated: true,
  isInitialized: true,
};

vi.mock('./stores/auth', () => ({
  useAuthStore: (selector?: (state: typeof authState) => unknown) =>
    selector ? selector(authState) : authState,
}));

vi.mock('./LazyComponents', () => {
  const Stub = () => null;
  const Wrapper = ({ children }: { children?: React.ReactNode }) => <>{children}</>;
  return {
    LazyLogin: Stub,
    LazyRegister: Stub,
    LazyVerifyEmail: Stub,
    LazyForgotPassword: Stub,
    LazyResetPassword: Stub,
    LazyDashboard: Stub,
    LazyFiles: Stub,
    LazyMediaLibrary: Stub,
    LazyShares: Stub,
    LazySettings: Stub,
    LazyTrash: Stub,
    LazySharePage: Stub,
    LazyBuckets: Stub,
    LazyAdmin: Stub,
    LazyTasks: Stub,
    LazyDownloads: Stub,
    LazyPermissions: Stub,
    LazyAnalytics: Stub,
    LazyStarred: Stub,
    LazyTags: Stub,
    LazyAIChat: Stub,
    LazyAISettings: Stub,
    LazyTeams: Stub,
    LazyTeamWorkspace: Stub,
    LazyAcceptInvite: Stub,
    LazyWrapper: Wrapper,
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('App 全局 Toaster', () => {
  it('独立路由 /verify-email 下的 toast 可见', async () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

    render(
      <MemoryRouter initialEntries={['/verify-email']}>
        <App />
      </MemoryRouter>
    );

    toast({ title: '邮箱验证成功' });

    expect(await screen.findByText('邮箱验证成功')).toBeTruthy();
  });
});
