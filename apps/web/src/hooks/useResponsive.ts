/**
 * useResponsive.ts
 * 响应式布局 Hook
 *
 * 功能:
 * - 检测屏幕尺寸
 * - 判断设备类型
 * - 提供断点信息
 */

import { useState, useEffect, useSyncExternalStore } from 'react';

export interface ResponsiveInfo {
  isMobile: boolean;
  isTablet: boolean;
  isDesktop: boolean;
  width: number;
  height: number;
  orientation: 'portrait' | 'landscape';
  breakpoint: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';
}

const BREAKPOINTS = {
  xs: 0,
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
  '2xl': 1536,
};

function getBreakpoint(width: number): ResponsiveInfo['breakpoint'] {
  if (width >= BREAKPOINTS['2xl']) return '2xl';
  if (width >= BREAKPOINTS.xl) return 'xl';
  if (width >= BREAKPOINTS.lg) return 'lg';
  if (width >= BREAKPOINTS.md) return 'md';
  if (width >= BREAKPOINTS.sm) return 'sm';
  return 'xs';
}

function buildResponsiveInfo(width: number, height: number): ResponsiveInfo {
  return {
    isMobile: width < BREAKPOINTS.md,
    isTablet: width >= BREAKPOINTS.md && width < BREAKPOINTS.lg,
    isDesktop: width >= BREAKPOINTS.lg,
    width,
    height,
    orientation: width > height ? 'landscape' : 'portrait',
    breakpoint: getBreakpoint(width),
  };
}

const SERVER_SNAPSHOT: ResponsiveInfo = buildResponsiveInfo(1024, 768);

let currentSnapshot: ResponsiveInfo =
  typeof window !== 'undefined' ? buildResponsiveInfo(window.innerWidth, window.innerHeight) : SERVER_SNAPSHOT;
const responsiveListeners = new Set<() => void>();
let isListening = false;

function handleGlobalResize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (width === currentSnapshot.width && height === currentSnapshot.height) return;
  currentSnapshot = buildResponsiveInfo(width, height);
  for (const listener of responsiveListeners) {
    listener();
  }
}

function subscribeResponsive(listener: () => void) {
  responsiveListeners.add(listener);
  if (!isListening && typeof window !== 'undefined') {
    isListening = true;
    window.addEventListener('resize', handleGlobalResize);
    const mediaQuery = window.matchMedia('(orientation: portrait)');
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleGlobalResize);
    } else {
      mediaQuery.addListener(handleGlobalResize);
    }
  }
  return () => {
    responsiveListeners.delete(listener);
  };
}

/** 单例订阅窗口尺寸与断点，避免列表项内调用时挂载大量重复 resize 监听器 */
export function useResponsive(): ResponsiveInfo {
  return useSyncExternalStore(
    subscribeResponsive,
    () => currentSnapshot,
    () => SERVER_SNAPSHOT
  );
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window !== 'undefined') {
      return window.matchMedia(query).matches;
    }
    return false;
  });

  useEffect(() => {
    const mediaQuery = window.matchMedia(query);
    const handler = (e: MediaQueryListEvent) => setMatches(e.matches);

    setMatches(mediaQuery.matches);
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handler);
      return () => mediaQuery.removeEventListener('change', handler);
    }
    mediaQuery.addListener(handler);
    return () => mediaQuery.removeListener(handler);
  }, [query]);

  return matches;
}

export function useIsMobile(): boolean {
  return useMediaQuery('(max-width: 767px)');
}
