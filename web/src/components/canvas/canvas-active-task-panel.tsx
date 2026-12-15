import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "motion/react";
import { ChevronDown, ChevronUp, Clapperboard, FileText, Image, Maximize2, Music2, Sparkles, XCircle, type IconComponent } from "@/components/ui/icons";
import { type CSSProperties, type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { aceternityMotion } from "@/lib/aceternity-motion";
import { canvasThemes } from "@/lib/canvas-theme";
import { generationNoticePromptExcerpt, generationNoticeThumbnail } from "@/lib/generation-notice";
import { taskBillingLabel } from "@/lib/generation-task-billing";
import { canCancelGenerationTask, formatTaskKind, generationTaskPhase, generationTaskShowsProgress, generationTaskStageLabel, generationTaskStatusLabel } from "@/lib/generation-task-display";
import type { GenerationTask } from "@/services/api/task-center";
import { useActiveTheme } from "@/stores/use-theme-store";
import { useUserStore } from "@/stores/use-user-store";

import "./canvas-active-task-panel.css";

function taskTileIcon(task: GenerationTask): IconComponent {
    if (task.operation === "image_upscale" || task.prompt.trim() === "AI 超分") return Maximize2;
    if (task.type === "canvas_image") return Image;
    if (task.type === "canvas_video" || task.type.startsWith("video_")) return Clapperboard;
    if (task.type === "canvas_audio") return Music2;
    if (task.type === "canvas_text") return FileText;
    return Sparkles;
}

/** 实时测量右上角 AntD 通知列表的真实底边位置，保证专注模式、鼠标悬停暂停或多条通知展开时都不与任务浮层重叠。 */
function useTopRightNotificationOffset(panelRef: RefObject<HTMLDivElement | null>, enabled: boolean) {
    const [offsetY, setOffsetY] = useState(0);

    useEffect(() => {
        if (!enabled || typeof document === "undefined") {
            setOffsetY(0);
            return;
        }

        let resizeObserver: ResizeObserver | null = null;
        let listObserver: MutationObserver | null = null;
        let observedList: HTMLElement | null = null;

        const measure = () => {
            const listContent = document.querySelector<HTMLElement>(".ant-notification-topRight .ant-notification-list-content");
            const panel = panelRef.current;
            if (!listContent || !panel || listContent.childElementCount === 0 || listContent.offsetHeight <= 0) {
                setOffsetY((prev) => (prev === 0 ? prev : 0));
                return;
            }
            const listRect = listContent.getBoundingClientRect();
            const parentTop = panel.offsetParent instanceof HTMLElement ? panel.offsetParent.getBoundingClientRect().top : 0;
            const naturalTop = parentTop + panel.offsetTop;
            const next = Math.max(0, Math.ceil(listRect.bottom + 10 - naturalTop));
            setOffsetY((prev) => (prev === next ? prev : next));
        };

        const bindList = () => {
            const nextList = document.querySelector<HTMLElement>(".ant-notification-topRight .ant-notification-list-content");
            if (nextList === observedList) {
                measure();
                return;
            }
            resizeObserver?.disconnect();
            listObserver?.disconnect();
            observedList = nextList;
            if (nextList) {
                resizeObserver = new ResizeObserver(measure);
                resizeObserver.observe(nextList);
                listObserver = new MutationObserver(measure);
                listObserver.observe(nextList, { childList: true });
            }
            measure();
        };

        bindList();
        const bodyObserver = new MutationObserver(bindList);
        bodyObserver.observe(document.body, { childList: true });
        window.addEventListener("resize", measure, { passive: true });

        return () => {
            bodyObserver.disconnect();
            resizeObserver?.disconnect();
            listObserver?.disconnect();
            window.removeEventListener("resize", measure);
        };
    }, [enabled, panelRef]);

    return offsetY;
}

// 顶栏是绝对定位浮层，面板必须按调用方传入的 topInset 避让；专注模式隐藏顶栏时传小间距。
export function CanvasActiveTaskPanel({
    tasks,
    total = tasks.length,
    align = "right",
    topInset = "var(--canvas-topbar-offset)",
    onCancelTask,
}: {
    tasks: GenerationTask[];
    total?: number;
    align?: "left" | "right";
    topInset?: string;
    onCancelTask?: (task: GenerationTask) => void;
}) {
    const { t } = useTranslation();
    const activeTheme = useActiveTheme();
    const theme = canvasThemes[activeTheme];
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const reducedMotion = useReducedMotion();
    const panelRef = useRef<HTMLDivElement | null>(null);
    const noticeOffsetY = useTopRightNotificationOffset(panelRef, tasks.length > 0 && align === "right");
    const [now, setNow] = useState(() => Date.now());
    const [open, setOpen] = useState(false);
    const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);

    useEffect(() => {
        if (!tasks.length) return;
        const timer = window.setInterval(() => setNow(Date.now()), 1_000);
        return () => window.clearInterval(timer);
    }, [tasks.length]);

    useEffect(() => {
        if (expandedTaskId && !tasks.some((task) => task.id === expandedTaskId)) setExpandedTaskId(null);
    }, [expandedTaskId, tasks]);

    if (!tasks.length) return null;

    const hasNonQueued = tasks.some((item) => generationTaskPhase(item) !== "queued");
    const leadTask = tasks.find((item) => generationTaskPhase(item) !== "queued") || tasks[0]!;
    const leadElapsed = formatDuration(Math.max(0, now - parseTime(leadTask.startedAt || leadTask.createdAt)));
    const motionTransition = reducedMotion ? { duration: 0 } : aceternityMotion.spring.panel;

    return (
        <AnimatePresence initial={false}>
            <motion.div
                ref={panelRef}
                key="canvas-active-task-panel"
                data-canvas-no-zoom
                initial={{ opacity: 0, y: noticeOffsetY - 6, scale: 0.99 }}
                animate={{ opacity: 1, y: noticeOffsetY, scale: 1 }}
                exit={{ opacity: 0, y: noticeOffsetY - 6, scale: 0.99 }}
                transition={motionTransition}
                className={`tactile-task-panel-width pointer-events-none absolute z-[var(--z-panel-floating)] ${align === "left" ? "left-3" : "right-3"}`}
                style={{ top: topInset }}
            >
                <LayoutGroup id="canvas-active-tasks">
                    <motion.section
                        layout
                        data-canvas-dark={activeTheme === "dark" ? "true" : "false"}
                        className="tactile-task-card pointer-events-auto"
                        style={{ "--tt-danger": theme.accent.danger } as CSSProperties}
                        aria-label={t("canvasA.activeTasks.label")}
                    >
                        <motion.button
                            type="button"
                            layout
                            className="tactile-task-header"
                            onClick={() => setOpen((value) => !value)}
                            aria-expanded={open}
                            aria-controls="canvas-active-task-list"
                            title={t("canvasA.activeTasks.inProgress", { count: total })}
                        >
                            <span className="flex min-w-0 items-center gap-2">
                                <span className="tactile-eq" aria-hidden="true">
                                    <i />
                                    <i />
                                    <i />
                                </span>
                                <span className="truncate text-[var(--fs-ui)] font-semibold leading-5">{t("canvasA.activeTasks.title")}</span>
                                <span className="shrink-0 font-mono text-xs tabular-nums" style={{ color: "var(--tt-muted)" }} aria-hidden="true">
                                    · {total}
                                </span>
                                <span className="sr-only" aria-live="polite">
                                    {t("canvasA.activeTasks.inProgress", { count: total })}
                                </span>
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5">
                                <span className="tactile-time-well" aria-live="polite">
                                    {leadElapsed}
                                </span>
                                <span style={{ color: "var(--tt-muted)" }} aria-hidden="true">
                                    {open ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                                </span>
                            </span>
                        </motion.button>

                        <AnimatePresence initial={false}>
                            {open ? (
                                <motion.div
                                    id="canvas-active-task-list"
                                    layout
                                    initial={{ opacity: 0, height: 0 }}
                                    animate={{ opacity: 1, height: "auto" }}
                                    exit={{ opacity: 0, height: 0 }}
                                    transition={motionTransition}
                                    className="tactile-task-list thin-scrollbar"
                                >
                                    {tasks.map((task, index) => {
                                        const isFeatured = hasNonQueued ? generationTaskPhase(task) !== "queued" : index === 0;
                                        return (
                                            <TactileTaskItem
                                                key={task.id}
                                                task={task}
                                                queueNumber={index + 1}
                                                featured={isFeatured}
                                                expanded={expandedTaskId === task.id}
                                                onToggle={() => setExpandedTaskId((current) => (current === task.id ? null : task.id))}
                                                onCancelTask={onCancelTask}
                                                reducedMotion={Boolean(reducedMotion)}
                                                creditsEnabled={creditsEnabled}
                                            />
                                        );
                                    })}
                                </motion.div>
                            ) : null}
                        </AnimatePresence>
                    </motion.section>
                </LayoutGroup>
            </motion.div>
        </AnimatePresence>
    );
}

function TactileTaskItem({
    task,
    queueNumber,
    featured,
    expanded,
    onToggle,
    onCancelTask,
    reducedMotion,
    creditsEnabled,
}: {
    task: GenerationTask;
    queueNumber: number;
    featured: boolean;
    expanded: boolean;
    onToggle: () => void;
    onCancelTask?: (task: GenerationTask) => void;
    reducedMotion: boolean;
    creditsEnabled: boolean;
}) {
    const { t } = useTranslation();
    const showsProgress = generationTaskShowsProgress(task);
    const progress = showsProgress && typeof task.progress === "number" ? Math.max(0, Math.min(100, Math.round(task.progress))) : undefined;
    const kindText = formatTaskKind(task);
    const stageText = generationTaskStageLabel(task);
    const statusText = generationTaskStatusLabel(task);
    const primaryTitle = task.clientContext?.assetTitle?.trim() || generationNoticePromptExcerpt(task.prompt, 36) || kindText;
    const billingText = creditsEnabled && task.billing ? taskBillingLabel(task.billing) : "";
    const transition = reducedMotion ? { duration: 0 } : aceternityMotion.spring.panel;

    if (!featured) {
        const queuedLeft = primaryTitle !== kindText ? `${primaryTitle} · ${kindText}` : primaryTitle;
        return (
            <motion.article layout layoutId={`canvas-active-task-${task.id}`} className="tactile-item-queued" data-expanded={expanded ? "true" : "false"}>
                <button type="button" className="tactile-item-queued-trigger" onClick={onToggle} aria-expanded={expanded}>
                    <span className="min-w-0 truncate" title={queuedLeft}>
                        {queuedLeft}
                    </span>
                    <span className="shrink-0 font-mono tabular-nums">
                        {statusText} #{queueNumber}
                    </span>
                </button>
                <TaskExpandedDetail task={task} stageText={stageText} expanded={expanded} transition={transition} onCancelTask={onCancelTask} />
            </motion.article>
        );
    }

    const badgeText = progress !== undefined && task.status === "running" ? `${progress}%` : statusText;
    const subtitleParts = [kindText];
    if (stageText && stageText !== statusText) subtitleParts.push(stageText);
    else if (billingText) subtitleParts.push(billingText);
    else if (task.model) subtitleParts.push(task.model);
    const subtitleText = subtitleParts.join(" · ");
    const previewSrc = generationNoticeThumbnail(task);

    return (
        <motion.article layout layoutId={`canvas-active-task-${task.id}`} className="tactile-item-active">
            <button type="button" className="tactile-item-active-trigger" onClick={onToggle} aria-expanded={expanded}>
                <ReliefTile task={task} src={previewSrc} />
                <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-[var(--fs-ui)] font-semibold leading-5" title={primaryTitle}>
                            {primaryTitle}
                        </span>
                        <span className="tactile-pill-ink">{badgeText}</span>
                    </span>
                    <span className="mt-0.5 block truncate text-xs leading-4" style={{ color: "var(--tt-muted)" }} title={subtitleText}>
                        {subtitleText}
                    </span>
                    {progress !== undefined ? (
                        <span className="tactile-progress-rail block">
                            <motion.span className="tactile-progress-fill block" animate={{ width: `${progress}%` }} transition={reducedMotion ? { duration: 0 } : { duration: 0.3, ease: "easeOut" }} />
                        </span>
                    ) : null}
                </span>
            </button>
            <TaskExpandedDetail task={task} stageText={stageText} expanded={expanded} transition={transition} onCancelTask={onCancelTask} />
        </motion.article>
    );
}

function ReliefTile({ task, src }: { task: GenerationTask; src: string }) {
    const [failedSrc, setFailedSrc] = useState("");
    const Icon = taskTileIcon(task);
    const hasThumb = Boolean(src) && failedSrc !== src;
    return (
        <span className="tactile-relief-tile" aria-hidden="true">
            {hasThumb ? <img className="tactile-relief-thumb" src={src} alt="" width={30} height={30} onError={() => setFailedSrc(src)} /> : <Icon className="size-4" />}
        </span>
    );
}

function TaskExpandedDetail({ task, stageText, expanded, transition, onCancelTask }: { task: GenerationTask; stageText: string; expanded: boolean; transition: object; onCancelTask?: (task: GenerationTask) => void }) {
    const { t } = useTranslation();
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const billingText = creditsEnabled && task.billing ? taskBillingLabel(task.billing) : "";
    return (
        <AnimatePresence initial={false}>
            {expanded ? (
                <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={transition} className="tactile-task-detail">
                    <div className="flex items-center justify-between gap-2">
                        <span>{t("canvasA.activeTasks.stage")}</span>
                        <span className="max-w-[190px] truncate text-right font-medium" style={{ color: "var(--tt-ink)" }}>
                            {stageText}
                        </span>
                    </div>
                    {task.model ? (
                        <div className="mt-1.5 flex items-center justify-between gap-2">
                            <span>{t("canvasC.taskItem.model")}</span>
                            <span className="max-w-[190px] truncate text-right" style={{ color: "var(--tt-ink)" }} title={task.model}>
                                {task.model}
                            </span>
                        </div>
                    ) : null}
                    {billingText ? (
                        <div className="mt-1.5 flex items-center justify-between gap-2">
                            <span>{t("canvasC.taskItem.billing")}</span>
                            <span className="max-w-[190px] truncate text-right" style={{ color: "var(--tt-ink)" }}>
                                {billingText}
                            </span>
                        </div>
                    ) : null}
                    {task.prompt?.trim() ? (
                        <div className="mt-1.5">
                            <span className="block">{t("canvasC.taskItem.prompt")}</span>
                            <span className="tactile-task-prompt block line-clamp-2" title={task.prompt.trim()}>
                                {task.prompt.trim()}
                            </span>
                        </div>
                    ) : null}
                    {onCancelTask && canCancelGenerationTask(task) ? (
                        <button
                            type="button"
                            className="tactile-task-cancel-btn"
                            onClick={(event) => {
                                event.stopPropagation();
                                onCancelTask(task);
                            }}
                            onMouseDown={(event) => event.stopPropagation()}
                        >
                            <XCircle className="size-3.5" />
                            {t("canvasA.activeTasks.cancel")}
                        </button>
                    ) : null}
                </motion.div>
            ) : null}
        </AnimatePresence>
    );
}

function parseTime(value?: string) {
    if (!value) return Date.now();
    const time = new Date(value).getTime();
    return Number.isFinite(time) ? time : Date.now();
}

function formatDuration(value: number) {
    const totalSeconds = Math.floor(value / 1_000);
    const hours = Math.floor(totalSeconds / 3_600);
    const minutes = Math.floor((totalSeconds % 3_600) / 60);
    const seconds = totalSeconds % 60;
    return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}` : `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
