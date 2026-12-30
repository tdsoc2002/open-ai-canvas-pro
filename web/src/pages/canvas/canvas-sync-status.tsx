import { useEffect, useState } from "react";
import { App, Button, Popover } from "antd";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CloudCheck, RotateCw } from "@/components/ui/icons";
import type { CanvasNodeData } from "@/types/canvas";
import type { CanvasUploadQueueItem } from "@/components/canvas/canvas-upload-modal";
import { isCanvasUploadActive } from "@/lib/canvas/canvas-file-upload";
import { isLocalStorageKey } from "@/services/user-data-sync-media";
import { useSyncProgressStore } from "@/stores/use-sync-progress-store";
import type { CanvasTitleConflict } from "@/lib/canvas/canvas-sync-rebase";
import { readCanvasRecoveryCopies } from "@/lib/canvas/sync-recovery";
import { localForageStorageForScope } from "@/lib/localforage-storage";
import { assertCurrentUserSession, captureUserSession, getActiveUserScope } from "@/lib/user-scope";
import { resolveCanvasTitleConflict } from "@/services/user-data-sync";
import "./canvas-sync-status.css";

type CanvasSyncStatusProps = {
    projectId: string;
    nodes?: CanvasNodeData[];
    queue?: CanvasUploadQueueItem[];
    onRetryUploads?: () => void;
};

export function CanvasTitleConflicts({ projectId, apply }: { projectId: string; apply: (item: CanvasTitleConflict) => boolean }) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const conflicts = useSyncProgressStore((state) => state.syncingProjects[projectId]?.titleConflicts);
    const item = conflicts?.[0];
    if (!item) return null;
    const choose = (useRemote: boolean) => {
        const store = useSyncProgressStore.getState();
        const current = store.syncingProjects[projectId]?.titleConflicts;
        if (current?.[0] !== item || (useRemote && !apply(item))) return;
        void resolveCanvasTitleConflict(projectId, item).catch((error) => message.error(String(error)));
    };
    return (
        <Popover
            trigger="click"
            title={t(item.nodeId ? "canvasPage.syncStatus.nodeRename" : "canvasPage.syncStatus.projectRename")}
            content={
                <div className="flex max-w-xs flex-col items-start gap-2" data-canvas-no-zoom>
                    <Button className="h-auto max-w-full whitespace-normal break-all" onClick={() => choose(false)}>
                        {t("canvasPage.syncStatus.keepTitle", { title: item.localTitle })}
                    </Button>
                    <Button className="h-auto max-w-full whitespace-normal break-all" onClick={() => choose(true)}>
                        {t("canvasPage.syncStatus.usePeerTitle", { title: item.remoteTitle })}
                    </Button>
                </div>
            }
        >
            <button type="button" className="canvas-sync-status-trigger canvas-sync-status-trigger--pending h-8 cursor-pointer whitespace-nowrap text-xs" aria-haspopup="dialog">
                {t("canvasPage.syncStatus.renameConflict")}
            </button>
        </Popover>
    );
}

function CanvasRecoveryCopies({ projectId, scope }: { projectId: string; scope: string }) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const savedAt = useSyncProgressStore((state) => state.syncingProjects[projectId]?.recoverySavedAt);
    const [copies, setCopies] = useState<Awaited<ReturnType<typeof readCanvasRecoveryCopies>>>([]);
    useEffect(() => {
        let active = true;
        void readCanvasRecoveryCopies(localForageStorageForScope(scope), projectId).then(
            (items) => {
                if (active && scope === getActiveUserScope()) setCopies(items.reverse());
            },
            (error) => {
                if (active && scope === getActiveUserScope()) void message.error(String(error));
            },
        );
        return () => {
            active = false;
        };
    }, [projectId, scope, savedAt, message]);
    if (!copies.length) return null;
    const exportCopy = async ({ project }: (typeof copies)[number]) => {
        try {
            const session = captureUserSession();
            if (session.scope !== scope) return;
            const { exportCanvasProjects } = await import("@/lib/canvas/canvas-export");
            assertCurrentUserSession(session);
            await exportCanvasProjects([project], project.title);
        } catch (error) {
            void message.error(String(error));
        }
    };
    return (
        <Popover
            trigger="click"
            title={t("canvasPage.syncStatus.exportRecovery")}
            content={
                <div className="flex max-h-64 max-w-xs flex-col items-start gap-2 overflow-y-auto" data-canvas-no-zoom data-canvas-wheel-scroll>
                    {copies.map((copy, index) => (
                        <Button key={index} className="h-auto max-w-full whitespace-normal break-all" onClick={() => void exportCopy(copy)}>
                            {copy.project.title} · {new Date(copy.savedAt).toLocaleString()}
                        </Button>
                    ))}
                </div>
            }
        >
            <button type="button" className="canvas-sync-status-trigger canvas-sync-status-trigger--warning h-8 cursor-pointer whitespace-nowrap text-xs" aria-haspopup="dialog">
                {t("canvasPage.syncStatus.localCopies")}
            </button>
        </Popover>
    );
}

export function CanvasSyncStatus(props: CanvasSyncStatusProps) {
    const scope = getActiveUserScope();
    return (
        <>
            <CanvasRecoveryCopies key={JSON.stringify([scope, props.projectId])} projectId={props.projectId} scope={scope} />
            <CanvasSaveStatus {...props} />
        </>
    );
}

