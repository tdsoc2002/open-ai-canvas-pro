import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button } from "antd";
import { Link, Outlet, useParams } from "react-router";
import { PageHeader } from "@/components/layout/workspace-page";
import { teamKeys } from "@/lib/team-query-keys";
import { ApiError } from "@/services/api/request";
import { getTeam } from "@/services/api/teams";
import { useUserStore } from "@/stores/use-user-store";
import { TeamManagementPage } from "./team-management-page";

export default function TeamWorkspacePage() {
    const { teamId = "" } = useParams();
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
    useEffect(() => {
        if (!(teamQuery.error instanceof ApiError) || ![401, 403, 404].includes(teamQuery.error.status || 0)) return;
        void queryClient.cancelQueries({ queryKey: teamKeys.space(userId, teamId) });
        queryClient.removeQueries({ predicate: (query) => query.queryKey[0] === "teams" && query.queryKey[1] === userId && query.queryKey[3] === teamId && query.queryKey[4] !== "detail" });
        void queryClient.invalidateQueries({ queryKey: teamKeys.list(userId) });
        void queryClient.invalidateQueries({ queryKey: teamKeys.credits(userId) });
    }, [queryClient, teamId, teamQuery.error, userId]);
    if (teamQuery.isError)
        return (
            <TeamManagementPage>
                <PageHeader title="团队空间无法访问" />
                <Alert type="error" showIcon title="读取失败" description={teamQuery.error.message} action={<Button onClick={() => void teamQuery.refetch()}>重试</Button>} />
                <Link className="inline-block text-sm underline underline-offset-4" to="/" replace>
                    返回个人空间
                </Link>
            </TeamManagementPage>
        );
    if (!teamQuery.data)
        return (
            <TeamManagementPage>
                <p role="status" className="text-sm text-muted-foreground">
                    正在验证团队身份…
                </p>
            </TeamManagementPage>
        );
    return <Outlet key={`${userId}:${teamId}`} context={teamQuery.data} />;
}
