/**
 * Login.tsx
 * 登录页面
 *
 * 功能:
 * - 用户登录
 * - 登录失败锁定提示
 * - 跳转注册页面
 */

import { useState } from 'react';
import { useNavigate, Link, useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/auth';
import { authApi } from '@/services/api';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui/Card';
import { useToast } from '@/components/ui/useToast';
import { getErrorMessage } from '@/utils';

export default function Login() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { setAuth } = useAuthStore();
  const { toast } = useToast();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // 两步验证：登录密码通过后先拿临时凭证，再输入 TOTP / 恢复码
  const [twoFactorToken, setTwoFactorToken] = useState<string | null>(null);
  const [twoFactorCode, setTwoFactorCode] = useState('');

  // 仅接受站内路径，避免开放重定向
  const redirectParam = searchParams.get('redirect');
  const redirectTo =
    redirectParam && redirectParam.startsWith('/') && !redirectParam.startsWith('//') ? redirectParam : '/files';

  const loginMutation = useMutation({
    mutationFn: () => authApi.login({ email, password }),
    onSuccess: (response) => {
      const data = response.data.data;
      if (!response.data.success || !data) return;
      if ('requires2FA' in data) {
        setTwoFactorToken(data.tempToken);
        return;
      }
      setAuth(data.user, data.token);
      navigate(redirectTo);
    },
    onError: (error: any) => {
      toast({
        title: '登录失败',
        description: error.response?.data?.error?.message || '请检查邮箱和密码',
        variant: 'destructive',
      });
    },
  });

  const verifyMutation = useMutation({
    mutationFn: () => {
      if (!twoFactorToken) throw new Error('缺少两步验证凭证');
      return authApi.verify2FA({ tempToken: twoFactorToken, code: twoFactorCode.trim() });
    },
    onSuccess: (response) => {
      if (response.data.success && response.data.data) {
        setAuth(response.data.data.user, response.data.data.token);
        navigate(redirectTo);
      }
    },
    onError: (error: unknown) => {
      toast({
        title: '验证失败',
        description: getErrorMessage(error, '验证码错误，请重试'),
        variant: 'destructive',
      });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (twoFactorToken) {
      verifyMutation.mutate();
      return;
    }
    loginMutation.mutate();
  };

  return (
    <Card>
      <CardHeader className="text-center">
        <CardTitle>登录</CardTitle>
        <CardDescription>
          {twoFactorToken ? '请输入两步验证码完成登录' : '输入您的邮箱和密码登录系统'}
        </CardDescription>
      </CardHeader>
      <form onSubmit={handleSubmit}>
        <CardContent className="space-y-4">
          {twoFactorToken ? (
            <div className="space-y-2">
              <label htmlFor="twofactor" className="text-sm font-medium">
                两步验证码
              </label>
              <Input
                id="twofactor"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="6 位验证码或恢复码"
                value={twoFactorCode}
                onChange={(e) => setTwoFactorCode(e.target.value)}
                required
              />
              <p className="text-xs text-muted-foreground">请输入认证器中的 6 位验证码；也可使用一个恢复码。</p>
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <label htmlFor="email" className="text-sm font-medium">
                  邮箱
                </label>
                <Input
                  id="email"
                  type="email"
                  placeholder="your@email.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-2">
                <label htmlFor="password" className="text-sm font-medium">
                  密码
                </label>
                <Input
                  id="password"
                  type="password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
              <div className="flex items-center justify-end">
                <Link to="/forgot-password" className="text-sm text-primary hover:underline">
                  忘记密码？
                </Link>
              </div>
            </>
          )}
        </CardContent>
        <CardFooter className="flex flex-col gap-4">
          <Button
            type="submit"
            className="w-full"
            disabled={twoFactorToken ? verifyMutation.isPending : loginMutation.isPending}
          >
            {twoFactorToken
              ? verifyMutation.isPending
                ? '验证中...'
                : '验证'
              : loginMutation.isPending
                ? '登录中...'
                : '登录'}
          </Button>
          {twoFactorToken ? (
            <button
              type="button"
              className="text-sm text-muted-foreground hover:text-foreground"
              onClick={() => {
                setTwoFactorToken(null);
                setTwoFactorCode('');
              }}
            >
              返回重新登录
            </button>
          ) : (
            <p className="text-sm text-muted-foreground">
              还没有账号？{' '}
              <Link to="/register" className="text-primary hover:underline">
                立即注册
              </Link>
            </p>
          )}
        </CardFooter>
      </form>
    </Card>
  );
}