function CanvasSaveStatus({ nodes, queue, onRetryUploads, ...props }: CanvasSyncStatusProps) {
    const { t } = useTranslation();
    const status = new Map<string, "failed" | "local" | "binding" | "checking" | "pending">();
    for (const item of queue ?? []) {
        if (item.status === "error") status.set(item.nodeId, "failed");
        else if (item.status === "queued" || item.status === "uploading") status.set(item.nodeId, "pending");
    }
    for (const { id, metadata } of nodes ?? []) {
        if (metadata?.fileUpload === "error") status.set(id, "failed");
        else if (metadata?.fileUpload || metadata?.fileUploadBindingPending || metadata?.fileUploadId) {
            if (isLocalStorageKey(metadata.storageKey ?? "")) status.set(id, "local");
            else if (metadata.fileUploadBindingPending || !metadata.fileUpload) status.set(id, "binding");
            else if (metadata.fileUpload === "uploading" && !isCanvasUploadActive(props.projectId, id, metadata.fileUploadId)) status.set(id, "checking");
            else status.set(id, "pending");
        }
    }
    if (!status.size) return <DocumentSyncStatus {...props} />;
    const counts = { failed: 0, local: 0, binding: 0, checking: 0, pending: 0 };
    for (const state of status.values()) counts[state]++;
    const details = [
        counts.failed && t("canvasPage.syncStatus.uploadFailed", { count: counts.failed }),
        counts.local && t("canvasPage.syncStatus.uploadLocal", { count: counts.local }),
        counts.binding && t("canvasPage.syncStatus.uploadBinding", { count: counts.binding }),
        counts.checking && t("canvasPage.syncStatus.uploadChecking", { count: counts.checking }),
        counts.pending && t("canvasPage.syncStatus.uploadPending", { count: counts.pending }),
    ].filter(Boolean);
    const label = [...details, t("canvasPage.syncStatus.retryUploads")].join(" · ");
    return (
        <span className="inline-flex items-center gap-1">
            <DocumentSyncStatus {...props} hasAttachments />
            <button
                type="button"
                className={`canvas-attachment-status canvas-sync-status-trigger--${counts.failed ? "warning" : "pending"} inline-flex h-8 min-w-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-1.5 text-xs focus-visible:outline-2 focus-visible:outline-ring`}
                title={label}
                aria-label={label}
                onClick={onRetryUploads}
            >
                {details[0]}
                <RotateCw className="size-3.5 shrink-0" aria-hidden="true" />
            </button>
        </span>
    );
}

function DocumentSyncStatus({ projectId, hasAttachments }: { projectId: string; hasAttachments?: boolean }) {
    const { t } = useTranslation();
    const progress = useSyncProgressStore((state) => state.syncingProjects[projectId]);
    const failed = progress?.localPhase === "error" || progress?.phase === "error" || Boolean(progress?.errorKind);
    const waiting = !failed && progress?.phase === "pending" && Boolean(progress.leaseWait);
    const saving = !failed && !waiting && (progress?.phase === "pending" || progress?.phase === "saving" || progress?.phase === "uploading" || progress?.localPhase === "pending");
    const [delayed, setDelayed] = useState(false);
    useEffect(() => {
        setDelayed(false);
        if (!saving) return;
        const timer = window.setTimeout(() => setDelayed(true), 15_000);
        return () => window.clearTimeout(timer);
    }, [projectId, saving, progress?.cloudRevision]);
    if (waiting) {
        return (
            <span className="canvas-sync-status-trigger canvas-sync-status-trigger--pending inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-full px-1.5 text-xs" role="status">
                <span className="canvas-sync-status-spinner size-4 motion-safe:animate-spin" aria-hidden="true" />
                {t("canvasPage.syncStatus.waitingForLease")}
            </span>
        );
    }
    if (failed || (saving && delayed)) {
        const reason = progress?.localPhase === "error" ? progress.localError : failed ? progress?.message : t("canvasPage.syncStatus.delayed");
        const summary = progress?.phase === "done" && progress.localPhase === "error" && progress.pendingChanges === 0 ? t("canvasPage.syncStatus.cloudSavedLocalFailed") : t("canvasPage.syncStatus.unsaved");
        const label = [summary, reason].filter(Boolean).join(" · ");
        return (
            <span className="canvas-sync-status-trigger canvas-sync-status-trigger--warning inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-full px-1.5 text-xs" role="status" aria-label={label} title={label}>
                <AlertTriangle className="size-4" aria-hidden="true" />
                {summary}
            </span>
        );
    }
    if (hasAttachments && !saving) return null;
    const tone = saving ? "pending" : progress?.phase === "done" ? "done" : "idle";
    const label = saving ? t("canvasPage.syncStatus.syncing") : progress?.phase === "done" ? t("canvasPage.syncStatus.synced") : t("canvasPage.syncStatus.notSynced");
    return (
        <span className={`canvas-sync-status-trigger canvas-sync-status-trigger--${tone} inline-flex size-8 items-center justify-center rounded-full`} role="status" aria-label={label} title={label}>
            {saving ? <span className="canvas-sync-status-spinner size-4 motion-safe:animate-spin" aria-hidden="true" /> : <CloudCheck className="size-4" />}
        </span>
    );
}
