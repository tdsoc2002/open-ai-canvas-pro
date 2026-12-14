import { History, RefreshCw } from "@/components/ui/icons";
import { App, Button } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { WorkspaceState } from "@/components/layout/workspace-state";
import { currentLocale } from "@/i18n";
import { recoveredMediaPayload, unlinkedCanvasMedia, type RecoveredMediaPayload } from "@/lib/canvas/canvas-video-recovery";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { commitRemoteAssetChange, saveRecoveredCanvasMedia } from "@/services/user-data-sync";
import { assertGenerationAssetsNotDeleted } from "@/services/project-asset-sync";
import { getGenerationOutputAsset } from "@/services/asset-library";
import type { ArchivedTaskOutput, GenerationTask } from "@/services/api/task-center";
import type { CanvasNodeData } from "@/types/canvas";
import { TaskListItem } from "./canvas-workspace-task-list-item";

type Props = {
    projectId: string;
    nodes: CanvasNodeData[];
    tasks: GenerationTask[];
    recoveryMedia?: ReadonlyMap<string, ArchivedTaskOutput[]>;
    onToggleMedia: () => void;
    hasMore: boolean;
    onLoadMore: () => void;
    refreshFailed: boolean;
    refreshing?: boolean;
    onRefresh?: () => void;
    onCancelTask?: (task: GenerationTask) => void;
    onRestoreAsset: (payload: RecoveredMediaPayload, resourceId: string, signal: AbortSignal) => Promise<CanvasNodeData>;
    onFocus: (id: string) => void;
};

export function CanvasWorkspaceHistoryPanel({ projectId, nodes, tasks, recoveryMedia, onToggleMedia, hasMore, onLoadMore, refreshFailed, refreshing, onRefresh, onCancelTask, onRestoreAsset, onFocus }: Props) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const [restoring, setRestoring] = useState("");
    const request = useRef<AbortController | null>(null);
    const mediaOnly = recoveryMedia !== undefined;
    const results = useMemo(() => recoveryMedia ?? unlinkedCanvasMedia(projectId, nodes, tasks), [projectId, nodes, tasks, recoveryMedia]);
    const latest = useRef(results);
    latest.current = results;
    const visible = mediaOnly ? tasks.filter((task) => results.has(task.id)) : tasks;
    const outputCount = visible.reduce((count, task) => count + (results.get(task.id)?.length ?? 0), 0);
    useEffect(() => () => request.current?.abort(), []);

    const restore = async (task: GenerationTask, { outputIndex, mediaType, resourceId }: ArchivedTaskOutput) => {
        if (request.current) return;
        const controller = new AbortController();
        const current = () => !controller.signal.aborted && latest.current.get(task.id)?.some((output) => output.resourceId === resourceId && output.outputIndex === outputIndex);
        request.current = controller;
        setRestoring(resourceId);
        let inserted = false;
        let sessionSignal: AbortSignal | undefined;
        try {
            const session = captureUserSession();
            sessionSignal = session.signal;
            const asset = await getGenerationOutputAsset(task.id, resourceId, controller.signal);
            assertCurrentUserSession(session);
            if (!current()) return;
            const payload = asset.kind === mediaType && recoveredMediaPayload(asset, resourceId);
            if (!payload) throw new Error(t("canvasPage.taskRecovery.noOutput"));
            await commitRemoteAssetChange(async () => {
                await assertGenerationAssetsNotDeleted([asset.id], session.scope);
                assertCurrentUserSession(session);
                return asset;
            });
            assertCurrentUserSession(session);
            if (!current()) return;
            const created = await onRestoreAsset(payload, resourceId, controller.signal);
            assertCurrentUserSession(session);
            inserted = true;
            if (!controller.signal.aborted) onFocus(created.id);
            await saveRecoveredCanvasMedia(projectId, undefined, mediaType, [{ nodeId: created.id, assetId: asset.id, resourceId }]);
            assertCurrentUserSession(session);
            if (!controller.signal.aborted) message.success(t("canvasPage.lifecycle.savedToCloud"));
        } catch (error) {
            if (controller.signal.aborted || sessionSignal?.aborted) return;
            if (inserted) message.warning(t("canvasC.workspaceHistory.savePending"));
            else message.error(error instanceof Error ? error.message : t("canvasPage.taskRecovery.recoveryUnavailable"));
        } finally {
            request.current = null;
            if (!controller.signal.aborted) setRestoring("");
        }
    };
    return (
        <>
            <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-2">
                <History className="size-3.5 shrink-0" />
                <span className="truncate text-xs font-semibold">{t("canvasC.workspaceHistory.title")}</span>
                <span className="tabular-nums text-foreground/50">{visible.length.toLocaleString(currentLocale())}</span>
                <span className="ml-auto">
                    <button type="button" className="icon-btn tip-down" data-tip={t("common.refresh")} aria-label={t("common.refresh")} onClick={onRefresh}>
                        <RefreshCw className={`size-3.5 ${refreshing ? "animate-spin" : ""}`} />
                    </button>
                </span>
            </header>

            <div className="flex shrink-0 items-center gap-2 px-2 pt-2">
                <Button size="small" aria-pressed={mediaOnly} type={mediaOnly ? "primary" : "default"} onClick={onToggleMedia}>
                    {t("canvasC.workspaceHistory.unlinkedMedia")}
                    {mediaOnly ? ` · ${outputCount}` : ""}
                </Button>
            </div>
            <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
                {visible.length ? (
                    <div className="space-y-0.5">
                        {visible.map((task) => {
                            const outputs = results.get(task.id);
                            return (
                                <div key={task.id}>
                                    <TaskListItem task={task} onCancelTask={onCancelTask} media={outputs} />
                                    {outputs ? (
                                        <div className="flex flex-wrap items-center justify-between gap-1 px-2 pb-2">
                                            <time className="text-xs text-muted-foreground" dateTime={task.createdAt}>
                                                {new Date(task.createdAt).toLocaleString(currentLocale(), { dateStyle: "short", timeStyle: "short" })}
                                            </time>
                                            {outputs.map((output) => (
                                                <Button key={output.resourceId} size="small" loading={restoring === output.resourceId} disabled={Boolean(restoring)} onClick={() => void restore(task, output)}>
                                                    {output.outputIndex > 0 || (task.archivedOutputs?.length || 0) > 1 ? `#${output.outputIndex + 1} · ` : ""}
                                                    {t("canvasC.workspaceHistory.restoreMedia")}
                                                </Button>
                                            ))}
                                        </div>
                                    ) : null}
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    <WorkspaceState icon="canvas" compact title={t(mediaOnly ? "canvasC.workspaceHistory.noUnlinked" : "canvasC.workspaceHistory.emptyTitle")} />
                )}
                {refreshFailed ? (
                    <p role="alert" className="px-2 text-xs text-status-error">
                        {t("library.tasks.page.loadFailed")}
                    </p>
                ) : null}
                {hasMore ? (
                    <div className="flex justify-center p-2">
                        <Button size="small" loading={refreshing} onClick={onLoadMore}>
                            {t("canvasC.workspaceHistory.older")}
                        </Button>
                    </div>
                ) : null}
            </div>
        </>
    );
}
