/**
 * Teams.tsx — 团队中心 V3（工作区优先）
 *
 * 打开即工作区，支持多团队切换
 */

import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { teamsApi } from '@/services/collab';
import TeamWorkspace from '@/components/teams/TeamWorkspace';
import TeamInviteDialog from '@/components/teams/TeamInviteDialog';
import TeamCreateDialog from '@/components/teams/TeamCreateDialog';
import TeamMemberDialog from '@/components/teams/TeamMemberDialog';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2, Users, Plus, ChevronDown, UserPlus, Settings } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { cn } from '@/utils';

const Teams: React.FC = () => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // 路由参数是当前团队的唯一来源：/teams/:teamId 可直接分享/刷新后保持选中
  const { teamId: routeTeamId } = useParams<{ teamId?: string }>();
  // 所有团队列表（用于切换器）
  const { data: teamsData, isLoading } = useQuery({
    queryKey: ['user-teams'],
    queryFn: () => teamsApi.list().then((r) => r.data.data),
  });

  const allTeams = teamsData ? [...(teamsData.owned || []), ...(teamsData.joined || [])] : [];

  // 当前选中的团队 ID（默认第一个，路由带 :teamId 时以其为准）
  const [activeTeamId, setActiveTeamId] = useState<string | null>(routeTeamId ?? null);
  const [isInviteOpen, setIsInviteOpen] = useState(false);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isMemberOpen, setIsMemberOpen] = useState(false);
  // D-01 修复：团队切换器改为受控点击，支持触屏与键盘，不再依赖 CSS hover
  const [isSwitcherOpen, setIsSwitcherOpen] = useState(false);
  const switcherRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isSwitcherOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) {
        setIsSwitcherOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsSwitcherOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isSwitcherOpen]);

  // 当团队列表加载完成后，优先选中 URL 指定团队，否则回落到第一个
  const currentTeam = activeTeamId ? allTeams.find((t) => t.id === activeTeamId) : (allTeams[0] ?? null);

  useEffect(() => {
    const fallback = allTeams[0];
    if (!fallback) return;
    if (activeTeamId && allTeams.some((t) => t.id === activeTeamId)) return;
    const fromRoute = routeTeamId && allTeams.some((t) => t.id === routeTeamId) ? routeTeamId : null;
    setActiveTeamId(fromRoute ?? fallback.id);
  }, [allTeams, activeTeamId, routeTeamId]);

  const selectTeam = (id: string) => {
    setActiveTeamId(id);
    setIsSwitcherOpen(false);
    if (routeTeamId !== id) navigate(`/teams/${id}`, { replace: true });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!currentTeam && !isCreateOpen) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] text-center">
        <Users className="h-12 w-12 text-muted-foreground/40 mb-4" />
        <h2 className="text-lg font-medium">暂无团队</h2>
        <p className="text-sm text-muted-foreground mt-1">创建一个团队以开始协作</p>
        <Button size="sm" className="mt-4" onClick={() => setIsCreateOpen(true)}>
          <Plus className="h-4 w-4 mr-1" /> 创建团队
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-0">
      {/* ── 工作区顶栏：团队切换 + 操作（移动端分行，避免按钮挤压团队名）── */}
      <div className="flex flex-col gap-3 pb-4 border-b sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
          {/* 团队切换器 */}
          {allTeams.length > 1 ? (
            <div className="relative" ref={switcherRef}>
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={isSwitcherOpen}
                aria-label="切换团队"
                onClick={() => setIsSwitcherOpen((v) => !v)}
                className={cn(
                  'flex items-center gap-2 px-3 py-2 rounded-lg border hover:border-primary/50 transition-colors bg-card touch-target-sm'
                )}
              >
                <span className="font-semibold max-w-[180px] truncate">{currentTeam?.name}</span>
                {currentTeam?.isOwner && (
                  <span className="px-1.5 py-0.5 text-[10px] bg-primary/10 text-primary rounded">所有者</span>
                )}
                <ChevronDown className={cn('h-4 w-4 text-muted-foreground transition-transform', isSwitcherOpen && 'rotate-180')} />
              </button>
              {/* 下拉菜单：其他团队列表（受控点击，支持触屏/键盘） */}
              {isSwitcherOpen && (
                <div
                  role="listbox"
                  aria-label="团队列表"
                  className="absolute top-full left-0 mt-1 w-64 rounded-lg border bg-card shadow-overlay z-dropdown py-1 max-h-[320px] overflow-y-auto"
                >
                  <div className="px-3 py-2 text-xs font-medium text-muted-foreground border-b">切换团队</div>
                  {allTeams.map((team) => (
                    <button
                      key={team.id}
                      type="button"
                      role="option"
                      aria-selected={team.id === currentTeam?.id}
                      onClick={() => selectTeam(team.id)}
                      className={cn(
                        'w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-muted transition-colors touch-target-sm',
                        team.id === currentTeam?.id && 'bg-primary/5 text-primary font-medium'
                      )}
                    >
                      <span className="truncate flex-1">{team.name}</span>
                      {team.isOwner ? (
                        <span className="text-[10px] text-muted-foreground">所有者</span>
                      ) : (
                        <span className="text-[10px] text-muted-foreground">{team.userRole}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="text-xl font-bold truncate">{currentTeam?.name}</h1>
              {currentTeam?.isOwner && (
                <span className="px-2 py-0.5 text-xs bg-primary/10 text-primary rounded">所有者</span>
              )}
            </div>
          )}

          <span className="text-xs text-muted-foreground">{currentTeam?.memberCount} 成员</span>
        </div>

        {/* 操作按钮组 */}
        <div className="flex flex-wrap items-center gap-2">
          {(currentTeam?.userRole === 'admin' || currentTeam?.userRole === 'owner' || currentTeam?.isOwner) && (
            <>
              <Button variant="outline" size="sm" onClick={() => setIsInviteOpen(true)}>
                <UserPlus className="h-4 w-4 mr-1" /> 邀请成员
              </Button>
              <Button variant="outline" size="sm" onClick={() => setIsMemberOpen(true)}>
                <Settings className="h-4 w-4 mr-1" /> 成员管理
              </Button>
            </>
          )}
          <Button variant="ghost" size="sm" onClick={() => setIsCreateOpen(true)}>
            <Plus className="h-4 w-4 mr-1" /> 新建团队
          </Button>
        </div>
      </div>

      {/* ── 工作区主体 ── */}
      {currentTeam && (
        <TeamWorkspace
          teamId={currentTeam.id}
          teamName={currentTeam.name}
          userRole={currentTeam.userRole}
          isOwner={currentTeam.isOwner}
        />
      )}

      {/* ── 邀请对话框 ── */}
      {isInviteOpen && currentTeam && (
        <TeamInviteDialog teamId={currentTeam.id} teamName={currentTeam.name} onClose={() => setIsInviteOpen(false)} />
      )}

      {/* ── 创建团队对话框 ── */}
      {isCreateOpen && (
        <TeamCreateDialog
          onClose={() => setIsCreateOpen(false)}
          onCreated={() => {
            setIsCreateOpen(false);
            queryClient.invalidateQueries({ queryKey: ['user-teams'] });
          }}
        />
      )}

      {/* ── 成员管理对话框 ── */}
      {isMemberOpen && currentTeam && (
        <TeamMemberDialog teamId={currentTeam.id} teamName={currentTeam.name} onClose={() => setIsMemberOpen(false)} />
      )}
    </div>
  );
};

export default Teams;
