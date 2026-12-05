/**
 * ErrorBoundary.tsx — 全局与局部错误边界
 *
 * 捕获懒加载 chunk 失败（发版缓存错配）与子组件运行时异常，避免整树卸载白屏。
 */

import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';
import { Button } from './Button';

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

function isChunkLoadError(error: Error | null): boolean {
  if (!error) return false;
  const msg = error.message || '';
  return (
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('Loading chunk') ||
    error.name === 'ChunkLoadError'
  );
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  private handleReset = () => {
    this.setState({ hasError: false, error: null });
  };

  private handleReload = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.fallback) {
      return this.props.fallback;
    }

    const chunkError = isChunkLoadError(this.state.error);

    return (
      <div className="min-h-[240px] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-xl border bg-card p-6 text-center shadow-sm space-y-4">
          <div className="mx-auto w-12 h-12 rounded-full bg-destructive/10 text-destructive flex items-center justify-center">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-foreground">
              {chunkError ? '页面资源已更新' : '页面渲染遇到异常'}
            </h2>
            <p className="text-sm text-muted-foreground">
              {chunkError
                ? '检测到新版本发布，请刷新页面以加载最新资源。'
                : '当前视图出现意外错误，您可以尝试重新渲染或刷新页面。'}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2.5 pt-1">
            {!chunkError && (
              <Button variant="outline" size="sm" onClick={this.handleReset}>
                <RotateCcw className="h-4 w-4 mr-1.5" />
                重试
              </Button>
            )}
            <Button size="sm" onClick={this.handleReload}>
              <RefreshCw className="h-4 w-4 mr-1.5" />
              刷新页面
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
