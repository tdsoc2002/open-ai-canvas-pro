import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "antd";
import { Link, Outlet, useMatch, useParams } from "react-router";
import { ArrowLeft, RefreshCw, ShieldAlert } from "@/components/ui/icons";
import { getActiveMembershipId } from "@/lib/user-scope";
import { closeTeamWorkspace } from "@/lib/user-session";
import { teamKeys } from "@/lib/team-query-keys";
import { ApiError } from "@/services/api/request";
import { getTeam } from "@/services/api/teams";
import { useUserStore } from "@/stores/use-user-store";
import { TeamIconTile, TeamManagementPage } from "./team-management-page";

export default function TeamWorkspacePage() {
    const { teamId = "" } = useParams();
    const canvas = useMatch("/teams/:teamId/canvas/:id");
    const userId = useUserStore((state) => state.user?.id) || "";
    const queryClient = useQueryClient();
    const teamQuery = useQuery({
        queryKey: [...teamKeys.space(userId, teamId), "detail"],
        queryFn: ({ signal }) => getTeam(teamId, signal),
        staleTime: 10_000,
        refetchOnWindowFocus: true,
        refetchInterval: () => (document.visibilityState === "visible" ? 30_000 : false),
        retry: false,
    });
    const membershipId = getActiveMembershipId();
    const membershipChanged = teamQuery.isSuccess && teamQuery.data.membershipId !== membershipId;
    const accessDenied = teamQuery.error instanceof ApiError && [401, 403, 404].includes(teamQuery.error.status || 0);
    const disconnected = teamQuery.isError ? teamQuery.error instanceof ApiError && teamQuery.error.retryable && !accessDenied : teamQuery.isPaused;
    const keepCanvas = canvas && membershipId && teamQuery.data?.membershipId === membershipId && disconnected;
    useEffect(() => {
        if (membershipChanged) {
            closeTeamWorkspace();
            window.location.reload();
            return;
        }
        if (!accessDenied) return;
        closeTeamWorkspace();
        queryClient.removeQueries({ predicate: ({ queryKey: key }) => key[0] !== "teams" || (key[1] === userId && key[3] === teamId && key[4] !== "detail") });
        void queryClient.invalidateQueries({ queryKey: teamKeys.list(userId) });
        void queryClient.invalidateQueries({ queryKey: teamKeys.credits(userId) });
    }, [accessDenied, membershipChanged, queryClient, teamId, userId]);

    if (membershipChanged) return null;
    if (teamQuery.isError && !keepCanvas)
        return (
            <TeamManagementPage fill>
                <div className="team-access-guard">
                    <div className="team-access-card">
                        <TeamIconTile icon={ShieldAlert} tone="warning" size="lg" />
                        <h1>协作空间无法访问</h1>
                        <p>{teamQuery.error.message || "无法验证你在该协作空间的成员权限，可能已被移出或网络暂时不可用。"}</p>
                        <div className="team-access-actions">
                            <Button icon={<RefreshCw className="size-4" />} onClick={() => void teamQuery.refetch()}>
                                重试连接
                            </Button>
                            <Link className="team-access-home-link" to="/" replace>
                                <ArrowLeft className="size-4" aria-hidden />
                                返回个人空间
                            </Link>
                        </div>
                    </div>
                </div>
            </TeamManagementPage>
        );

    if (!teamQuery.data)
        return (
            <TeamManagementPage fill>
                <div role="status" aria-label="正在验证成员身份" className="flex grow flex-col gap-3">
                    <span className="sr-only">正在验证成员身份…</span>
                    <div className="team-kpi-grid" data-cols="3">
                        {[0, 1, 2].map((item) => (
                            <div key={item} className="team-kpi-card">
                                <div className="team-kpi-head">
                                    <span className="inline-flex items-center gap-2">
                                        <i className="team-shimmer size-9" data-box="true" />
                                        <i className="team-shimmer h-3.5 w-20" />
                                    </span>
                                    <i className="team-shimmer h-5 w-14" data-pill="true" />
                                </div>
                                <i className="team-shimmer h-7 w-24" />
                                <i className="team-shimmer h-3 w-40" />
                            </div>
                        ))}
                    </div>
                    <div className="team-tabbed-table-card">
                        <div className="team-loading-bar" aria-hidden="true" />
                        <div className="team-table-skeleton">
                            <div className="team-table-skeleton-head">
                                {[56, 44, 48, 44, 44, 48, 36].map((w, idx) => (
                                    <i key={idx} className="team-shimmer h-3" style={{ width: `${w}%`, marginLeft: idx > 0 ? "auto" : undefined }} />
                                ))}
                            </div>
                            {[0, 1, 2, 3, 4].map((row) => (
                                <div key={row} className="team-table-skeleton-row">
                                    <div className="team-table-skeleton-entity">
                                        <i className="team-shimmer size-8 shrink-0" data-box="true" />
                                        <div className="team-table-skeleton-lines">
                                            <i className="team-shimmer h-3.5" style={{ width: `${52 + (row % 3) * 14}%` }} />
                                            <i className="team-shimmer h-2.5 w-20" />
                                        </div>
                                    </div>
                                    {[0, 1, 2, 3, 4].map((col) => (
                                        <div key={col} className="team-table-skeleton-num">
                                            <i className="team-shimmer h-3.5 w-14" />
                                        </div>
                                    ))}
                                    <i className="team-shimmer ml-auto h-3.5 w-10" />
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </TeamManagementPage>
        );

    return (
        <>
            <Outlet key={`${userId}:${teamId}:${teamQuery.data.membershipId}:${teamQuery.data.role}`} context={teamQuery.data} />
            {keepCanvas && (
                <div className="team-canvas-connection-warning" role="status">
                    团队连接中断，画布更改可能尚未同步
                    <Button size="small" loading={teamQuery.isFetching} onClick={() => void teamQuery.refetch()}>
                        重试连接
                    </Button>
                </div>
            )}
        </>
    );
}
