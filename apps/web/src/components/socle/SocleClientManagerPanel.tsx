/**
 * SocleClientManagerPanel.tsx — 挂载 Socle 控制台托管的远程客户端管理组件
 *
 * 约束：
 * - 管理界面由 Socle 控制台提供并按版本加载，客户端只需把本组件放进任意页面；
 * - 通过同源 /api/socle 接口取元数据与数据（Bearer 令牌），不直连控制台；
 * - 已有旧版本自定义元素时保持已加载版本，由内置组件提示「更新管理组件」后刷新页面切换新版。
 */
import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import api from '@/services/api-client';
import { useAuthStore } from '@/stores/auth';
import { Button } from '@/components/ui/Button';

interface SocleManagerMeta {
  name: string;
  version: string;
  description: string;
  specVersion: string;
  scriptUrl: string;
  consoleUrl: string;
}

interface SocleClientElement extends HTMLElement {
  authToken?: string;
}

const API_BASE = `${(import.meta.env.VITE_API_URL || '').replace(/\/+$/, '')}/api/socle`;
const scriptPromises = new Map<string, Promise<void>>();
let definedVersion: string | null = null;

function loadManagerScript(src: string): Promise<void> {
  const cached = scriptPromises.get(src);
  if (cached) return cached;
  const promise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.dataset.socleClientManager = 'true';
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      scriptPromises.delete(src);
      reject(new Error('加载 Socle 客户端管理组件脚本失败，请检查控制台是否可访问'));
    };
    document.head.appendChild(script);
  });
  scriptPromises.set(src, promise);
  return promise;
}

async function ensureManagerElement(scriptUrl: string, version: string): Promise<string> {
  if (window.customElements.get('socle-client-manager')) {
    return definedVersion ?? version;
  }
  const url = new URL(scriptUrl, window.location.origin);
  url.searchParams.set('v', version);
  await loadManagerScript(url.toString());
  if (!window.customElements.get('socle-client-manager')) {
    throw new Error('Socle 客户端管理组件未正确注册');
  }
  definedVersion = version;
  return version;
}

export function SocleClientManagerPanel() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const token = useAuthStore(state => state.token);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; message?: string }>({
    status: 'loading',
  });

  useEffect(() => {
    let cancelled = false;
    let element: SocleClientElement | null = null;
    async function mount() {
      setState({ status: 'loading' });
      try {
        const response = await api.get<{ success: boolean; data: SocleManagerMeta }>('/api/socle/manager');
        const meta = response.data.data;
        const loadedVersion = await ensureManagerElement(meta.scriptUrl, meta.version);
        if (cancelled) return;
        const host = containerRef.current;
        if (!host) return;
        host.replaceChildren();
        element = document.createElement('socle-client-manager') as SocleClientElement;
        element.setAttribute('api-base', API_BASE);
        element.setAttribute('manager-version', loadedVersion);
        element.authToken = token ?? '';
        host.appendChild(element);
        setState({ status: 'ready' });
      } catch (error) {
        if (!cancelled) {
          const message =
            (error as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message ||
            (error instanceof Error ? error.message : '加载 Socle 客户端管理组件失败');
          setState({ status: 'error', message });
        }
      }
    }
    void mount();
    return () => {
      cancelled = true;
      element?.remove();
    };
  }, [attempt, token]);

  return (
    <div>
      {state.status === 'loading' ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border bg-card/60 py-16 text-sm text-muted-foreground">
          <Loader2 className="h-6 w-6 animate-spin" />
          正在加载 Socle 客户端管理组件…
        </div>
      ) : null}
      {state.status === 'error' ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-5 py-10 text-center">
          <p className="text-sm font-medium text-destructive">{state.message || '加载 Socle 客户端管理组件失败'}</p>
          <Button variant="outline" size="sm" onClick={() => setAttempt(value => value + 1)}>
            重试
          </Button>
        </div>
      ) : null}
      <div ref={containerRef} hidden={state.status !== 'ready'} />
    </div>
  );
}
