/**
 * useStats.ts — 仪表盘统计查询（首页、侧边栏、底部导航共用）
 *
 * 三处共用 queryKey ['stats']，queryFn 必须统一返回解包后的 DashboardStats。
 * 之前 Dashboard 直接返回 AxiosResponse、布局返回解包数据，先落入缓存的一方决定数据结构，
 * 导致 Dashboard 读 `.data.data` 为 undefined、概览全部显示 0。
 */
import { useQuery } from '@tanstack/react-query';
import { authApi } from '@/services/api';

export function useStats() {
  return useQuery({
    queryKey: ['stats'],
    queryFn: () => authApi.stats().then((r) => r.data.data),
    staleTime: 30000,
  });
}
