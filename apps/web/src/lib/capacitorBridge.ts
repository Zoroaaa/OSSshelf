/**
 * capacitorBridge.ts — Capacitor Android 壳运行时桥接
 *
 * 通过 window.Capacitor 探测原生环境（Web 端零额外依赖）：
 * 1. 深浅色主题切换时同步原生状态栏配色与文字对比度；
 * 2. 拦截 Android 物理返回键：优先返回路由历史，仅在根页面退出应用。
 */

interface CapacitorStatusBarPlugin {
  setStyle?: (options: { style: 'DARK' | 'LIGHT' }) => Promise<void>;
  setBackgroundColor?: (options: { color: string }) => Promise<void>;
}

interface CapacitorAppPlugin {
  addListener?: (
    eventName: 'backButton',
    listener: (event: { canGoBack: boolean }) => void
  ) => Promise<{ remove: () => Promise<void> }> | { remove: () => void };
  exitApp?: () => Promise<void>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: {
    StatusBar?: CapacitorStatusBarPlugin;
    App?: CapacitorAppPlugin;
  };
}

function getCapacitor(): CapacitorGlobal | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
}

export function syncCapacitorStatusBar(effectiveTheme: 'light' | 'dark'): void {
  const cap = getCapacitor();
  if (!cap?.isNativePlatform?.()) return;

  const statusBar = cap.Plugins?.StatusBar;
  if (!statusBar) return;

  try {
    // Capacitor StatusBar: DARK 表示深色背景浅色图标，LIGHT 表示浅色背景深色图标
    void statusBar.setStyle?.({ style: effectiveTheme === 'dark' ? 'DARK' : 'LIGHT' });
    void statusBar.setBackgroundColor?.({ color: effectiveTheme === 'dark' ? '#090d16' : '#ffffff' });
  } catch {
    // 非支持平台或旧版壳忽略
  }
}

export function setupCapacitorBackButton(hasOpenDialog: () => boolean): () => void {
  const cap = getCapacitor();
  if (!cap?.isNativePlatform?.()) return () => {};

  const appPlugin = cap.Plugins?.App;
  if (!appPlugin?.addListener) return () => {};

  let handle: { remove: () => void | Promise<void> } | null = null;
  let disposed = false;

  const maybeHandle = appPlugin.addListener('backButton', ({ canGoBack }) => {
    // 有弹窗打开时先尝试触发 Escape 关闭弹窗，避免直接退出页面
    if (hasOpenDialog()) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return;
    }

    if (canGoBack && window.location.pathname !== '/' && window.location.pathname !== '/login') {
      window.history.back();
      return;
    }

    void appPlugin.exitApp?.();
  });

  if (maybeHandle && typeof (maybeHandle as Promise<unknown>).then === 'function') {
    void (maybeHandle as Promise<{ remove: () => Promise<void> }>).then((resolved) => {
      if (disposed) {
        void resolved.remove();
      } else {
        handle = resolved;
      }
    });
  } else if (maybeHandle) {
    handle = maybeHandle as { remove: () => void };
  }

  return () => {
    disposed = true;
    if (handle) {
      void handle.remove();
      handle = null;
    }
  };
}
