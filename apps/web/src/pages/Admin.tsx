/**
 * Admin.tsx
 * 管理员面板页面
 *
 * 功能:
 * - 用户管理（列表、禁用、删除）
 * - 注册配置管理
 * - 邀请码管理
 * - 系统统计与审计日志
 */

import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { adminApi, type AdminUser } from '@/services/api';
import { useAuthStore } from '@/stores/auth';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { useToast } from '@/components/ui/useToast';
import { confirmAction } from '@/components/ui/useConfirm';
import { useResponsive } from '@/hooks/useResponsive';
import { formatBytes, formatDate } from '@/utils';
import { cn } from '@/utils';
import { EmailConfig } from '@/components/admin/EmailConfig';
import { StorageAuditTab } from '@/components/admin/StorageAuditTab';
import { CorsConfigTab } from '@/components/admin/CorsConfigTab';
import { SocleClientManagerPanel } from '@/components/socle/SocleClientManagerPanel';
import {
  Users,
  Shield,
  Trash2,
  Edit3,
  Save,
  X,
  Plus,
  Copy,
  Key,
  UserCheck,
  Server,
  Database,
  FileText,
  FolderOpen,
  Loader2,
  ToggleLeft,
  ToggleRight,
  Mail,
  Clock,
  Brain,
  HardDrive,
  Bell,
  Send,
  Globe,
  Boxes,
} from 'lucide-react';

type TabKey =
  | 'users'
  | 'registration'
  | 'email'
  | 'cors'
  | 'audit'
  | 'stats'
  | 'ai-trace'
  | 'storage-audit'
  | 'alerts'
  | 'socle';

