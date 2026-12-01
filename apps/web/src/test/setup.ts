/**
 * setup.ts — jsdom 缺失浏览器 API 的补齐
 *
 * jsdom 不实现 matchMedia，而 theme/响应式 hooks 在模块加载或首次挂载时直接调用；
 * 这里提供最小实现，避免测试因环境差异失败（不代表真实布局行为）。
 */

if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
