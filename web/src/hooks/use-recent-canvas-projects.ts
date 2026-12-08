import { useInfiniteQuery } from "@tanstack/react-query";

import { workspaceTeamId } from "@/lib/workspace-routes";
import { listRemoteCanvasProjectsPage } from "@/services/api/user-data";

export function useRecentCanvasProjects(userId: string | undefined, sessionHydrated: boolean) {
    return useInfiniteQuery({
        queryKey: ["canvas-library", userId, workspaceTeamId, "recent-projects"],
        queryFn: ({ pageParam, signal }) => listRemoteCanvasProjectsPage({ page: pageParam, pageSize: 10, sort: "updated", signal }),
        initialPageParam: 1,
        getNextPageParam: (last) => (last.hasMore ? last.page + 1 : undefined),
        enabled: Boolean(userId) && sessionHydrated,
    });
}