export default function Admin() {
  const { user: currentUser } = useAuthStore();
  const { tab: urlTab } = useParams<{ tab?: string }>();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<TabKey>((urlTab as TabKey) || 'users');

  const handleTabChange = (tabKey: TabKey) => {
    setActiveTab(tabKey);
    navigate(`/admin/${tabKey}`, { replace: true });
  };

  if (currentUser?.role !== 'admin') {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Card className="max-w-md">
          <CardContent className="pt-6 text-center">
            <Shield className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
            <h2 className="text-lg font-semibold mb-2">需要管理员权限</h2>
            <p className="text-sm text-muted-foreground">您没有权限访问此页面</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const tabs: { key: TabKey; label: string; icon: React.ElementType }[] = [
    { key: 'users', label: '用户管理', icon: Users },
    { key: 'registration', label: '注册控制', icon: Key },
    { key: 'email', label: '邮件配置', icon: Mail },
    { key: 'cors', label: '跨域配置', icon: Globe },
    { key: 'audit', label: '审计日志', icon: FileText },
    { key: 'stats', label: '系统统计', icon: Server },
    { key: 'ai-trace', label: 'AI 执行日志', icon: Brain },
    { key: 'storage-audit', label: '存储审计', icon: HardDrive },
    { key: 'alerts', label: '告警测试', icon: Bell },
    { key: 'socle', label: 'Socle 管理', icon: Boxes },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl lg:text-2xl font-bold">管理员面板</h1>
        <p className="text-muted-foreground text-sm mt-0.5">系统管理与配置</p>
      </div>

      <div className="flex gap-1 p-1 bg-muted/50 rounded-lg overflow-x-auto no-scrollbar w-full sm:w-fit">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.key}
              onClick={() => handleTabChange(tab.key)}
              className={cn(
                'flex items-center gap-2 px-3 sm:px-4 py-2 rounded-md text-sm font-medium transition-colors whitespace-nowrap flex-shrink-0',
                activeTab === tab.key
                  ? 'bg-background shadow-sm text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <Icon className="h-4 w-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === 'users' && <UsersTab />}
      {activeTab === 'registration' && <RegistrationTab />}
      {activeTab === 'email' && <EmailConfig />}
      {activeTab === 'cors' && <CorsConfigTab />}
      {activeTab === 'audit' && <AuditLogTab />}
      {activeTab === 'stats' && <StatsTab />}
      {activeTab === 'ai-trace' && <AITraceTab />}
      {activeTab === 'storage-audit' && <StorageAuditTab />}
      {activeTab === 'alerts' && <AlertTestTab />}
      {activeTab === 'socle' && (
        <div className="space-y-4">
          <div>
            <h2 className="text-base font-semibold">Socle 客户端管理与组件包</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              查看 Socle 组件包集成情况与版本，在线安装、更新和卸载声明式组件包；管理页面本身由 Socle
              控制台托管并支持自更新。
            </p>
          </div>
          <SocleClientManagerPanel />
        </div>
      )}
    </div>
  );
}

function AlertTestTab() {
  const { toast } = useToast();

  const testMutation = useMutation({
    mutationFn: () => adminApi.testCronAlert(),
    onSuccess: (res) => {
      toast({
        title: '测试告警已发送',
        description: res.data.data?.message ?? '请检查 Telegram 是否收到消息',
      });
    },
    onError: (error: any) => {
      // 服务端会区分「前置条件缺失」与「Telegram 发送失败」，原样展示
      toast({
        title: '测试告警发送失败',
        description: error.response?.data?.error?.message || '请求失败，请查看 Worker 日志',
        variant: 'destructive',
      });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Telegram 告警测试</CardTitle>
        <CardDescription>
          调用与每日 cron 完全相同的发送链路，向 ALERT_TG_CHAT_ID 对应会话发送一条测试消息。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="text-sm text-muted-foreground space-y-1">
          <p>
            依赖 Worker Secret <code className="text-xs bg-muted px-1 py-0.5 rounded">ALERT_TG_BOT_TOKEN</code>{' '}
            与环境变量 <code className="text-xs bg-muted px-1 py-0.5 rounded">ALERT_TG_CHAT_ID</code>。
          </p>
          <p>失败时会展示 Telegram 返回的具体原因，例如 chat not found、not enough rights。</p>
        </div>
        <Button onClick={() => testMutation.mutate()} disabled={testMutation.isPending}>
          {testMutation.isPending ? (
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          ) : (
            <Send className="h-4 w-4 mr-2" />
          )}
          {testMutation.isPending ? '发送中…' : '发送测试告警'}
        </Button>
      </CardContent>
    </Card>
  );
}

// 配额以字节存储，换算为 GB 显示时保留最多两位小数，避免 1.5GB 被四舍五入成 2
function formatQuotaGB(bytes: number): string {
  return String(parseFloat((bytes / 1024 ** 3).toFixed(2)));
}

function UsersTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user: currentUser, updateUser } = useAuthStore();
  const { isMobile } = useResponsive();
  const [editingUser, setEditingUser] = useState<AdminUser | null>(null);
  const [editForm, setEditForm] = useState<{
    name: string;
    role: 'admin' | 'user';
    storageQuota: string;
    newPassword: string;
  }>({ name: '', role: 'user', storageQuota: '', newPassword: '' });

  const { data: users = [], isLoading } = useQuery({
    queryKey: ['admin', 'users'],
    queryFn: () => adminApi.listUsers().then((r) => r.data.data ?? []),
  });

  const patchMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Parameters<typeof adminApi.patchUser>[1] }) =>
      adminApi.patchUser(id, data),
    onSuccess: (_, variables) => {
      toast({ title: '用户已更新' });
      queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
      if (variables.id === currentUser?.id) {
        if (variables.data.storageQuota !== undefined && variables.data.storageQuota !== null) {
          updateUser({ storageQuota: variables.data.storageQuota });
        }
        if (variables.data.name !== undefined) {
          updateUser({ name: variables.data.name });
        }
      }
      setEditingUser(null);
    },
    onError: (e: any) =>
      toast({ title: '更新失败', description: e.response?.data?.error?.message, variant: 'destructive' }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => adminApi.deleteUser(id),
    onSuccess: () => {
      toast({ title: '用户已删除' });
      queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
    },
    onError: (e: any) => {
      const err = e.response?.data?.error;
      // 仍拥有团队时后端返回 U203，这里直接把原因和下一步操作告知管理员
      const hint = err?.code === 'U203' ? '。请让该用户先在「团队」页面把所有权转给其他成员' : '';
      toast({
        title: '删除失败',
        description: `${err?.message ?? '操作失败'}${hint}`,
        variant: 'destructive',
      });
    },
  });

  // 删除用户改用全局确认弹窗，替代原先手写的覆盖层
  const handleDeleteUser = async (userId: string, userName: string) => {
    const ok = await confirmAction({
      title: '确认删除用户',
      description: `此操作将永久删除用户「${userName}」及其所有数据，且不可恢复。`,
      level: 'danger',
      confirmText: '确认删除',
    });
    if (!ok) return;
    deleteMutation.mutate(userId);
  };

  const startEdit = (user: AdminUser) => {
    setEditingUser(user);
    setEditForm({
      name: user.name || '',
      role: user.role,
      storageQuota:
        user.storageQuota && user.storageQuota < 999999 * 1024 ** 3
          ? formatQuotaGB(user.storageQuota)
          : '',
      newPassword: '',
    });
  };

  const saveEdit = () => {
    if (!editingUser) return;
    const quotaRaw = editForm.storageQuota.trim();
    let storageQuota: number;
    if (quotaRaw === '') {
      // 留空表示不限制，沿用后端约定的哨兵值
      storageQuota = 999999999 * 1024 ** 3;
    } else {
      const quotaGB = parseFloat(quotaRaw);
      // 非法值（负数、非有限数等）直接提示，不再静默落哨兵值
      if (!Number.isFinite(quotaGB) || quotaGB < 0) {
        toast({
          title: '存储配额无效',
          description: '请输入大于或等于 0 的有效数字，留空表示不限制',
          variant: 'destructive',
        });
        return;
      }
      storageQuota = Math.round(quotaGB * 1024 ** 3);
    }
    const trimmedPassword = editForm.newPassword.trim();
    const data: Parameters<typeof adminApi.patchUser>[1] = {
      name: editForm.name || undefined,
      role: editForm.role,
      storageQuota,
      newPassword: trimmedPassword || undefined,
    };
    patchMutation.mutate({ id: editingUser.id, data });
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-blue-500/10 flex items-center justify-center">
            <Users className="h-4 w-4 text-blue-500" />
          </div>
          <div>
            <CardTitle className="text-base">用户列表</CardTitle>
            <CardDescription>管理系统中的所有用户</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : users.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground">暂无用户</div>
        ) : (
          <div className="divide-y">
            {(users as AdminUser[]).map((user) => (
              <div key={user.id} className="py-4 first:pt-0 last:pb-0">
                {editingUser?.id === user.id ? (
                  <div className="space-y-3 bg-muted/30 p-4 rounded-lg">
                    <div className={cn('grid gap-3', isMobile ? 'grid-cols-1' : 'grid-cols-2')}>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium">昵称</label>
                        <Input
                          value={editForm.name}
                          onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                          placeholder="显示名称"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium">角色</label>
                        <select
                          value={editForm.role}
                          onChange={(e) => setEditForm((f) => ({ ...f, role: e.target.value as 'admin' | 'user' }))}
                          className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                        >
                          <option value="user">普通用户</option>
                          <option value="admin">管理员</option>
                        </select>
                      </div>
                    </div>
                    <div className={cn('grid gap-3', isMobile ? 'grid-cols-1' : 'grid-cols-2')}>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium">存储配额 (GB)</label>
                        <Input
                          type="number"
                          value={editForm.storageQuota}
                          onChange={(e) => setEditForm((f) => ({ ...f, storageQuota: e.target.value }))}
                          placeholder="留空则不限制"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium">新密码</label>
                        <Input
                          type="password"
                          value={editForm.newPassword}
                          onChange={(e) => setEditForm((f) => ({ ...f, newPassword: e.target.value }))}
                          placeholder="留空则不修改"
                        />
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" onClick={saveEdit} disabled={patchMutation.isPending}>
                        {patchMutation.isPending ? (
                          <Loader2 className="h-4 w-4 animate-spin mr-1" />
                        ) : (
                          <Save className="h-4 w-4 mr-1" />
                        )}
                        保存
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setEditingUser(null)}>
                        <X className="h-4 w-4 mr-1" /> 取消
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className={cn('flex items-center gap-3', isMobile && 'flex-col items-start')}>
                    <div className="flex items-center gap-3 flex-1 min-w-0 w-full">
                      <div className="w-10 h-10 rounded-full bg-primary text-primary-foreground flex items-center justify-center font-semibold text-sm flex-shrink-0">
                        {(user.name || user.email).charAt(0).toUpperCase()}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-sm truncate">{user.name || user.email}</span>
                          {user.role === 'admin' && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-primary/10 text-primary">
                              管理员
                            </span>
                          )}
                        </div>
                        <div
                          className={cn(
                            'flex items-center gap-3 text-xs text-muted-foreground mt-0.5',
                            isMobile ? 'flex-wrap' : 'flex-nowrap'
                          )}
                        >
                          <span className="flex items-center gap-1 truncate">
                            <Mail className="h-3 w-3 flex-shrink-0" />
                            <span className="truncate">{user.email}</span>
                          </span>
                          <span className="flex-shrink-0">
                            {formatBytes(user.storageUsed)} /{' '}
                            {user.storageQuota && user.storageQuota < 999999 * 1024 ** 3
                              ? formatBytes(user.storageQuota)
                              : '无限制'}
                          </span>
                          <span className="flex-shrink-0">{user.fileCount} 文件</span>
                        </div>
                      </div>
                    </div>
                    <div className={cn('flex items-center gap-1', isMobile && 'w-full justify-end')}>
                      <Button variant="ghost" size="icon" onClick={() => startEdit(user)}>
                        <Edit3 className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-red-500 hover:text-red-600"
                        onClick={() => handleDeleteUser(user.id, user.name || user.email)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

      </CardContent>
    </Card>
  );
}

// ════════════════════════════════════════════════════════════════
// AI 执行日志 Tab（可观测性）
// ════════════════════════════════════════════════════════════════

function AITraceTab() {
  const { isMobile } = useResponsive();
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [selectedTrace, setSelectedTrace] = useState<string | null>(null);

  const { data: tracesData, isLoading } = useQuery({
    queryKey: ['admin', 'ai-traces', page, statusFilter],
    queryFn: () =>
      adminApi
        .aiTraceList({ page, limit: 20, ...(statusFilter !== 'all' ? { status: statusFilter } : {}) })
        .then((r) => r.data.data),
  });

  const traces = tracesData?.items ?? [];
  const total = tracesData?.total ?? 0;
  const totalPages = Math.ceil(total / 20);

  const STATUS_CONFIG: Record<string, { label: string; color: string }> = {
    running: { label: '执行中', color: 'bg-blue-500/10 text-blue-500 border-blue-200 dark:border-blue-800' },
    completed: { label: '已完成', color: 'bg-green-500/10 text-green-500 border-green-200 dark:border-green-800' },
    error: { label: '错误', color: 'bg-red-500/10 text-red-500 border-red-200 dark:border-red-800' },
    aborted: { label: '已中止', color: 'bg-gray-500/10 text-gray-500 border-gray-200 dark:border-gray-700' },
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className={cn('flex items-center gap-3', isMobile && 'flex-col items-start')}>
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-violet-500/10 flex items-center justify-center">
                <Brain className="h-4 w-4 text-violet-500" />
              </div>
              <div>
                <CardTitle className="text-base">AI Agent 执行日志</CardTitle>
                <CardDescription>追踪 AI 对话的完整执行过程</CardDescription>
              </div>
            </div>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className={cn('h-9 rounded-md border border-input bg-background px-3 py-1 text-sm', isMobile && 'w-full')}
            >
              <option value="all">全部状态</option>
              <option value="running">执行中</option>
              <option value="completed">已完成</option>
              <option value="error">错误</option>
              <option value="aborted">已中止</option>
            </select>
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : traces.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground text-sm">暂无 AI 执行记录</div>
          ) : (
            <div className="space-y-2">
              {traces.map((trace) => {
                const statusKey = (trace.status || 'completed') as keyof typeof STATUS_CONFIG;
                const statusConfig: { label: string; color: string } = STATUS_CONFIG[statusKey]!;
                return (
                  <div
                    key={trace.id}
                    onClick={() => setSelectedTrace(selectedTrace === trace.id ? null : trace.id)}
                    className={cn(
                      'p-3 rounded-lg border cursor-pointer transition-all hover:shadow-sm',
                      statusConfig.color,
                      selectedTrace === trace.id && 'ring-2 ring-violet-400'
                    )}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{trace.query}</p>
                        <div className="flex items-center gap-3 mt-1.5 text-xs text-muted-foreground">
                          <span>{trace.userName || trace.userId}</span>
                          <span>{trace.modelId}</span>
                          <span>{trace.toolCallCount} 次工具调用</span>
                          <span>{formatDuration(trace.durationMs)}</span>
                          {trace.hasPlan && <span className="text-violet-500">📋 有计划</span>}
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <span className={cn('text-xs px-2 py-0.5 rounded-full', statusConfig.color)}>
                          {statusConfig.label}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {new Date(trace.createdAt).toLocaleString()}
                        </span>
                      </div>
                    </div>

                    {selectedTrace === trace.id && <AITraceDetailPanel traceId={trace.traceId} />}
                  </div>
                );
              })}
            </div>
          )}

          {totalPages > 1 && (
            <div className="flex items-center justify-center gap-2 mt-4">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
              >
                上一页
              </Button>
              <span className="text-sm text-muted-foreground">
                {page} / {totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page === totalPages}
              >
                下一页
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ═══ Trace 详情面板 ═══

function AITraceDetailPanel({ traceId }: { traceId: string }) {
  const { data: detail, isLoading } = useQuery({
    queryKey: ['admin', 'ai-trace-detail', traceId],
    queryFn: () => adminApi.aiTraceDetail(traceId).then((r) => r.data.data),
    enabled: !!traceId,
  });

  if (isLoading) {
    return (
      <div className="mt-3 p-3 bg-muted/30 rounded-lg flex items-center justify-center">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!detail) return null;

  return (
    <div className="mt-3 space-y-3 border-t pt-3">
      {/* Token 用量 */}
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="p-2 bg-muted/30 rounded">
          <div className="text-lg font-semibold">{detail.tokenUsage.input}</div>
          <div className="text-xs text-muted-foreground">输入 Token</div>
        </div>
        <div className="p-2 bg-muted/30 rounded">
          <div className="text-lg font-semibold">{detail.tokenUsage.output}</div>
          <div className="text-xs text-muted-foreground">输出 Token</div>
        </div>
        <div className="p-2 bg-muted/30 rounded">
          <div className="text-lg font-semibold">{formatDuration(detail.durationMs)}</div>
          <div className="text-xs text-muted-foreground">总耗时</div>
        </div>
      </div>

      {/* 计划信息 */}
      {detail.plan && (
        <div className="p-3 bg-violet-50/50 dark:bg-violet-950/20 rounded-lg">
          <div className="text-xs font-medium text-violet-600 dark:text-violet-400 mb-2">📋 执行计划</div>
          <div className="text-sm mb-2">{detail.plan.goal}</div>
          <div className="space-y-1">
            {detail.plan.steps.map((step) => (
              <div key={step.id} className="flex items-center gap-2 text-xs">
                <span
                  className={cn(
                    'w-2 h-2 rounded-full',
                    step.status === 'done'
                      ? 'bg-green-500'
                      : step.status === 'running'
                        ? 'bg-blue-500 animate-pulse'
                        : step.status === 'skipped'
                          ? 'bg-gray-400'
                          : 'bg-gray-300'
                  )}
                />
                <span className={step.status === 'skipped' ? 'line-through text-muted-foreground' : ''}>
                  {step.description}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 工具调用链路 */}
      {detail.toolCalls && detail.toolCalls.length > 0 && (
        <div>
          <div className="text-xs font-medium text-muted-foreground mb-2">工具调用链路 ({detail.toolCalls.length})</div>
          <div className="space-y-1.5 max-h-60 overflow-y-auto">
            {detail.toolCalls.map((tc, idx) => (
              <div
                key={idx}
                className={cn(
                  'flex items-center gap-2 p-2 rounded text-xs border-l-2',
                  tc.status === 'success'
                    ? 'border-green-400 bg-green-50/30 dark:bg-green-950/10'
                    : 'border-red-400 bg-red-50/30 dark:bg-red-950/10'
                )}
              >
                <span className="font-mono font-medium text-violet-600 dark:text-violet-400 min-w-[120px] truncate">
                  {tc.name}
                </span>
                <span className="text-muted-foreground flex-1 truncate">{JSON.stringify(tc.args)?.slice(0, 60)}</span>
                <span className="text-muted-foreground">{formatDuration(tc.durationMs)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 召回的记忆 */}
      {detail.memoryRecalled && detail.memoryRecalled.length > 0 && (
        <div className="p-2 bg-amber-50/50 dark:bg-amber-950/20 rounded-lg">
          <div className="text-xs font-medium text-amber-600 dark:text-amber-400 mb-1">🧠 召回记忆</div>
          <ul className="space-y-0.5">
            {detail.memoryRecalled.map((mem, i) => (
              <li key={i} className="text-xs text-muted-foreground pl-2">
                • {mem}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.floor((ms % 60000) / 1000)}s`;
}

function RegistrationTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [newCodeCount, setNewCodeCount] = useState(1);

  const { data: regConfig, isLoading } = useQuery({
    queryKey: ['admin', 'registration'],
    queryFn: () => adminApi.getRegistration().then((r) => r.data.data),
  });

  const setRegMutation = useMutation({
    mutationFn: (data: Parameters<typeof adminApi.setRegistration>[0]) => adminApi.setRegistration(data),
    onSuccess: () => {
      toast({ title: '设置已更新' });
      queryClient.invalidateQueries({ queryKey: ['admin', 'registration'] });
    },
    onError: (e: any) =>
      toast({ title: '更新失败', description: e.response?.data?.error?.message, variant: 'destructive' }),
  });

  const genCodesMutation = useMutation({
    mutationFn: (count: number) => adminApi.generateCodes(count),
    onSuccess: (res) => {
      const codes = res.data.data?.codes ?? [];
      toast({ title: `已生成 ${codes.length} 个邀请码` });
      queryClient.invalidateQueries({ queryKey: ['admin', 'registration'] });
    },
    onError: (e: any) =>
      toast({ title: '生成失败', description: e.response?.data?.error?.message, variant: 'destructive' }),
  });

  const revokeCodeMutation = useMutation({
    mutationFn: (code: string) => adminApi.revokeCode(code),
    onSuccess: () => {
      toast({ title: '邀请码已撤销' });
      queryClient.invalidateQueries({ queryKey: ['admin', 'registration'] });
    },
    onError: (e: any) =>
      toast({ title: '撤销失败', description: e.response?.data?.error?.message, variant: 'destructive' }),
  });

  const copyCode = (code: string) => {
    navigator.clipboard.writeText(code);
    toast({ title: '已复制邀请码' });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-purple-500/10 flex items-center justify-center">
              <Key className="h-4 w-4 text-purple-500" />
            </div>
            <div>
              <CardTitle className="text-base">注册控制</CardTitle>
              <CardDescription>管理用户注册方式和邀请码</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="flex items-center justify-between p-4 rounded-lg border">
            <div className="flex items-center gap-3">
              {regConfig?.open ? (
                <ToggleRight className="h-5 w-5 text-emerald-500" />
              ) : (
                <ToggleLeft className="h-5 w-5 text-muted-foreground" />
              )}
              <div>
                <p className="text-sm font-medium">开放注册</p>
                <p className="text-xs text-muted-foreground">允许新用户注册账号</p>
              </div>
            </div>
            <Button
              variant={regConfig?.open ? 'default' : 'outline'}
              size="sm"
              onClick={() => setRegMutation.mutate({ open: !regConfig?.open })}
              disabled={setRegMutation.isPending}
            >
              {regConfig?.open ? '已开放' : '已关闭'}
            </Button>
          </div>

          <div className="flex items-center justify-between p-4 rounded-lg border">
            <div className="flex items-center gap-3">
              {regConfig?.requireInviteCode ? (
                <Shield className="h-5 w-5 text-amber-500" />
              ) : (
                <Shield className="h-5 w-5 text-muted-foreground" />
              )}
              <div>
                <p className="text-sm font-medium">需要邀请码</p>
                <p className="text-xs text-muted-foreground">注册时必须提供有效邀请码</p>
              </div>
            </div>
            <Button
              variant={regConfig?.requireInviteCode ? 'default' : 'outline'}
              size="sm"
              onClick={() => setRegMutation.mutate({ requireInviteCode: !regConfig?.requireInviteCode })}
              disabled={setRegMutation.isPending || !regConfig?.open}
            >
              {regConfig?.requireInviteCode ? '已启用' : '已禁用'}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
                <Plus className="h-4 w-4 text-amber-500" />
              </div>
              <div>
                <CardTitle className="text-base">邀请码管理</CardTitle>
                <CardDescription>生成和管理注册邀请码</CardDescription>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={1}
                max={50}
                value={newCodeCount}
                onChange={(e) => setNewCodeCount(Math.max(1, Math.min(50, parseInt(e.target.value) || 1)))}
                className="w-20"
              />
              <Button
                size="sm"
                onClick={() => genCodesMutation.mutate(newCodeCount)}
                disabled={genCodesMutation.isPending}
              >
                {genCodesMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin mr-1" />
                ) : (
                  <Plus className="h-4 w-4 mr-1" />
                )}
                生成
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {!regConfig?.inviteCodes || regConfig.inviteCodes.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground text-sm">暂无邀请码</div>
          ) : (
            <div className="space-y-2">
              {regConfig.inviteCodes.map((item) => (
                <div key={item.code} className="flex items-center gap-3 p-3 rounded-lg border bg-muted/30">
                  <code className="font-mono text-sm flex-1">{item.code}</code>
                  {item.usedBy ? (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <UserCheck className="h-3.5 w-3.5" /> 已使用
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-xs text-emerald-500">
                      <Clock className="h-3.5 w-3.5" /> 未使用
                    </span>
                  )}
                  {!item.usedBy && (
                    <>
                      <Button variant="ghost" size="icon" onClick={() => copyCode(item.code)}>
                        <Copy className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-red-500 hover:text-red-600"
                        onClick={() => revokeCodeMutation.mutate(item.code)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function StatsTab() {
  const { data: stats, isLoading } = useQuery({
    queryKey: ['admin', 'stats'],
    queryFn: () => adminApi.stats().then((r) => r.data.data),
    staleTime: 60000,
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const statCards = [
    { label: '用户总数', value: stats?.userCount ?? 0, icon: Users, color: 'text-blue-500', bg: 'bg-blue-500/10' },
    { label: '管理员', value: stats?.adminCount ?? 0, icon: Shield, color: 'text-amber-500', bg: 'bg-amber-500/10' },
    {
      label: '文件总数',
      value: stats?.fileCount ?? 0,
      icon: FileText,
      color: 'text-emerald-500',
      bg: 'bg-emerald-500/10',
    },
    {
      label: '文件夹',
      value: stats?.folderCount ?? 0,
      icon: FolderOpen,
      color: 'text-purple-500',
      bg: 'bg-purple-500/10',
    },
    { label: '存储桶', value: stats?.bucketCount ?? 0, icon: Database, color: 'text-pink-500', bg: 'bg-pink-500/10' },
    {
      label: '总存储用量',
      value: formatBytes(stats?.totalStorageUsed ?? 0),
      icon: Server,
      color: 'text-cyan-500',
      bg: 'bg-cyan-500/10',
      isString: true,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
        {statCards.map((card) => {
          const Icon = card.icon;
          return (
            <div key={card.label} className="bg-card border rounded-xl p-4">
              <div className={cn('w-8 h-8 rounded-lg flex items-center justify-center mb-3', card.bg)}>
                <Icon className={cn('h-4 w-4', card.color)} />
              </div>
              <p className="text-xl font-bold tabular-nums">{card.value}</p>
              <p className="text-xs text-muted-foreground mt-0.5">{card.label}</p>
            </div>
          );
        })}
      </div>

      {stats?.providerBreakdown && Object.keys(stats.providerBreakdown).length > 0 && (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center">
                <Database className="h-4 w-4 text-indigo-500" />
              </div>
              <div>
                <CardTitle className="text-base">存储厂商分布</CardTitle>
                <CardDescription>各存储厂商的使用情况</CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {Object.entries(stats.providerBreakdown).map(([provider, data]) => (
                <div key={provider} className="flex items-center justify-between p-3 rounded-lg border bg-muted/30">
                  <span className="font-medium text-sm capitalize">{provider}</span>
                  <div className="flex items-center gap-4 text-sm text-muted-foreground">
                    <span>{data.bucketCount} 个存储桶</span>
                    <span>{formatBytes(data.storageUsed)}</span>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function AuditLogTab() {
  const [page, setPage] = useState(1);
  const [actionFilter, setActionFilter] = useState<string>('');
  const limit = 20;
  const { isMobile } = useResponsive();

  const { data, isLoading } = useQuery({
    queryKey: ['admin', 'audit-logs', page, actionFilter],
    queryFn: () => adminApi.auditLogs({ page, limit, action: actionFilter || undefined }).then((r) => r.data.data!),
  });

  const logs = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.ceil(total / limit);

  const ACTION_OPTIONS = [
    { value: '', label: '全部操作' },
    { value: 'user.login', label: '登录' },
    { value: 'user.logout', label: '登出' },
    { value: 'user.register', label: '注册' },
    { value: 'user.update', label: '更新用户' },
    { value: 'user.delete', label: '删除用户' },
    { value: 'file.upload', label: '文件上传' },
    { value: 'file.download', label: '文件下载' },
    { value: 'file.delete', label: '文件删除' },
    { value: 'file.move', label: '文件移动' },
    { value: 'file.rename', label: '文件重命名' },
    { value: 'folder.create', label: '创建文件夹' },
    { value: 'share.create', label: '创建分享' },
    { value: 'share.access', label: '访问分享' },
    { value: 'bucket.create', label: '创建存储桶' },
    { value: 'bucket.update', label: '更新存储桶' },
    { value: 'bucket.delete', label: '删除存储桶' },
    { value: 'admin.user_update', label: '管理用户' },
    { value: 'admin.config_change', label: '配置变更' },
    { value: 'admin.invite_code_generate', label: '生成邀请码' },
    { value: 'admin.invite_code_revoke', label: '撤销邀请码' },
  ];

  const ACTION_LABELS: Record<string, { label: string; color: string }> = {
    'user.login': { label: '登录', color: 'bg-blue-500/10 text-blue-500' },
    'user.logout': { label: '登出', color: 'bg-gray-500/10 text-gray-500' },
    'user.register': { label: '注册', color: 'bg-green-500/10 text-green-500' },
    'user.update': { label: '更新用户', color: 'bg-indigo-500/10 text-indigo-500' },
    'user.delete': { label: '删除用户', color: 'bg-red-500/10 text-red-500' },
    'file.upload': { label: '上传', color: 'bg-emerald-500/10 text-emerald-500' },
    'file.download': { label: '下载', color: 'bg-cyan-500/10 text-cyan-500' },
    'file.delete': { label: '删除', color: 'bg-red-500/10 text-red-500' },
    'file.move': { label: '移动', color: 'bg-amber-500/10 text-amber-500' },
    'file.rename': { label: '重命名', color: 'bg-purple-500/10 text-purple-500' },
    'folder.create': { label: '创建文件夹', color: 'bg-yellow-500/10 text-yellow-500' },
    'share.create': { label: '创建分享', color: 'bg-pink-500/10 text-pink-500' },
    'share.access': { label: '访问分享', color: 'bg-violet-500/10 text-violet-500' },
    'bucket.create': { label: '创建存储桶', color: 'bg-teal-500/10 text-teal-500' },
    'bucket.update': { label: '更新存储桶', color: 'bg-sky-500/10 text-sky-500' },
    'bucket.delete': { label: '删除存储桶', color: 'bg-rose-500/10 text-rose-500' },
    'admin.user_update': { label: '管理用户', color: 'bg-orange-500/10 text-orange-500' },
    'admin.config_change': { label: '配置变更', color: 'bg-slate-500/10 text-slate-500' },
    'admin.invite_code_generate': { label: '生成邀请码', color: 'bg-lime-500/10 text-lime-500' },
    'admin.invite_code_revoke': { label: '撤销邀请码', color: 'bg-red-500/10 text-red-500' },
  };

  return (
    <Card>
      <CardHeader>
        <div className={cn('flex items-center gap-3', isMobile && 'flex-col items-start')}>
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/10 flex items-center justify-center">
              <FileText className="h-4 w-4 text-indigo-500" />
            </div>
            <div>
              <CardTitle className="text-base">审计日志</CardTitle>
              <CardDescription>系统操作记录</CardDescription>
            </div>
          </div>
          <select
            value={actionFilter}
            onChange={(e) => {
              setActionFilter(e.target.value);
              setPage(1);
            }}
            className={cn('h-9 rounded-md border border-input bg-background px-3 py-1 text-sm', isMobile && 'w-full')}
          >
            {ACTION_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : logs.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground text-sm">暂无审计日志</div>
        ) : (
          <div className="space-y-2">
            {logs.map((log) => {
              const actionInfo = ACTION_LABELS[log.action] || {
                label: log.action,
                color: 'bg-muted text-muted-foreground',
              };
              return (
                <div
                  key={log.id}
                  className={cn(
                    'flex items-center gap-4 p-3 rounded-lg border bg-muted/30',
                    isMobile && 'flex-col items-start'
                  )}
                >
                  <div className={cn('px-2 py-1 rounded text-xs font-medium flex-shrink-0', actionInfo.color)}>
                    {actionInfo.label}
                  </div>
                  <div className="flex-1 min-w-0 w-full">
                    <p className={cn('text-sm', isMobile ? 'line-clamp-2' : 'truncate')}>{log.details || log.action}</p>
                    <div
                      className={cn(
                        'flex items-center gap-3 text-xs text-muted-foreground mt-0.5',
                        isMobile && 'flex-wrap'
                      )}
                    >
                      <span className="truncate">{log.userName || log.userEmail}</span>
                      {log.ipAddress && <span className="flex-shrink-0">· {log.ipAddress}</span>}
                      <span className="flex-shrink-0">· {formatDate(log.createdAt)}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-center gap-2 mt-4">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page === 1}
            >
              上一页
            </Button>
            <span className="text-sm text-muted-foreground">
              {page} / {totalPages}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={page === totalPages}
            >
              下一页
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
