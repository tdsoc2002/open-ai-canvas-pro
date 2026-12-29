import { App, Button } from "antd";
import { AlertCircle, Bug, Copy, RefreshCw, RotateCcw, X } from "@/components/ui/icons";
import { useTranslation } from "react-i18next";

import { AppModal } from "@/components/ui/product/app-modal";
import { TaskOriginalDownload } from "@/components/task-original-download";
import { RelativeTime } from "@/components/ui/product/relative-time";
import { currentLocale, translate } from "@/i18n";
import { canRetryGenerationTask, formatTaskKind, generationTaskShowsProgress, generationTaskStageLabel, mediaDeliverySummary } from "@/lib/generation-task-display";
import { progressFillStyle } from "@/lib/progress-fill";
import { formatTaskLog, type GenerationTask, type TaskLog } from "@/services/api/task-center";
import { taskGenerationParameters, type TaskParameterKind } from "./task-generation-parameters";
import { taskResultMedia, taskResultText } from "./task-result-media";
import { TaskResultPreview } from "./task-result-preview";
import { isTaskActive, isTaskFailed, providerCancelStatusLabel, taskAttentionReason, TaskBilling, taskMediaKind, TaskStatusPill, taskTone } from "./task-shared";

type TaskDetailModalProps = {
    task: GenerationTask | null;
    isAdmin: boolean;
    loading: boolean;
    logs: TaskLog[];
    logsLoading: boolean;
    actingId: string;
    canvasName: string;
    modelName: string;
    creditsEnabled: boolean;
    onClose: () => void;
    onRetry: (task: GenerationTask) => void;
    onQueryProvider: (task: GenerationTask) => void;
    onExportDiagnostics: (task: GenerationTask) => void;
    onPreviewMedia: (media: { url: string; kind: "image" | "video"; title: string }) => void;
};

export function TaskDetailModal({ task, isAdmin, loading, logs, logsLoading, actingId, canvasName, modelName, creditsEnabled, onClose, onRetry, onQueryProvider, onExportDiagnostics, onPreviewMedia }: TaskDetailModalProps) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const kind = task ? taskMediaKind(task) : "text";
    const showPreview = Boolean(task && (!isTaskFailed(task) || task.previewUrl || (kind === "text" ? taskResultText(task.resultJson, task.textDraft) : taskResultMedia(task.resultJson, kind).length)));
    const copyText = async (value: string) => {
        try {
            await navigator.clipboard.writeText(value);
            message.success(t("library.tasks.detail.copied"));
        } catch {
            message.error(t("library.tasks.detail.copyFailed"));
        }
    };

    return (
        <AppModal
            open={Boolean(task)}
            onCancel={onClose}
            footer={null}
            title={<span className="sr-only">{t("library.tasks.row.viewDetail")}</span>}
            styles={{ header: { margin: 0 } }}
            closable={false}
            centered
            width={`min(${showPreview ? 1120 : 480}px, calc(100vw - 2 * var(--space-4)))`}
            rootClassName="task-detail-modal-root"
            flush
        >
            {task ? (
                <TaskDetailContent
                    key={task.id}
                    task={task}
                    kind={kind}
                    isAdmin={isAdmin}
                    showPreview={showPreview}
                    loading={loading}
                    logs={logs}
                    logsLoading={logsLoading}
                    acting={actingId === task.id}
                    canvasName={canvasName}
                    modelName={modelName}
                    creditsEnabled={creditsEnabled}
                    onClose={onClose}
                    onRetry={() => onRetry(task)}
                    onQueryProvider={() => onQueryProvider(task)}
                    onExportDiagnostics={() => onExportDiagnostics(task)}
                    onPreviewMedia={onPreviewMedia}
                    onCopy={(value) => void copyText(value)}
                />
            ) : null}
        </AppModal>
    );
}

