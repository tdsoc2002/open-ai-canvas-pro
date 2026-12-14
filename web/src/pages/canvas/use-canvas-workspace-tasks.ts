import { useUserStore } from "@/stores/use-user-store";
import { useEffect, useMemo } from "react";
import { useInfiniteQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";

import { listGenerationTaskPage, type GenerationTask, type GenerationTaskPage } from "@/services/api/task-center";
import { subscribeGenerationTaskSuccess } from "@/services/generation-completion-tracker";
import { getActiveUserScope } from "@/lib/user-scope";
import { unlinkedCanvasMedia } from "@/lib/canvas/canvas-video-recovery";
import type { CanvasNodeData } from "@/types/canvas";

type TaskView = "active" | "history" | "media";

export function canvasWorkspaceTasksKey(userId: string | undefined, projectId: string, view: TaskView) {
    return ["canvas-workspace-tasks", getActiveUserScope(), userId, projectId, view] as const;
}

/** 新建任务先放到列表顶部（同 id 去重），refetch 返回前面板就能看到它。 */
export function insertCreatedWorkspaceTask(previous: GenerationTask[] | undefined, task: GenerationTask): GenerationTask[] {
    return [task, ...(previous || []).filter((item) => item.id !== task.id)];
}

export function useCanvasWorkspaceTasks(projectId: string, enabled: boolean, view: TaskView) {
    const userId = useUserStore((s) => s.user?.id);
    const queryClient = useQueryClient();
    const query = useInfiniteQuery({
        queryKey: canvasWorkspaceTasksKey(userId, projectId, view),
        initialPageParam: undefined as string | undefined,
        queryFn: ({ pageParam, signal }) => listGenerationTaskPage({ limit: view === "media" ? 100 : 30, projectId, activeOnly: view === "active", mediaResultsOnly: view === "media", cursor: pageParam }, signal),
        getNextPageParam: (page) => page.nextCursor,
        enabled: enabled && Boolean(projectId) && Boolean(userId),
        // 重开画布也要发现离开期间完成的任务，不能沿用缓存的空列表。
        ...(view === "media" ? { staleTime: 0 } : {}),
        refetchInterval: (current) => {
            const pages = current.state.data?.pages;
            if (pages && pages.length > 1) return false;
            if (view === "media") return 15_000;
            const data = pages?.[0]?.tasks;
            if (!data?.length) return 10_000;
            const hasActive = data.some((task) => (task.status === "queued" || task.status === "running") && !isInternalAgentTask(task));
            return hasActive ? 3_000 : 10_000;
        },
        refetchOnWindowFocus: (current) => view === "media" || (current.state.data?.pages.length || 0) < 2,
    });

    useEffect(() => {
        if (!enabled || !userId || !projectId) return;
        if (view === "media") {
            return subscribeGenerationTaskSuccess((task) => {
                if (task.projectId === projectId && (task.type === "canvas_video" || task.type === "canvas_image" || task.type === "canvas_audio")) void query.refetch();
            });
        }
        const handleTaskCreated = (event: Event) => {
            const task = (event as CustomEvent<{ task?: GenerationTask }>).detail?.task;
            if (!task?.id || task.projectId !== projectId) return;
            queryClient.setQueryData<InfiniteData<GenerationTaskPage>>(canvasWorkspaceTasksKey(userId, projectId, view), (previous) => {
                if (!previous) return;
                const [first, ...rest] = previous.pages;
                return { ...previous, pages: [{ ...first, tasks: insertCreatedWorkspaceTask(first?.tasks, task) }, ...rest] };
            });
            void query.refetch();
        };
        const handleTaskCancelled = (event: Event) => {
            const task = (event as CustomEvent<{ task?: GenerationTask }>).detail?.task;
            if (task?.projectId === projectId) void query.refetch();
        };
        window.addEventListener("canvas:task-created", handleTaskCreated);
        window.addEventListener("canvas:task-cancelled", handleTaskCancelled);
        return () => {
            window.removeEventListener("canvas:task-created", handleTaskCreated);
            window.removeEventListener("canvas:task-cancelled", handleTaskCancelled);
        };
    }, [enabled, projectId, query.refetch, queryClient, userId, view]);

    // 任务面板隐藏 Agent 内部任务；历史面板消费全量 allTasks。
    const allTasks = useMemo(() => query.data?.pages.flatMap((page) => page.tasks) ?? [], [query.data]);
    const tasks = useMemo(() => allTasks.filter((task) => !isInternalAgentTask(task)), [allTasks]);

    return {
        tasks,
        allTasks,
        error: query.data ? null : query.error,
        refreshFailed: Boolean(query.data && query.error),
        hasMore: query.hasNextPage,
        fetchMore: query.fetchNextPage,
        loading: query.isLoading,
        refreshing: query.isFetching,
        /** 正在同步且还没有任何数据：消费方应显示加载态而不是空态 */
        syncing: query.isFetching && !query.data,
        refetch: query.refetch,
    };
}

export function useCanvasRecoveryMedia(projectId: string, nodes: CanvasNodeData[], enabled: boolean) {
    const query = useCanvasWorkspaceTasks(projectId, enabled, "media");
    const { allTasks, hasMore, refreshing, refreshFailed, fetchMore } = query;
    const media = useMemo(() => unlinkedCanvasMedia(projectId, nodes, allTasks), [projectId, nodes, allTasks]);
    // 画布快照可能只有旧任务，甚至连新节点也没有。已关联的整页不能作为没有遗漏的依据。
    useEffect(() => {
        if (enabled && !media.size && hasMore && !refreshing && !refreshFailed) void fetchMore({ cancelRefetch: false });
    }, [enabled, media.size, allTasks, hasMore, refreshing, refreshFailed, fetchMore]);
    return { ...query, media };
}

function isInternalAgentTask(task: GenerationTask) {
    return task.operation?.startsWith("cloud_agent") === true;
}
