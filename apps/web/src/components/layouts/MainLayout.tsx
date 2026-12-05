/**
 * MainLayout.tsx
 * 主布局组件
 *
 * 功能:
 * - 响应式侧边栏（仅桌面端）
 * - 移动端底部导航
 * - PWA 安装提示
 * - 快捷键支持
 */

import { Outlet, Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/stores/auth';
import { useFileStore } from '@/stores/files';
import { useThemeStore, resolveTheme } from '@/stores/theme';
import { Button } from '@/components/ui/Button';
import { StorageBar } from '@/components/files/StorageBar';
import { MobileBottomNav } from '@/components/layouts/MobileBottomNav';
import { PWAPrompt } from '@/components/ui/PWAInstallPrompt';
import { SWUpdatePrompt } from '@/components/ui/SWUpdatePrompt';
import { NotificationBell } from '@/components/notifications';
import { EmailVerificationBanner } from '@/components/auth/EmailVerificationBanner';
import { AIChatWidget } from '@/components/ai';
import { useQuery } from '@tanstack/react-query';
import { authApi } from '@/services/api';
import {
  LayoutDashboard,
  FolderOpen,
  Share2,
  Settings,
  LogOut,
  HardDrive,
  Trash2,
  Database,
  Shield,
  ShieldCheck,
  ChevronLeft,
  Keyboard,
  Upload,
  Download,
  Sun,
  Moon,
  Monitor,
  BarChart3,
  Star,
  Cpu,
  Tag,
  Users,
  Images,
  Video,
  Music,
  FileText,
} from 'lucide-react';
import { useState, useEffect } from 'react';
import { cn } from '@/utils';
import { KeyboardShortcutsDialog } from '@/components/ui/KeyboardShortcutsDialog';

interface NavItem {
  path: string;
  label: string;
  icon: typeof LayoutDashboard;
  exact: boolean;
}

interface NavGroup {
  id: string;
  label: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    id: 'workspace',
    label: '文件与媒体',
    items: [
      { path: '/', label: '概览', icon: LayoutDashboard, exact: true },
      { path: '/files', label: '文件', icon: FolderOpen, exact: false },
      { path: '/photos', label: '相册', icon: Images, exact: false },
      { path: '/videos', label: '视频', icon: Video, exact: false },
      { path: '/audio', label: '音频', icon: Music, exact: false },
      { path: '/documents', label: '文档', icon: FileText, exact: false },
      { path: '/starred', label: '收藏', icon: Star, exact: false },
      { path: '/tags', label: '标签', icon: Tag, exact: false },
    ],
  },
  {
    id: 'collab',
    label: '协作与分享',
    items: [
      { path: '/shares', label: '分享', icon: Share2, exact: false },
      { path: '/teams', label: '团队', icon: Users, exact: false },
      { path: '/permissions', label: '权限管理', icon: ShieldCheck, exact: false },
    ],
  },
  {
    id: 'tasks',
    label: '任务与存储',
    items: [
      { path: '/tasks', label: '上传任务', icon: Upload, exact: false },
      { path: '/downloads', label: '离线下载', icon: Download, exact: false },
      { path: '/analytics', label: '存储分析', icon: BarChart3, exact: false },
      { path: '/trash', label: '回收站', icon: Trash2, exact: false },
      { path: '/buckets', label: '存储桶', icon: Database, exact: false },
    ],
  },
  {
    id: 'system',
    label: '系统',
    items: [
      { path: '/ai-settings', label: 'AI 配置', icon: Cpu, exact: false },
      { path: '/settings', label: '设置', icon: Settings, exact: false },
    ],
  },
];

const adminNavItem: NavItem = { path: '/admin', label: '管理', icon: Shield, exact: false };

