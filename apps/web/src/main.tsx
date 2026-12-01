import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import './index.css';
// 代码高亮主题：rehype-highlight 输出 hljs class，需配套样式才会生效
import 'highlight.js/styles/github-dark.css';
import { toast } from './components/ui/useToast';
import { flushOfflineUploads } from './services/offlineUploadQueue';

// 后台 refetch 失败原本完全静默；这里补一次提示，但按 queryKey 限频，避免整页查询同时失败时刷屏。
// 首次加载失败（没有缓存数据）交给页面错误态处理，不重复弹窗；401 由 api-client 统一登出。
const REFETCH_ERROR_THROTTLE_MS = 10_000;
const lastRefetchErrorAt = new Map<string, number>();

const queryCache = new QueryCache({
  onError: (error, query) => {
    if (query.state.data === undefined) return;
    if ((error as { response?: { status?: number } })?.response?.status === 401) return;

    const key = JSON.stringify(query.queryKey);
    const now = Date.now();
    if (now - (lastRefetchErrorAt.get(key) ?? 0) < REFETCH_ERROR_THROTTLE_MS) return;
    lastRefetchErrorAt.set(key, now);

    toast({
      title: '数据刷新失败',
      description: '当前显示的是缓存内容，请检查网络后重试',
      variant: 'destructive',
    });
  },
});

const queryClient = new QueryClient({
  queryCache,
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      retry: 1,
    },
  },
});

// 离线队列：启动与网络恢复时自动重放，成功后刷新文件列表
let flushingOffline = false;
async function flushOfflineUploadsOnce() {
  if (flushingOffline || !navigator.onLine) return;
  flushingOffline = true;
  try {
    const { uploaded } = await flushOfflineUploads();
    if (uploaded > 0) {
      queryClient.invalidateQueries({ queryKey: ['files'] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
      toast({ title: `已自动上传 ${uploaded} 个离线文件` });
    }
  } catch {
    // IndexedDB/网络异常：保留队列，等待下次 online 事件
  } finally {
    flushingOffline = false;
  }
}
window.addEventListener('online', () => void flushOfflineUploadsOnce());
if (navigator.onLine) void flushOfflineUploadsOnce();

const savedTheme = localStorage.getItem('ossshelf-theme');
if (savedTheme) {
  try {
    const parsed = JSON.parse(savedTheme);
    const theme = parsed?.state?.theme || 'system';
    const root = document.documentElement;
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const effectiveTheme = theme === 'system' ? (prefersDark ? 'dark' : 'light') : theme;

    if (effectiveTheme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  } catch {
    // ignore
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>
);

if ('serviceWorker' in navigator) {
  if (import.meta.env.DEV) {
    // 开发环境不注册 Service Worker：
    // 旧 SW 会对 /src/*.tsx、/@vite/client 等模块做 stale-while-revalidate，
    // 导致改完代码刷新仍加载旧模块（典型的"主题切换没反应""布局还是旧的"）。
    // 这里同时清理历史注册与缓存，让本地调试始终拿到 dev server 的最新代码。
    window.addEventListener('load', async () => {
      try {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map((registration) => registration.unregister()));
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((key) => caches.delete(key)));
        }
        if (registrations.length > 0) {
          console.log('[dev] 已注销历史 Service Worker 并清空缓存');
        }
      } catch (error) {
        console.warn('[dev] 清理 Service Worker 失败', error);
      }
    });
  } else {
    window.addEventListener('load', async () => {
      // 首次安装时 controller 为空，不需要提示更新
      const hadController = Boolean(navigator.serviceWorker.controller);
      const notifyUpdate = () => window.dispatchEvent(new Event('ossshelf:sw-update'));

      try {
        const registration = await navigator.serviceWorker.register('/sw.js', {
          scope: '/',
        });
        console.log('Service Worker registered:', registration.scope);

        registration.addEventListener('updatefound', () => {
          const newWorker = registration.installing;
          if (!newWorker) return;
          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && hadController) {
              notifyUpdate();
            }
          });
        });

        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (hadController) notifyUpdate();
        });

        // 应用回到前台时检查一次更新，避免长期停留在旧 SW 上
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            registration.update().catch(() => {});
          }
        });
      } catch (error) {
        console.error('Service Worker registration failed:', error);
      }
    });
  }
}
