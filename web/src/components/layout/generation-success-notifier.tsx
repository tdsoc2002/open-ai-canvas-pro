import { App } from "antd";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";

import { currentLocale, translate } from "@/i18n";
import { generationNoticeKind, generationNoticePromptExcerpt, generationNoticeThumbnail } from "@/lib/generation-notice";
import { taskBillingLabel } from "@/lib/generation-task-billing";
import { workspacePath, workspaceTeamId } from "@/lib/workspace-routes";
import { parseBackendGenerationResult } from "@/services/api/generation-task";
import { ApiError } from "@/services/api/request";
import { resourceFileUrl } from "@/services/api/resources";
import { queryGenerationTask, type GenerationTask } from "@/services/api/task-center";
import { forgetGenerationTask, staleActiveGenerationTaskIds, subscribeGenerationTaskSuccess } from "@/services/generation-completion-tracker";
import { installNotificationAudioUnlock, playGenerationSuccessSound } from "@/services/notification-sound";
import { remindHiddenTab } from "@/services/tab-attention";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useNotificationPreferencesStore } from "@/stores/use-notification-preferences-store";
import { useUserStore } from "@/stores/use-user-store";

import "./generation-success-notifier.css";

/** 同一批（工作台多张、画布多图）在这个窗口内合并成一条通知、一声提示音。 */
const FLUSH_DELAY_MS = 600;
/** 页面自己的轮询停止后（例如离开画布），继续低频查询仍在运行的任务。 */
const WATCH_INTERVAL_MS = 10_000;
const WATCH_STALE_MS = 12_000;
const WATCH_MAX_AGE_MS = 3 * 60 * 60 * 1000;
const WATCH_LIMIT = 8;
const NOTICE_DURATION_SEC = 6;

function resolveCompletedTaskThumbnail(task: GenerationTask): string {
    const direct = generationNoticeThumbnail(task);
    if (direct) return direct;
    if (task.resultJson) {
        try {
            const parsed = parseBackendGenerationResult(task);
            const fromImage = parsed.images?.[0]?.dataUrl;
            if (fromImage) return fromImage;
            const fromVideoPoster = parsed.video?.videoPreview?.content;
            if (fromVideoPoster) return fromVideoPoster;
        } catch {
            // ignore malformed resultJson and fall through to archivedOutputs
        }
    }
    const archivedImageId = task.previewKind !== "video" ? task.archivedOutputs?.find((item) => item.mediaType === "image")?.resourceId : "";
    return archivedImageId ? resourceFileUrl(archivedImageId) : "";
}

/**
 * 生成完成提醒：页面可见时右上角弹出带动效的通知并播放提示音；标签页在后台时先出声并在标签上计数，
 * 回到页面再补一条汇总通知。开关在「设置 → 偏好设置 → 通知」，默认开启。
 */