export default function MainLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout } = useAuthStore();
  const { theme, setTheme } = useThemeStore();
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [isHovering, setIsHovering] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState(false);

  const navGroups = NAV_GROUPS.map((group) =>
    group.id === 'system' && user?.role === 'admin' ? { ...group, items: [...group.items, adminNavItem] } : group
  );
  const allNavItems = navGroups.flatMap((g) => g.items);

  // 移动端快捷操作需保留当前所在目录，避免在子目录里点上传/新建时跳回根目录
  const currentFolderId = /^\/files\/([^/?#]+)/.exec(location.pathname)?.[1] ?? null;
  const filesActionUrl = (action: string) =>
    currentFolderId ? `/files/${currentFolderId}?action=${action}` : `/files?action=${action}`;

  const effectiveTheme = resolveTheme(theme);
  const themeTitle =
    theme === 'system'
      ? `当前主题: 跟随系统（${effectiveTheme === 'dark' ? '深色' : '浅色'}），点击切换为${effectiveTheme === 'dark' ? '浅色' : '深色'}`
      : `当前主题: ${theme === 'dark' ? '深色' : '浅色'}，点击切换为${effectiveTheme === 'dark' ? '浅色' : '深色'}`;

  const cycleTheme = () => {
    // 直接切到当前外观的相反值：每次点击都必然产生可见变化。
    // 旧逻辑是 light → dark → system 循环，当系统主题恰好等于当前外观时，
    // 会出现"点一下没反应"（system 与 light/dark 外观相同），容易被认为切换失效。
    setTheme(effectiveTheme === 'dark' ? 'light' : 'dark');
  };

  const getThemeIcon = () => {
    // 图标表达"当前模式"：跟随系统仍用显示器图标，手动模式用日/月
    if (theme === 'system') return Monitor;
    return effectiveTheme === 'dark' ? Moon : Sun;
  };

  const ThemeIcon = getThemeIcon();

  const { data: stats } = useQuery({
    queryKey: ['stats'],
    queryFn: () => authApi.stats().then((r) => r.data.data),
    staleTime: 30000,
  });
  const trashCount = stats?.trashCount ?? 0;

  const { canGoBack, goBack, goForward } = useFileStore();

  const isActive = (item: NavItem) =>
    item.exact ? location.pathname === item.path : location.pathname.startsWith(item.path);
  const currentNavLabel = allNavItems.find((item) => !item.exact && location.pathname.startsWith(item.path))?.label;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === '[') {
        e.preventDefault();
        const targetFolderId = goBack();
        if (targetFolderId !== null) {
          navigate(targetFolderId ? `/files/${targetFolderId}` : '/files');
        }
      }

      if ((e.metaKey || e.ctrlKey) && e.key === ']') {
        e.preventDefault();
        const targetFolderId = goForward();
        if (targetFolderId !== null) {
          navigate(targetFolderId ? `/files/${targetFolderId}` : '/files');
        }
      }

      if (e.key === '?' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setShowShortcuts(true);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [goBack, goForward, navigate]);

  // 移动端输入框聚焦时标记 body.mobile-keyboard-open，自动隐藏双层固定底栏
  useEffect(() => {
    let blurTimer: ReturnType<typeof setTimeout> | null = null;
    const isTextInput = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false;
      if (el.tagName === 'TEXTAREA') return true;
      if (el.tagName !== 'INPUT') return false;
      const type = (el as HTMLInputElement).type;
      return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file'].includes(type);
    };
    const onFocusIn = (e: FocusEvent) => {
      if (blurTimer) {
        clearTimeout(blurTimer);
        blurTimer = null;
      }
      if (isTextInput(e.target)) {
        document.body.classList.add('mobile-keyboard-open');
      }
    };
    const onFocusOut = () => {
      blurTimer = setTimeout(() => {
        if (!isTextInput(document.activeElement)) {
          document.body.classList.remove('mobile-keyboard-open');
        }
      }, 100);
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      if (blurTimer) clearTimeout(blurTimer);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.body.classList.remove('mobile-keyboard-open');
    };
  }, []);

  return (
    <div className="min-h-[100dvh] bg-background">
      {/* 移动端顶部栏 - 精简版 */}
      <div className="lg:hidden fixed top-0 left-0 right-0 z-overlay bg-background/95 backdrop-blur border-b px-3 py-2.5 flex items-center justify-between safe-top safe-x">
        <div className="flex items-center gap-2 min-w-0">
          {location.pathname.startsWith('/files') && canGoBack() && (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 -ml-1 flex-shrink-0"
              onClick={() => {
                const targetFolderId = goBack();
                if (targetFolderId !== null) {
                  navigate(targetFolderId ? `/files/${targetFolderId}` : '/files');
                }
              }}
            >
              <ChevronLeft className="h-5 w-5" />
            </Button>
          )}
          <div className="w-6 h-6 rounded bg-primary flex items-center justify-center flex-shrink-0">
            <HardDrive className="h-3.5 w-3.5 text-primary-foreground" />
          </div>
          <span className="font-bold text-sm truncate">
            {currentNavLabel && location.pathname !== '/' ? `${currentNavLabel} · OSSshelf` : 'OSSshelf'}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <NotificationBell />
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9 touch-target-sm"
            onClick={cycleTheme}
            title={themeTitle}
            aria-label={themeTitle}
          >
            <ThemeIcon className="h-4.5 w-4.5" />
          </Button>
        </div>
      </div>

      {/* 桌面端侧边栏 */}
      <aside
        className={cn(
          'hidden lg:flex fixed inset-y-0 left-0 z-sticky bg-card border-r flex-col transition-[width] duration-200 ease-in-out',
          isCollapsed ? 'w-16' : 'w-64',
          // B-09 修复：折叠态 hover 展开为浮层，加阴影明确层级，避免误认为内容区可点击
          isHovering && isCollapsed && 'w-64 shadow-2xl'
        )}
        onMouseEnter={() => setIsHovering(true)}
        onMouseLeave={() => setIsHovering(false)}
      >
        <div
          className={cn(
            'p-5 border-b flex items-center gap-2.5 flex-shrink-0',
            isCollapsed && !isHovering && 'justify-center px-3'
          )}
        >
          <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center shadow-sm flex-shrink-0">
            <HardDrive className="h-4 w-4 text-primary-foreground" />
          </div>
          {(!isCollapsed || isHovering) && (
            <div className="overflow-hidden">
              <h1 className="text-base font-bold leading-none whitespace-nowrap">OSSshelf</h1>
              <p className="text-xs text-muted-foreground mt-0.5 whitespace-nowrap">文件管理系统</p>
            </div>
          )}
        </div>

        <nav className={cn('flex-1 p-3 space-y-3 overflow-y-auto', isCollapsed && !isHovering && 'px-2 space-y-2')}>
          {navGroups.map((group, groupIdx) => {
            const showLabel = !isCollapsed || isHovering;
            return (
              <div key={group.id} className="space-y-0.5">
                {showLabel ? (
                  <p className="px-3 pb-1 text-[11px] font-medium text-muted-foreground/80 tracking-wide">
                    {group.label}
                  </p>
                ) : (
                  groupIdx > 0 && <div className="mx-2 my-1.5 border-t border-border/60" />
                )}
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = isActive(item);
                  const badge = item.path === '/trash' && trashCount > 0 ? trashCount : null;

                  return (
                    <Link
                      key={item.path}
                      to={item.path}
                      className={cn(
                        'flex items-center gap-3 rounded-lg transition-colors text-sm',
                        showLabel ? 'px-3 py-2' : 'px-2 py-2 justify-center',
                        active
                          ? 'bg-primary text-primary-foreground font-medium'
                          : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
                      )}
                      title={!showLabel ? item.label : undefined}
                    >
                      <Icon className="h-4 w-4 flex-shrink-0" />
                      {showLabel && (
                        <>
                          <span className="flex-1">{item.label}</span>
                          {badge && (
                            <span
                              className={cn(
                                'text-xs px-1.5 py-0.5 rounded-full font-medium min-w-[20px] text-center',
                                active
                                  ? 'bg-primary-foreground/20 text-primary-foreground'
                                  : 'bg-muted text-muted-foreground'
                              )}
                            >
                              {badge > 99 ? '99+' : badge}
                            </span>
                          )}
                        </>
                      )}
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className={cn('p-4 border-t space-y-4 flex-shrink-0', isCollapsed && !isHovering && 'px-2')}>
          {(!isCollapsed || isHovering) && <StorageBar used={user?.storageUsed || 0} quota={user?.storageQuota || 0} />}

          {(!isCollapsed || isHovering) && (
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-full bg-primary text-primary-foreground flex items-center justify-center font-semibold text-xs flex-shrink-0 select-none">
                {(user?.name || user?.email || '?').charAt(0).toUpperCase()}
              </div>
              <div className="flex-1 min-w-0 overflow-hidden">
                <p className="text-xs font-medium truncate leading-none">{user?.name || user?.email}</p>
                <p className="text-xs text-muted-foreground truncate mt-0.5">{user?.email}</p>
              </div>
              <NotificationBell align="left" direction="up" className="flex-shrink-0" />
            </div>
          )}

          {isCollapsed && !isHovering && (
            <div className="flex justify-center">
              <NotificationBell align="left" direction="up" />
            </div>
          )}

          <div className={cn('flex gap-2', isCollapsed && !isHovering && 'flex-col')}>
            {(!isCollapsed || isHovering) && (
              <Button
                variant="ghost"
                size="sm"
                className="flex-1"
                onClick={cycleTheme}
                title={themeTitle}
                aria-label={themeTitle}
              >
                <ThemeIcon className="h-3.5 w-3.5 mr-1.5" />
                {theme === 'light' ? '浅色' : theme === 'dark' ? '深色' : '系统'}
              </Button>
            )}

            {(!isCollapsed || isHovering) && (
              <Button variant="ghost" size="sm" className="flex-1" onClick={() => setShowShortcuts(true)}>
                <Keyboard className="h-3.5 w-3.5 mr-1.5" />
                快捷键
              </Button>
            )}

            {isCollapsed && !isHovering && (
              <Button
                variant="ghost"
                size="icon"
                className="w-full px-2"
                onClick={cycleTheme}
                title={themeTitle}
                aria-label={themeTitle}
              >
                <ThemeIcon className="h-4 w-4" />
              </Button>
            )}

            <Button
              variant="outline"
              size="sm"
              className={cn('flex-1', isCollapsed && !isHovering && 'w-full px-2')}
              onClick={logout}
            >
              <LogOut className={cn('h-3.5 w-3.5', (!isCollapsed || isHovering) && 'mr-1.5')} />
              {(!isCollapsed || isHovering) && '退出'}
            </Button>
          </div>
        </div>

        <button
          onClick={() => setIsCollapsed(!isCollapsed)}
          className="hidden lg:flex absolute -right-3 top-1/2 -translate-y-1/2 w-6 h-6 bg-card border rounded-full items-center justify-center shadow-sm hover:bg-accent transition-colors"
        >
          <ChevronLeft className={cn('h-3 w-3 transition-transform', isCollapsed && 'rotate-180')} />
        </button>
      </aside>

      <main
        className={cn(
          // B-10 修复：仅过渡 padding-left，避免 transition-all 引发的连锁重排抖动
          'app-main transition-[padding-left] duration-200',
          isCollapsed ? 'lg:pl-16' : 'lg:pl-64'
        )}
      >
        {/* 邮箱验证横幅放在内容区内：放在布局最外层会被移动端固定顶栏盖住 */}
        <EmailVerificationBanner />
        <PWAPrompt />
        <div className="p-4 lg:p-6 max-w-[1400px] mx-auto relative">
          <Outlet />
        </div>
      </main>

      <MobileBottomNav
        onUpload={() => navigate(filesActionUrl('upload'))}
        onNewFolder={() => navigate(filesActionUrl('new-folder'))}
      />

      <SWUpdatePrompt />

      <KeyboardShortcutsDialog isOpen={showShortcuts} onClose={() => setShowShortcuts(false)} />

      <AIChatWidget />
    </div>
  );
}
