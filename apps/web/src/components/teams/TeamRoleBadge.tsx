/**
 * TeamRoleBadge.tsx — 团队角色展示的唯一入口
 *
 * 角色文案、配色与图标集中在此，避免 TeamDetail / TeamMemberDialog 各维护一份而漂移。
 * viewer 与 guest 同义（后端历史数据可能两种都出现），统一按访客展示。
 */

import React from 'react';
import { Crown, Shield, User, EyeOff } from 'lucide-react';
import { cn } from '@/utils';

export interface TeamRoleMeta {
  bg: string;
  text: string;
  label: string;
  icon: React.ReactNode;
}

const MEMBER_META: TeamRoleMeta = {
  bg: 'bg-gray-500/10',
  text: 'text-gray-500',
  label: '成员',
  icon: <User className="h-3 w-3" />,
};

const ROLE_META: Record<string, TeamRoleMeta> = {
  owner: { bg: 'bg-purple-500/10', text: 'text-purple-500', label: '所有者', icon: <Crown className="h-3 w-3" /> },
  admin: { bg: 'bg-amber-500/10', text: 'text-amber-500', label: '管理员', icon: <Shield className="h-3 w-3" /> },
  member: MEMBER_META,
  guest: { bg: 'bg-muted', text: 'text-muted-foreground', label: '访客', icon: <EyeOff className="h-3 w-3" /> },
  viewer: { bg: 'bg-muted', text: 'text-muted-foreground', label: '访客', icon: <EyeOff className="h-3 w-3" /> },
};

export function teamRoleMeta(role: string | null | undefined): TeamRoleMeta {
  return ROLE_META[role ?? ''] ?? MEMBER_META;
}

export const TeamRoleBadge: React.FC<{ role?: string | null; className?: string }> = ({ role, className }) => {
  const meta = teamRoleMeta(role);
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium shrink-0',
        meta.bg,
        meta.text,
        className
      )}
    >
      {meta.icon}
      {meta.label}
    </span>
  );
};
