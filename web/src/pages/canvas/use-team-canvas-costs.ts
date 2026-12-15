import { useEffect } from "react";
import { useOutletContext } from "react-router";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { teamKeys } from "@/lib/team-query-keys";
import { workspacePath, workspaceTeamId } from "@/lib/workspace-routes";
import { useUserStore } from "@/stores/use-user-store";
import { getTeamCosts } from "@/services/api/team-cost";
import type { TeamSummary } from "@/services/api/teams";
import { formatCreditQuote } from "@/lib/credit-format";

export function useTeamCanvasCosts(ids: string[]) {
    const userId = useUserStore((s) => s.user?.id);
    const credits = useUserStore((s) => s.features.creditsEnabled);
    const team = useOutletContext<TeamSummary | undefined>();
    const client = useQueryClient();
    const teamId = workspaceTeamId && credits && userId ? workspaceTeamId : "";
    const key = [...teamKeys.space(userId || "", teamId), "canvas-costs", team?.role];
    const pages: string[][] = [];
    if (teamId) for (let i = 0; i < ids.length; i += 40) pages.push(ids.slice(i, i + 40));
    const queries = useQueries({
        queries: pages.map((canvasIds) => ({
            queryKey: [...key, canvasIds],
            queryFn: ({ signal }: { signal: AbortSignal }) => getTeamCosts(teamId, { view: "cards", canvasIds }, signal),
            staleTime: 15000,
        })),
    });
    useEffect(() => {
        if (!teamId || !userId) return;
        const refresh = () => void client.invalidateQueries({ queryKey: [...teamKeys.space(userId, teamId), "canvas-costs"] });
        window.addEventListener("wallet:updated", refresh);
        return () => window.removeEventListener("wallet:updated", refresh);
    }, [client, userId, teamId]);
    const costs = new Map<string, { label: string; to: string }>();
    pages.forEach((page, i) => {
        const query = queries[i];
        if (query.isPending) return;
        const totals = new Map(query.data?.groups.map((group) => [group.canvasId, group.charged]));
        for (const id of page)
            costs.set(id, {
                label: query.isError ? "消费读取失败" : `${team?.role === "owner" || team?.role === "leader" ? "累计" : "我已用"} ${formatCreditQuote((totals.get(id) ?? 0) / 1000000, { fixed: true })} 积分`,
                to: workspacePath("/billing?" + new URLSearchParams({ canvasId: id, period: "all" })),
            });
    });
    return costs;
}
