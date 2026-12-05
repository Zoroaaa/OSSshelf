/**
 * useNotificationStream.ts — 通知 SSE 单例订阅
 *
 * MainLayout 在移动端顶栏与桌面端展开/折叠侧栏多处挂载 NotificationBell；
 * 若每个组件实例独立建立 SSE 连接，会导致同一标签页维持多条长连接并重复重连。
 * 本模块将 SSE 生命周期收口为引用计数单例，并带指数退避与鉴权失败熔断。
 */

import { useEffect, useSyncExternalStore } from 'react';
import { notificationsApi } from '../../services/api';

interface StreamState {
  unreadCount: number;
  isConnected: boolean;
}

const INITIAL_RETRY_MS = 3000;
const MAX_RETRY_MS = 60000;

let state: StreamState = { unreadCount: 0, isConnected: false };
const listeners = new Set<() => void>();

let refCount = 0;
let controller: AbortController | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = INITIAL_RETRY_MS;
let authBlocked = false;

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function setState(partial: Partial<StreamState>) {
  if (
    (partial.unreadCount === undefined || partial.unreadCount === state.unreadCount) &&
    (partial.isConnected === undefined || partial.isConnected === state.isConnected)
  ) {
    return;
  }
  state = { ...state, ...partial };
  emit();
}

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

async function connect() {
  if (refCount <= 0 || authBlocked || controller) return;

  const currentController = new AbortController();
  controller = currentController;

  try {
    const response = await notificationsApi.stream({ signal: currentController.signal });
    if (refCount <= 0 || currentController.signal.aborted) return;

    if (response.status === 401 || response.status === 403) {
      authBlocked = true;
      setState({ isConnected: false });
      return;
    }

    if (!response.ok) {
      throw new Error(`SSE connection failed: ${response.status}`);
    }

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('No response body');
    }

    retryDelay = INITIAL_RETRY_MS;
    setState({ isConnected: true });

    const decoder = new TextDecoder();
    let buffer = '';

    for (;;) {
      const { done, value } = await reader.read();
      if (done || currentController.signal.aborted || refCount <= 0) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      for (let i = 0; i < lines.length - 1; i++) {
        const trimmedLine = lines[i]?.trim();
        if (trimmedLine?.startsWith('data:')) {
          const data = trimmedLine.substring(5).trim();
          try {
            const parsed = JSON.parse(data);
            if (typeof parsed.unreadCount === 'number') {
              setState({ unreadCount: parsed.unreadCount });
            }
          } catch {
            // 忽略非 JSON 心跳或格式异常帧
          }
        }
      }
      buffer = lines[lines.length - 1] || '';
    }

    reader.releaseLock();
  } catch {
    if (currentController.signal.aborted || refCount <= 0) return;
  } finally {
    if (controller === currentController) {
      controller = null;
    }
    if (refCount > 0 && !authBlocked && !currentController.signal.aborted) {
      setState({ isConnected: false });
      const delay = retryDelay;
      retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
      clearReconnectTimer();
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connect();
      }, delay);
    }
  }
}

function handleOnline() {
  if (refCount > 0 && !authBlocked && !state.isConnected) {
    retryDelay = INITIAL_RETRY_MS;
    clearReconnectTimer();
    void connect();
  }
}

function acquire() {
  refCount += 1;
  if (refCount === 1) {
    authBlocked = false;
    retryDelay = INITIAL_RETRY_MS;
    window.addEventListener('online', handleOnline);
    void connect();
  }
}

function release() {
  refCount = Math.max(0, refCount - 1);
  if (refCount === 0) {
    window.removeEventListener('online', handleOnline);
    clearReconnectTimer();
    if (controller) {
      controller.abort();
      controller = null;
    }
    setState({ isConnected: false });
  }
}

export async function refreshUnreadCount() {
  try {
    const res = await notificationsApi.getUnreadCount();
    if (res.data.success) {
      setState({ unreadCount: res.data.data?.count ?? 0 });
    }
  } catch {
    // 静默失败，保留当前缓存计数
  }
}

export function useNotificationStream() {
  const snapshot = useSyncExternalStore(
    (onStoreChange) => {
      listeners.add(onStoreChange);
      return () => listeners.delete(onStoreChange);
    },
    () => state,
    () => state
  );

  useEffect(() => {
    acquire();
    return () => release();
  }, []);

  return {
    unreadCount: snapshot.unreadCount,
    isConnected: snapshot.isConnected,
    refreshUnreadCount,
  };
}
