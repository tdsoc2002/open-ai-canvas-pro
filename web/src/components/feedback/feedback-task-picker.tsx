import { useInfiniteQuery } from "@tanstack/react-query";
import { Button } from "antd";
import { useTranslation } from "react-i18next";

import { Check } from "@/components/ui/icons";
import { AppModal } from "@/components/ui/product/app-modal";
import { EmptyState } from "@/components/ui/product/empty-state";
import { currentLocale } from "@/i18n";
import { formatTaskKind, generationTaskStatusLabel } from "@/lib/generation-task-display";
import { workspaceTeamId } from "@/lib/workspace-routes";
import { listGenerationTaskPage, type GenerationTask } from "@/services/api/task-center";

type FeedbackTaskPickerProps = {
    userId: string;
    selectedTaskId?: string;
    onSelect: (task: GenerationTask) => void;
    onClose: () => void;
};

export function feedbackTaskTitle(task: GenerationTask) {
    return task.clientContext?.assetTitle?.trim() || task.prompt.trim() || formatTaskKind(task);
}

export function FeedbackTaskPicker({ userId, selectedTaskId, onSelect, onClose }: FeedbackTaskPickerProps) {
    const { t } = useTranslation();
    const history = useInfiniteQuery({
        queryKey: ["feedback-task-history", userId, workspaceTeamId],
        queryFn: ({ pageParam, signal }) => listGenerationTaskPage({ limit: 20, activeOnly: false, cursor: pageParam || undefined }, signal),
        initialPageParam: "",
        getNextPageParam: (page) => page.nextCursor,
    });
    const tasks = history.data?.pages.flatMap((page) => page.tasks) ?? [];

    return (
        <AppModal open width={520} title={t("account.feedback.attachTask")} onCancel={onClose} footer={null}>
            <div className="max-h-[min(55dvh,24rem)] overflow-y-auto overscroll-contain">
                {history.isPending ? (
                    <p role="status" className="py-6 text-center text-sm text-muted-foreground">
                        {t("account.layout.state.loading")}
                    </p>
                ) : null}
                {tasks.length > 0 ? (
                    <ul className="m-0 list-none divide-y divide-border p-0">
                        {tasks.map((task) => (
                            <li key={task.id}>
                                <button
                                    type="button"
                                    aria-pressed={task.id === selectedTaskId}
                                    className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-2.5 text-start hover:bg-muted focus-visible:outline focus-visible:outline-ring"
                                    onClick={() => onSelect(task)}
                                >
                                    <span className="min-w-0">
                                        <span className="block truncate text-sm font-medium text-foreground">{feedbackTaskTitle(task)}</span>
                                        <span className="block text-xs text-muted-foreground">{[formatTaskKind(task), generationTaskStatusLabel(task), new Date(task.createdAt).toLocaleString(currentLocale())].filter(Boolean).join(" · ")}</span>
                                    </span>
                                    {task.id === selectedTaskId ? <Check size={16} className="shrink-0" aria-hidden /> : null}
                                </button>
                            </li>
                        ))}
                    </ul>
                ) : history.isSuccess ? (
                    <EmptyState size="compact" title={t("account.feedback.noTasks")} />
                ) : null}
                {history.isError ? (
                    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                        <span>{history.error.message}</span>
                        <Button size="small" onClick={() => void (history.isFetchNextPageError ? history.fetchNextPage() : history.refetch())}>
                            {t("common.retry")}
                        </Button>
                    </div>
                ) : history.hasNextPage ? (
                    <Button block className="mt-3" loading={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
                        {t("nav.sidebar.loadMore")}
                    </Button>
                ) : null}
            </div>
        </AppModal>
    );
}