function TaskDetailContent({
    task,
    kind,
    isAdmin,
    showPreview,
    loading,
    logs,
    logsLoading,
    acting,
    canvasName,
    modelName,
    creditsEnabled,
    onClose,
    onRetry,
    onQueryProvider,
    onExportDiagnostics,
    onPreviewMedia,
    onCopy,
}: Omit<TaskDetailModalProps, "task" | "actingId" | "onRetry" | "onQueryProvider" | "onExportDiagnostics"> & {
    task: GenerationTask;
    kind: TaskParameterKind;
    showPreview: boolean;
    acting: boolean;
    onRetry: () => void;
    onQueryProvider: () => void;
    onExportDiagnostics: () => void;
    onCopy: (value: string) => void;
}) {
    const { t } = useTranslation();
    const active = isTaskActive(task);
    const failed = isTaskFailed(task);
    const canRetry = canRetryGenerationTask(task);
    const canQueryProvider = isAdmin && canQueryProviderTask(task);
    const stageLabel = generationTaskStageLabel(task);
    const title = task.prompt || t("library.tasks.row.untitled");
    const kindTitle = t(kind === "video" ? "library.tasks.page.kindVideo" : kind === "image" ? "library.tasks.page.kindImage" : kind === "audio" ? "library.tasks.gallery.kindAudio" : "library.tasks.page.kindText");
    const billing = creditsEnabled ? task.billing : undefined;
    const failureReason = failed && (task.error || task.mediaStage || task.providerCancelStatus || !canRetry) ? taskAttentionReason(task) : "";

    return (
        <div className={showPreview ? "task-detail" : "task-detail is-without-preview"} data-tone={taskTone(task)}>
            {showPreview ? <TaskResultPreview task={task} kind={kind} title={title} loading={loading} onPreview={onPreviewMedia} /> : null}
            <aside className="task-detail-side">
                {task.status !== "succeeded" && task.archivedOutputs?.length ? (
                    <div className="flex flex-wrap gap-2">
                        {task.archivedOutputs.map((item) => (
                            <TaskOriginalDownload key={item.outputIndex} number={item.outputIndex + 1} resourceId={item.resourceId} />
                        ))}
                    </div>
                ) : null}
                <header className="task-detail-header">
                    <div className="task-detail-heading">
                        <h2>{kindTitle}</h2>
                        <div className="task-detail-sub">
                            <TaskStatusPill task={task} />
                            <RelativeTime value={task.createdAt} />
                        </div>
                    </div>
                    <button type="button" className="task-detail-close" aria-label={t("common.close")} onClick={onClose}>
                        <X />
                    </button>
                </header>
                <div className="task-detail-info-scroll" tabIndex={0} role="region" aria-label={t("library.tasks.detail.info")} aria-busy={loading}>
                    {failureReason ? (
                        <div className="task-detail-alert" role="alert">
                            <AlertCircle aria-hidden="true" />
                            <p>{failureReason}</p>
                        </div>
                    ) : null}

                    {active ? (
                        <div className="task-detail-progress" role="progressbar" aria-label={stageLabel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={task.progress || 0}>
                            <span>
                                <span>{stageLabel}</span>
                                {generationTaskShowsProgress(task) ? <strong>{task.progress || 0}%</strong> : null}
                            </span>
                            <i>
                                <b style={progressFillStyle(generationTaskShowsProgress(task) ? task.progress || 0 : 0)} />
                            </i>
                        </div>
                    ) : null}

                    {task.prompt ? (
                        <section className="task-detail-section">
                            <div className="task-detail-section-head">
                                <h3>{t("library.tasks.detail.prompt")}</h3>
                                <button type="button" className="task-detail-text-action" onClick={() => onCopy(task.prompt)}>
                                    <Copy aria-hidden="true" />
                                    {t("library.tasks.detail.copyPrompt")}
                                </button>
                            </div>
                            <p className="task-detail-prompt">{task.prompt}</p>
                        </section>
                    ) : null}

                    <TaskGenerationParameters inputJson={task.inputJson} kind={kind} modelName={modelName} billing={billing} isAdmin={isAdmin} />
                    {isAdmin ? <TaskAdminDetails task={task} loading={loading} logs={logs} logsLoading={logsLoading} canvasName={canvasName} onCopy={onCopy} /> : null}
                </div>

                {canRetry || task.canRecoverMedia || (isAdmin && failed) ? (
                    <footer className="task-detail-footer">
                        {isAdmin && failed ? (
                            <Button icon={<Bug className="size-4" />} onClick={onExportDiagnostics}>
                                {t("library.tasks.detail.exportDiagnostics")}
                            </Button>
                        ) : null}
                        {canQueryProvider ? (
                            <Button icon={<RefreshCw className="size-4" />} loading={acting} onClick={onQueryProvider}>
                                {t("library.tasks.detail.queryProvider")}
                            </Button>
                        ) : null}
                        {task.canRecoverMedia ? (
                            <Button type="primary" icon={<RefreshCw className="size-4" />} loading={acting} onClick={onRetry}>
                                {t("library.tasks.row.retrySave")}
                            </Button>
                        ) : canRetry ? (
                            <Button type="primary" icon={<RotateCcw className="size-4" />} loading={acting} onClick={onRetry}>
                                {t("library.tasks.row.retryTask")}
                            </Button>
                        ) : null}
                    </footer>
                ) : null}
            </aside>
        </div>
    );
}

function TaskAdminDetails({ task, loading, logs, logsLoading, canvasName, onCopy }: Pick<TaskDetailModalProps, "loading" | "logs" | "logsLoading" | "canvasName"> & { task: GenerationTask; onCopy: (value: string) => void }) {
    const { t } = useTranslation();
    const facts = [
        { label: t("library.tasks.detail.canvas"), value: canvasName },
        { label: t("library.tasks.detail.kind"), value: formatTaskKind(task) },
        ...(task.mediaStage ? [{ label: t("library.tasks.detail.delivery"), value: mediaDeliverySummary(task.status, task.mediaStage, task.error) }] : []),
        { label: t("library.tasks.detail.attempts"), value: t("library.tasks.detail.attemptValue", { count: task.attempts }) },
        { label: t("library.tasks.detail.createdAt"), value: formatDate(task.createdAt) },
        { label: t("library.tasks.detail.startedAt"), value: formatDate(task.startedAt) },
        { label: t("library.tasks.detail.completedAt"), value: formatDate(task.completedAt) },
        { label: t("library.tasks.detail.duration"), value: formatTaskDuration(task) },
        ...(task.providerCancelStatus ? [{ label: t("library.tasks.detail.providerCancel"), value: providerCancelStatusLabel(task) }] : []),
        ...(task.providerCancelRequestedAt ? [{ label: t("library.tasks.detail.cancelRequestedAt"), value: formatDate(task.providerCancelRequestedAt) }] : []),
    ];

    return (
        <details className="task-detail-raw">
            <summary>{t("library.tasks.detail.info")}</summary>
            <div className="task-detail-admin-body">
                <button type="button" className="task-detail-id" title={t("library.tasks.detail.taskId")} onClick={() => onCopy(task.id)}>
                    <span>{t("library.tasks.detail.taskId")}</span>
                    <code>{task.id}</code>
                    <Copy aria-hidden="true" />
                </button>
                <dl className="task-detail-facts">
                    {facts
                        .filter(({ value }) => value && value !== "-")
                        .map(({ label, value }) => (
                            <div key={label}>
                                <dt>{label}</dt>
                                <dd title={value}>{value}</dd>
                            </div>
                        ))}
                </dl>
                <section className="task-detail-section">
                    <h3>{t("library.tasks.detail.logs")}</h3>
                    {logsLoading ? (
                        <div className="task-detail-empty">{t("library.tasks.detail.logsLoading")}</div>
                    ) : logs.length ? (
                        <ol className="task-detail-logs">
                            {logs.map((log) => (
                                <li key={log.id} data-level={log.level}>
                                    <time dateTime={log.createdAt}>{formatLogTime(log.createdAt)}</time>
                                    <span className="task-detail-log-level">{log.level.toUpperCase()}</span>
                                    <span className="task-detail-log-message">{formatTaskLog(log)}</span>
                                </li>
                            ))}
                        </ol>
                    ) : (
                        <div className="task-detail-empty">{t("library.tasks.detail.noLogs")}</div>
                    )}
                </section>
                {task.resultJson || loading ? (
                    <details className="task-detail-raw">
                        <summary>{t("library.tasks.detail.result")}</summary>
                        <pre>{task.resultJson ? formatTaskJson(task.resultJson) : t("library.tasks.detail.loading")}</pre>
                    </details>
                ) : null}
            </div>
        </details>
    );
}

function canQueryProviderTask(task: GenerationTask) {
    return task.status === "failed" && !task.mediaStage && (task.type.startsWith("canvas_video") || task.type.startsWith("video_")) && Boolean(task.providerRequestId);
}

const userParameterKeys = new Set(["quality", "count", "outputFormat", "transparentBackground", "watermark", "voice", "audioFormat", "audioSpeed", "audioLanguage", "audioDialect"]);

function TaskGenerationParameters({ inputJson, kind, modelName, billing, isAdmin }: { inputJson?: string; kind: TaskParameterKind; modelName: string; billing?: GenerationTask["billing"]; isAdmin: boolean }) {
    const { t } = useTranslation();
    const { resolution, ratio, duration, audio, unavailable, extras = [] } = taskGenerationParameters(inputJson, kind);
    const automatic = (value: string | undefined) => (value === "auto" ? t("library.tasks.params.automatic") : value);
    const rows = [
        { key: "model", label: t("library.tasks.detail.model"), value: modelName },
        ...(kind === "image" || kind === "video"
            ? [
                  { key: "resolution", label: t("library.tasks.params.resolution"), value: automatic(resolution) },
                  { key: "ratio", label: t("library.tasks.params.ratio"), value: automatic(ratio) },
              ]
            : []),
        ...(kind === "video"
            ? [
                  { key: "duration", label: t("library.tasks.params.duration"), value: duration === "auto" ? automatic(duration) : duration === undefined ? undefined : t("library.tasks.params.seconds", { seconds: duration }) },
                  { key: "audio", label: t("library.tasks.params.audio"), value: audio === undefined ? undefined : t(audio ? "library.tasks.params.enabled" : "library.tasks.params.disabled") },
              ]
            : []),
        ...extras
            .filter(({ key }) => isAdmin || userParameterKeys.has(key))
            .map(({ key, value }) => {
                const formatted =
                    typeof value === "boolean"
                        ? t(value ? "library.tasks.params.enabled" : "library.tasks.params.disabled")
                        : key === "count" || key === "referenceImages"
                          ? t("library.tasks.params.imageCount", { count: value })
                          : key === "referenceVideos" || key === "referenceAudios"
                            ? t("library.tasks.params.referenceCount", { count: value })
                            : key === "audioSpeed"
                              ? t("library.tasks.params.speedValue", { speed: value })
                              : key === "thinking" && (value === "off" || value === "none")
                                ? t("library.tasks.params.disabled")
                                : key === "thinking" && value === "deep"
                                  ? t("library.tasks.params.thinkingDeep")
                                  : automatic(String(value));
                return { key, label: t(`library.tasks.params.${key}`), value: formatted };
            }),
    ];
    const recorded = rows.filter(({ value }) => Boolean(value));
    if (!recorded.length && !billing && !(isAdmin && unavailable)) return null;

    return (
        <section className="task-detail-section">
            <h3>{t("library.tasks.params.generationTitle")}</h3>
            {recorded.length || billing ? (
                <dl className="task-detail-generation-parameters">
                    {recorded.map(({ key, label, value }) => (
                        <div key={key}>
                            <dt>{label}</dt>
                            <dd>{value}</dd>
                        </div>
                    ))}
                    {billing ? (
                        <div>
                            <dt>{t("library.tasks.detail.billing")}</dt>
                            <dd>
                                <TaskBilling billing={billing} />
                            </dd>
                        </div>
                    ) : null}
                </dl>
            ) : null}
            {isAdmin && unavailable ? (
                <div className="task-detail-empty" role="status">
                    {t("library.tasks.params.unavailable")}
                </div>
            ) : null}
        </section>
    );
}

function formatDate(value?: string) {
    if (!value) return "-";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString(currentLocale());
}

function formatLogTime(value: string) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString(currentLocale(), { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatTaskDuration(task: GenerationTask) {
    if (!task.createdAt) return "-";
    const start = new Date(task.startedAt || task.createdAt).getTime();
    const end = task.completedAt ? new Date(task.completedAt).getTime() : isTaskActive(task) ? Date.now() : Number.NaN;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "-";
    const totalSeconds = Math.max(0, Math.floor((end - start) / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return minutes ? translate("library.tasks.detail.durationMinutes", { minutes, seconds }) : translate("library.tasks.detail.durationSeconds", { seconds });
}

function formatTaskJson(value: string) {
    try {
        return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
        return value;
    }
}
