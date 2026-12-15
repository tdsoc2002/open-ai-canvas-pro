import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";

import { getActiveUserScope } from "@/lib/user-scope";
import { getCanvasActiveTaskSummary, subscribeGenerationTasks, type GenerationTask } from "@/services/api/task-center";

export function useCanvasActiveTasks(projectId: string, enabled: boolean) {
    const scope = getActiveUserScope();
    const { data, refetch } = useQuery({
        queryKey: ["canvas-active-tasks", projectId, scope],
        queryFn: ({ signal }) => getCanvasActiveTaskSummary(projectId, signal),
        enabled: enabled && Boolean(projectId),
        refetchInterval: (query) => (query.state.data?.total ? 3_000 : 10_000),
        refetchIntervalInBackground: false,
        refetchOnWindowFocus: true,
    });

    const taskIds = JSON.stringify((data?.tasks || []).map((task) => task.id).sort());
    useEffect(() => {
        if (!enabled || !projectId) return;
        return subscribeGenerationTasks(JSON.parse(taskIds) as string[], (task) => {
            if (task.projectId === projectId && task.status !== "queued" && task.status !== "running") void refetch({ cancelRefetch: false });
        });
    }, [enabled, projectId, scope, refetch, taskIds]);

    useEffect(() => {
        if (!enabled || !projectId) return;
        const handleTaskChanged = (event: Event) => {
            const task = (event as CustomEvent<{ task?: GenerationTask }>).detail?.task;
            if (task?.projectId === projectId) void refetch();
        };
        window.addEventListener("canvas:task-created", handleTaskChanged);
        window.addEventListener("canvas:task-cancelled", handleTaskChanged);
        return () => {
            window.removeEventListener("canvas:task-created", handleTaskChanged);
            window.removeEventListener("canvas:task-cancelled", handleTaskChanged);
        };
    }, [enabled, projectId, refetch]);

    return {
        tasks: data?.tasks || [],
        total: data?.total ?? 0,
    };
}
