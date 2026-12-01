/**
 * TwoFactorCard.tsx — 设置页的两步验证（TOTP）卡片
 *
 * 启用流程：获取密钥 → 认证器扫码/手动录入 → 输入 6 位码确认 → 一次性展示 10 个恢复码。
 * 关闭流程：输入登录密码确认。恢复码只存哈希，服务端不再返回明文。
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, ShieldOff, Copy } from 'lucide-react';
import { authApi } from '@/services/api';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { AppDialog } from '@/components/ui/AppDialog';
import { useToast } from '@/components/ui/useToast';

interface SetupData {
  secret: string;
  otpauthUrl: string;
}

function errorText(error: unknown, fallback: string): string {
  const err = error as { response?: { data?: { error?: { message?: string } } } };
  return err.response?.data?.error?.message ?? fallback;
}

export function TwoFactorCard() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data: status, isLoading } = useQuery({
    queryKey: ['two-factor-status'],
    queryFn: () => authApi.get2FAStatus().then((r) => r.data.data ?? { enabled: false }),
  });
  const enabled = Boolean(status?.enabled);

  const [setup, setSetup] = useState<SetupData | null>(null);
  const [code, setCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [disableOpen, setDisableOpen] = useState(false);
  const [password, setPassword] = useState('');

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['two-factor-status'] });

  const setupMutation = useMutation({
    mutationFn: () => authApi.setup2FA(),
    onSuccess: (res) => setSetup(res.data.data ?? null),
    onError: (error) =>
      toast({ title: '获取密钥失败', description: errorText(error, '请稍后重试'), variant: 'destructive' }),
  });

  const enableMutation = useMutation({
    mutationFn: () => authApi.enable2FA(code.trim()),
    onSuccess: (res) => {
      setSetup(null);
      setCode('');
      setRecoveryCodes(res.data.data?.recoveryCodes ?? []);
      refresh();
    },
    onError: (error) =>
      toast({ title: '启用失败', description: errorText(error, '验证码错误'), variant: 'destructive' }),
  });

  const disableMutation = useMutation({
    mutationFn: () => authApi.disable2FA(password),
    onSuccess: () => {
      setDisableOpen(false);
      setPassword('');
      refresh();
      toast({ title: '已关闭两步验证' });
    },
    onError: (error) =>
      toast({ title: '关闭失败', description: errorText(error, '密码错误'), variant: 'destructive' }),
  });

  const copy = (text: string, message: string) => {
    navigator.clipboard?.writeText(text).then(
      () => toast({ title: message }),
      () => toast({ title: '复制失败，请手动选择', variant: 'destructive' })
    );
  };

  return (
    <>
      <Card>
        <CardHeader className="pb-4">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
              {enabled ? (
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
              ) : (
                <ShieldOff className="h-4 w-4 text-emerald-600" />
              )}
            </div>
            <div>
              <CardTitle className="text-base">两步验证</CardTitle>
              <CardDescription>登录时额外验证一次动态验证码，降低密码泄露风险</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {enabled ? '已启用：登录时需要输入认证器中的 6 位验证码。' : '未启用：建议开启以保护账户安全。'}
          </p>
          {enabled ? (
            <Button variant="outline" onClick={() => setDisableOpen(true)} disabled={isLoading}>
              关闭两步验证
            </Button>
          ) : (
            <Button onClick={() => setupMutation.mutate()} disabled={isLoading || setupMutation.isPending}>
              {setupMutation.isPending ? '正在生成…' : '启用两步验证'}
            </Button>
          )}
        </CardContent>
      </Card>

      <AppDialog
        open={Boolean(setup)}
        onClose={() => {
          setSetup(null);
          setCode('');
        }}
        title="启用两步验证"
        description="在认证器 App 中添加以下密钥，然后输入生成的 6 位验证码"
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-sm font-medium">密钥</label>
            <div className="flex gap-2">
              <Input value={setup?.secret ?? ''} readOnly className="font-mono text-sm" />
              <Button
                variant="outline"
                size="icon"
                onClick={() => setup && copy(setup.secret, '已复制密钥')}
                aria-label="复制密钥"
              >
                <Copy className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">otpauth 链接</label>
            <Input value={setup?.otpauthUrl ?? ''} readOnly className="font-mono text-xs" />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">验证码</label>
            <Input
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="6 位验证码"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </div>
          <Button
            className="w-full"
            onClick={() => enableMutation.mutate()}
            disabled={enableMutation.isPending || code.trim().length < 6}
          >
            {enableMutation.isPending ? '启用中…' : '确认启用'}
          </Button>
        </div>
      </AppDialog>

      <AppDialog
        open={Boolean(recoveryCodes)}
        onClose={() => setRecoveryCodes(null)}
        title="保存恢复码"
        description="以下恢复码只显示这一次，请离线保存。每个恢复码只能使用一次。"
        widthClass="max-w-lg"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            {(recoveryCodes ?? []).map((item) => (
              <code key={item} className="rounded bg-muted px-2 py-1 text-center text-sm">
                {item}
              </code>
            ))}
          </div>
          <Button
            variant="outline"
            className="w-full"
            onClick={() => copy((recoveryCodes ?? []).join('\n'), '已复制全部恢复码')}
          >
            复制全部
          </Button>
        </div>
      </AppDialog>

      <AppDialog
        open={disableOpen}
        onClose={() => {
          setDisableOpen(false);
          setPassword('');
        }}
        title="关闭两步验证"
        description="请输入当前登录密码确认"
      >
        <div className="space-y-4">
          <Input
            type="password"
            placeholder="当前密码"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button
            variant="destructive"
            className="w-full"
            onClick={() => disableMutation.mutate()}
            disabled={disableMutation.isPending || !password}
          >
            {disableMutation.isPending ? '关闭中…' : '确认关闭'}
          </Button>
        </div>
      </AppDialog>
    </>
  );
}