export function GenerationSuccessNotifier() {
    const { notification } = App.useApp();
    const navigate = useNavigate();
    const { pathname } = useLocation();
    const pathnameRef = useRef(pathname);
    pathnameRef.current = pathname;
    const userId = useUserStore((state) => state.user?.id || "");
    const taskCenterEnabled = useUserStore((state) => state.features.taskCenterEnabled);
    const taskCenterEnabledRef = useRef(taskCenterEnabled);
    taskCenterEnabledRef.current = taskCenterEnabled;

    const soundEnabled = useNotificationPreferencesStore((state) => state.generationNotice && state.generationSound);
    useEffect(() => {
        if (userId && soundEnabled) return installNotificationAudioUnlock();
    }, [userId, soundEnabled]);

    useEffect(() => {
        if (!userId) return;
        let buffer: GenerationTask[] = [];
        let awayTasks: GenerationTask[] = [];
        let flushTimer: ReturnType<typeof setTimeout> | undefined;

        const show = (tasks: GenerationTask[], away: boolean) => {
            const first = tasks[0];
            if (!first) return;
            const projects = useCanvasStore.getState().projects;
            const canvasIds = new Set(tasks.map((task) => task.projectId || ""));
            const canvasId = canvasIds.size === 1 && first.projectId && projects.some((project) => project.id === first.projectId) ? first.projectId : "";
            const canvasTitle = canvasId ? projects.find((project) => project.id === canvasId)?.title?.trim() || translate("nav.pageTitles.canvas") : "";
            const current = pathnameRef.current;
            const taskCenterPath = !workspaceTeamId && taskCenterEnabledRef.current ? "/tasks" : "";
            const target = canvasId ? workspacePath(`/canvas/${encodeURIComponent(canvasId)}`) : taskCenterPath;
            const showAction = Boolean(target && current !== target && (!canvasId || !current.startsWith(`${target}/`)));
            const kind = generationNoticeKind(first);
            const titleText = tasks.length > 1 ? translate(away ? "shell.generationNotice.awayDone" : "shell.generationNotice.batchDone", { count: tasks.length }) : translate(`shell.generationNotice.done.${kind || "image"}`);

            const thumbnail = resolveCompletedTaskThumbnail(first);
            const assetTitle = tasks.length === 1 ? first.clientContext?.assetTitle?.trim() || "" : "";
            const excerpt = tasks.length === 1 ? generationNoticePromptExcerpt(first.prompt) : "";
            const subjectLine = tasks.length === 1 ? assetTitle || excerpt || canvasTitle : canvasTitle;

            const durationText = tasks.length === 1 ? completedDurationText(first.startedAt || first.createdAt, first.completedAt) : "";
            const creditsEnabled = useUserStore.getState().features.creditsEnabled;
            const billingText = creditsEnabled && tasks.length === 1 && first.billing ? taskBillingLabel(first.billing) : "";
            const extraCanvasText = tasks.length === 1 && canvasTitle && subjectLine !== canvasTitle && !durationText && !billingText ? canvasTitle : "";
            const metaLine = [durationText, billingText, extraCanvasText].filter(Boolean).join(" · ");

            const key = `generation-success:${first.id}`;
            notification.open({
                key,
                className: "generation-success-notice",
                role: "status",
                duration: NOTICE_DURATION_SEC,
                pauseOnHover: true,
                title: null,
                description: (
                    <TactileSuccessCard
                        thumbnail={thumbnail}
                        title={titleText}
                        subject={subjectLine}
                        meta={metaLine}
                        actionLabel={showAction ? translate(canvasId ? "shell.generationNotice.viewCanvas" : "shell.generationNotice.viewTasks") : ""}
                        onAction={
                            showAction
                                ? () => {
                                      notification.destroy(key);
                                      navigate(target);
                                  }
                                : undefined
                        }
                    />
                ),
            });
        };

        const flush = () => {
            flushTimer = undefined;
            const tasks = buffer;
            buffer = [];
            const preferences = useNotificationPreferencesStore.getState();
            if (!tasks.length || !preferences.generationNotice) return;
            if (preferences.generationSound) playGenerationSuccessSound();
            if (remindHiddenTab(tasks.length)) {
                awayTasks.push(...tasks);
                return;
            }
            show(tasks, false);
        };

        const unsubscribe = subscribeGenerationTaskSuccess((task) => {
            if (!generationNoticeKind(task)) return;
            buffer.push(task);
            flushTimer ??= setTimeout(flush, FLUSH_DELAY_MS);
        });

        // 后台期间的完成先只出声和计数；回到页面时补一条通知，用户才看得到动效与入口。
        const showAwayTasks = () => {
            if (document.visibilityState !== "visible" || !awayTasks.length) return;
            const tasks = awayTasks;
            awayTasks = [];
            if (useNotificationPreferencesStore.getState().generationNotice) show(tasks, true);
        };
        document.addEventListener("visibilitychange", showAwayTasks);

        const watch = window.setInterval(() => {
            if (!useNotificationPreferencesStore.getState().generationNotice) return;
            for (const id of staleActiveGenerationTaskIds(WATCH_STALE_MS, WATCH_MAX_AGE_MS, WATCH_LIMIT)) {
                // 查询结果经 task-center 汇入完成跟踪；任务已删除时停止跟踪，其余失败下一轮再试。
                void queryGenerationTask(id).catch((error) => {
                    if (error instanceof ApiError && (error.status === 404 || error.reason === "not_found")) forgetGenerationTask(id);
                });
            }
        }, WATCH_INTERVAL_MS);

        return () => {
            unsubscribe();
            if (flushTimer) clearTimeout(flushTimer);
            window.clearInterval(watch);
            document.removeEventListener("visibilitychange", showAwayTasks);
        };
    }, [navigate, notification, userId]);

    return null;
}

function TactileSuccessCard({ thumbnail, title, subject, meta, actionLabel, onAction }: { thumbnail: string; title: string; subject: string; meta: string; actionLabel: string; onAction?: () => void }) {
    const [failedSrc, setFailedSrc] = useState("");
    const showThumb = Boolean(thumbnail) && failedSrc !== thumbnail;
    return (
        <div className="generation-success-card">
            <div className="generation-success-row">
                {showThumb ? (
                    <span className="generation-success-mat" aria-hidden="true">
                        <img className="generation-success-notice-thumb" src={thumbnail} alt="" width={46} height={46} onError={() => setFailedSrc(thumbnail)} />
                    </span>
                ) : (
                    <span className="generation-success-tile" aria-hidden="true">
                        <GenerationSuccessMark />
                    </span>
                )}
                <div className="generation-success-copy">
                    <div className="generation-success-heading">
                        <span className="generation-success-dot" aria-hidden="true" />
                        <span className="generation-success-heading-text" title={title}>
                            {title}
                        </span>
                    </div>
                    {subject ? (
                        <div className="generation-success-subject" title={subject}>
                            {subject}
                        </div>
                    ) : null}
                    {meta ? (
                        <div className="generation-success-meta" title={meta}>
                            {meta}
                        </div>
                    ) : null}
                </div>
                {actionLabel && onAction ? (
                    <button type="button" className="generation-success-ink-cta" onClick={onAction}>
                        {actionLabel}
                    </button>
                ) : null}
            </div>
        </div>
    );
}

function GenerationSuccessMark() {
    return (
        <span className="generation-success-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" focusable="false">
                <circle cx="12" cy="12" r="9.25" />
                <path pathLength={1} d="M8.3 12.3l2.5 2.5 5-5.2" />
            </svg>
        </span>
    );
}

function completedDurationText(startedAt?: string, completedAt?: string) {
    if (!startedAt || !completedAt) return "";
    const start = new Date(startedAt).getTime();
    const end = new Date(completedAt).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return "";
    const totalSeconds = Math.max(1, Math.round((end - start) / 1_000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    const compact = minutes > 0 ? `${minutes}m ${String(seconds).padStart(2, "0")}s` : `${totalSeconds}s`;
    return currentLocale().startsWith("zh") ? `耗时 ${compact}` : compact;
}
