import { queryOptions, useInfiniteQuery } from "@tanstack/react-query";

import { workspaceTeamId } from "@/lib/workspace-routes";
import { canvasLibraryFolders, listRemoteCanvasProjectsPage } from "@/services/api/user-data";

export function canvasFolderQuery(userId: string | undefined) {
    return queryOptions({
        queryKey: ["canvas-folders", userId, workspaceTeamId],
        queryFn: ({ signal }) => canvasLibraryFolders.list(signal),
    });
}

export function useRecentCanvasProjects(userId: string | undefined, sessionHydrated: boolean) {
    return useInfiniteQuery({
        queryKey: ["canvas-library", userId, workspaceTeamId, "recent-projects"],
        queryFn: ({ pageParam, signal }) => listRemoteCanvasProjectsPage({ page: pageParam, pageSize: 10, sort: "updated", signal }),
        initialPageParam: 1,
        getNextPageParam: (last) => (last.hasMore ? last.page + 1 : undefined),
        enabled: Boolean(userId) && sessionHydrated,
    });
}
