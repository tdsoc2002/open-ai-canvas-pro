import { CollectionToolbar } from "@/components/layout/collection-toolbar";
import { App, Button, Form, Input } from "antd";
import { Switch } from "@/components/ui/base/switch";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { AppModal } from "@/components/ui/product/app-modal";
import { ArrowDown, ArrowUp, LayoutGrid, List, Plus, SlidersHorizontal } from "@/components/ui/icons";
import { ListSearchInput } from "@/components/ui/base/list-search-input";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router";
import { currentLocale, translate } from "@/i18n";

import { MediaPreview } from "@/components/media-preview";
import { PaginationBar, WorkspacePage } from "@/components/layout/workspace-page";
import { WorkspaceNoResultsState, WorkspaceState } from "@/components/layout/workspace-state";
import { canRetryGenerationTask, formatTaskKind, operationOptions } from "@/lib/generation-task-display";
import { buildVideoOperationPrompt } from "@/lib/prompts";
import { backendProviderConfig, logicalModelIDForConfig } from "@/services/api/generation-task";

import {
    createGenerationTask,
    listGenerationTaskPage,
    type GenerationTaskPage,
    listTaskLogs,
    queryFailedVideoProviderTask,
    queryGenerationTask,
    retryGenerationTask,
    recoverGenerationTaskMedia,
    type CreateTaskInput,
    type GenerationTask,
    type TaskLog,
} from "@/services/api/task-center";
import { syncGenerationTaskToCanvasStore } from "@/lib/canvas/canvas-generation-task-sync";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { recordDiagnosticEvent } from "@/services/diagnostics/client-diagnostics";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { modelOptionName, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { useTaskHistoryUnreadStore } from "@/stores/use-task-history-unread-store";
import { listProjects, type ProjectSummary } from "@/services/api/projects";
import { TaskDetailModal } from "./task-detail-modal";
import { TaskGridCard } from "./task-grid-card";
import { mergeTaskHistoryPage } from "./task-history";
import { TaskGroupHeader, type TaskGroup } from "./task-group-header";
import { TaskListRow } from "./task-list-row";
import { formatModelName, getTaskCanvasContext, isTaskFailed, taskAttentionReason, taskMediaKind } from "./task-shared";
import type { TaskStatusFilter } from "./task-status-filter";
import { Select } from "@/components/ui/base/select";

import "./tasks-page.css";

type TaskKindFilter = "all" | ReturnType<typeof taskMediaKind>;
type TaskViewMode = "list" | "grid";
type TaskFormValues = CreateTaskInput & { operation: string };
const taskKindTabs = [
    ["all", "filter.all"],
    ["image", "page.kindImage"],
    ["video", "page.kindVideo"],
    ["audio", "gallery.kindAudio"],
    ["text", "page.kindText"],
] as const;

function preferenceKeys() {
    const userId = useUserStore.getState().user?.id ?? "anon";
    return { view: `task-center-view.${userId}`, group: `task-center-group.${userId}` };
}

function readTaskPreference(key: string, fallback: string): string {
    try {
        return window.localStorage.getItem(key) ?? fallback;
    } catch (error) {
        console.warn("读取任务中心偏好失败", error);
        return fallback;
    }
}

function writeTaskPreference(key: string, value: string): void {
    try {
        window.localStorage.setItem(key, value);
    } catch (error) {
        console.warn("保存任务中心偏好失败", error);
    }
}

function taskStatusFilter(value: string | null): TaskStatusFilter {
    return value === "failed" || value === "active" || value === "succeeded" ? value : "all";
}

// 枚举外的中间态也归入「进行中」，避免筛选结果与各状态合计遗漏任务。
function taskInProgress(task: GenerationTask) {
    return task.status !== "succeeded" && !isTaskFailed(task);
}

export default function TasksPage() {
    const ownerId = useUserStore((state) => state.user?.id);
    return <TaskHistory key={ownerId} />;
}

function TaskHistory() {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const projects = useCanvasStore((state) => state.projects);
    const shortDramaEnabled = useUserStore((state) => state.features.shortDramaEnabled);
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const isAdmin = useUserStore((state) => state.user?.role === "admin");
    const [form] = Form.useForm<TaskFormValues>();
    const { view: viewPreferenceKey, group: groupPreferenceKey } = preferenceKeys();
    const [domainProjects, setDomainProjects] = useState<ProjectSummary[]>([]);
    const [loading, setLoading] = useState(false);
    const [actingId, setActingId] = useState("");
    const [createOpen, setCreateOpen] = useState(false);
    const [creating, setCreating] = useState(false);
    const statusFilter = taskStatusFilter(searchParams.get("status"));
    const setStatusFilter = (value: TaskStatusFilter) => {
        const next = new URLSearchParams(searchParams);
        next.set("status", value);
        setSearchParams(next, { replace: true });
    };
    const [keyword, setKeyword] = useState("");
    const [projectFilter, setProjectFilter] = useState("all");
    const [kindFilter, setKindFilter] = useState<TaskKindFilter>("all");
    const [modelFilter, setModelFilter] = useState("all");
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [viewMode, setViewMode] = useState<TaskViewMode>(() => (readTaskPreference(viewPreferenceKey, "grid") === "list" ? "list" : "grid"));
    const [filtersOpen, setFiltersOpen] = useState(false);
    const [oldestFirst, setOldestFirst] = useState(false);
    const filtersId = useId();
    const [groupEnabled, setGroupEnabled] = useState<boolean>(() => readTaskPreference(groupPreferenceKey, "0") === "1");
    const [retryingGroup, setRetryingGroup] = useState("");
    const [detailTask, setDetailTask] = useState<GenerationTask | null>(null);
    const detailRequest = useRef(0);
    const [detailLoading, setDetailLoading] = useState(false);
    const [taskLogs, setTaskLogs] = useState<TaskLog[]>([]);
    const [logsLoading, setLogsLoading] = useState(false);
    const [mediaPreview, setMediaPreview] = useState<{ url: string; kind: "image" | "video"; title: string } | null>(null);
    const [{ tasks, nextCursor }, setHistory] = useState<GenerationTaskPage>({ tasks: [] });
    const [loadingMore, setLoadingMore] = useState(false);
    const syncedCanvasTaskIdsRef = useRef(new Set<string>());
    const canvasById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
    const domainProjectNameById = useMemo(() => new Map(domainProjects.map((item) => [item.project.id, item.project.name])), [domainProjects]);
    const projectOptions = useMemo(
        () =>
            projects.map((project) => {
                const projectName = project.projectId ? domainProjectNameById.get(project.projectId) : "";
                return { label: projectName ? `${project.title || t("library.tasks.shared.untitledCanvas")} · ${projectName}` : project.title || t("library.tasks.shared.untitledCanvas"), value: project.id };
            }),
        [domainProjectNameById, projects, t],
    );
    const modelOptions = useMemo(() => Array.from(new Set(tasks.map((task) => formatModelName(effectiveConfig, task)).filter(Boolean))).sort((left, right) => left.localeCompare(right, currentLocale())), [effectiveConfig, tasks]);
    const filteredTasks = useMemo(
        () =>
            tasks
                .filter((task) => {
                    if (statusFilter === "all") return true;
                    if (statusFilter === "active") return taskInProgress(task);
                    if (statusFilter === "failed") return task.status === "failed" || task.status === "cancelled";
                    if (statusFilter === "succeeded") return task.status === "succeeded";
                    return false;
                })
                .filter((task) => {
                    if (projectFilter !== "all" && task.projectId !== projectFilter) return false;
                    if (kindFilter !== "all" && taskMediaKind(task) !== kindFilter) return false;
                    if (modelFilter !== "all" && formatModelName(effectiveConfig, task) !== modelFilter) return false;
                    const query = keyword.trim().toLowerCase();
                    const context = getTaskCanvasContext(task, canvasById, domainProjectNameById);
                    return !query || `${task.prompt} ${task.model || ""} ${formatTaskKind(task)} ${context.canvasName} ${context.projectName}`.toLowerCase().includes(query);
                })
                .sort((left, right) => {
                    const a = Date.parse(left.createdAt);
                    const b = Date.parse(right.createdAt);
                    if (Number.isNaN(a)) return Number.isNaN(b) ? 0 : 1;
                    if (Number.isNaN(b)) return -1;
                    return oldestFirst ? a - b : b - a;
                }),
        [canvasById, domainProjectNameById, effectiveConfig, keyword, kindFilter, modelFilter, oldestFirst, projectFilter, statusFilter, tasks],
    );
    const visibleTasks = useMemo(() => filteredTasks.slice((page - 1) * pageSize, page * pageSize), [filteredTasks, page, pageSize]);
    const dateGroups = useMemo(() => {
        const groups = new Map<string, { date: Date; items: GenerationTask[] }>();
        for (const task of visibleTasks) {
            const date = new Date(task.createdAt);
            const key = date.toDateString();
            const group = groups.get(key);
            if (group) group.items.push(task);
            else groups.set(key, { date, items: [task] });
        }
        return [...groups];
    }, [visibleTasks]);
    const taskStats = useMemo(() => {
        let active = 0;
        let succeeded = 0;
        let failed = 0;
        const kinds: Record<TaskKindFilter, number> = { all: tasks.length, image: 0, video: 0, audio: 0, text: 0 };
        for (const task of tasks) {
            kinds[taskMediaKind(task)] += 1;
            if (task.status === "succeeded") succeeded += 1;
            else if (task.status === "failed" || task.status === "cancelled") failed += 1;
            else if (taskInProgress(task)) active += 1;
        }
        return { kinds, active, succeeded, failed };
    }, [tasks]);
    const groupingActive = viewMode === "list" && groupEnabled;
    const visibleTaskGroups = useMemo(() => (groupingActive ? groupTasksByCanvas(filteredTasks, canvasById, domainProjectNameById) : []), [canvasById, domainProjectNameById, filteredTasks, groupingActive]);

    const changeViewMode = (mode: TaskViewMode) => {
        setViewMode(mode);
        writeTaskPreference(viewPreferenceKey, mode);
    };

    const changeGroupEnabled = (enabled: boolean) => {
        setGroupEnabled(enabled);
        writeTaskPreference(groupPreferenceKey, enabled ? "1" : "0");
    };

    const retryGroupTasks = async (key: string, items: GenerationTask[]) => {
        const retryable = items.filter(canRetryGenerationTask);
        if (!retryable.length) return;
        setRetryingGroup(key);
        try {
            for (const task of retryable) {
                await runAction(task.id);
            }
        } finally {
            setRetryingGroup("");
        }
    };

    const renderTaskRow = (task: GenerationTask) => (
        <TaskListRow
            key={task.id}
            task={task}
            canvasById={canvasById}
            projectNameById={domainProjectNameById}
            effectiveConfig={effectiveConfig}
            creditsEnabled={creditsEnabled}
            actingId={actingId}
            onOpen={() => void openTaskDetail(task)}
            onRetry={() => void runAction(task.id)}
            onPreview={() => task.previewUrl && setMediaPreview({ url: task.previewUrl, kind: task.previewKind === "video" ? "video" : "image", title: task.prompt || formatTaskKind(task) })}
        />
    );

    const renderTaskGridCard = (task: GenerationTask) => <TaskGridCard key={task.id} task={task} actingId={actingId} onOpen={() => void openTaskDetail(task)} onRetry={() => void runAction(task.id)} />;

    useEffect(() => {
        if (!shortDramaEnabled) {
            setDomainProjects([]);
            return;
        }
        let cancelled = false;
        void listProjects()
            .then((result) => {
                if (!cancelled) setDomainProjects(result.projects);
            })
            .catch((error) => {
                if (cancelled) return;
                // 领域项目只是任务页的辅助筛选数据；读取失败不能阻断任务列表，但必须清空旧快照并留下可检索的诊断。
                setDomainProjects([]);
                console.warn("加载任务关联项目失败，已禁用本次项目筛选", error);
            });
        return () => {
            cancelled = true;
        };
    }, [shortDramaEnabled]);

    useEffect(() => {
        const maxPage = Math.max(1, Math.ceil(filteredTasks.length / pageSize));
        if (page > maxPage) setPage(maxPage);
    }, [filteredTasks.length, page, pageSize]);

    const syncCompletedCanvasTasks = useCallback(async (items: GenerationTask[]) => {
        const pendingTaskIds = new Set(
            useCanvasStore
                .getState()
                .projects.flatMap((project) => project.nodes)
                .filter((node) => node.metadata?.taskId && (node.metadata.status !== "success" || !node.metadata.content))
                .map((node) => node.metadata!.taskId!),
        );
        const candidates = items.filter((task) => task.status === "succeeded" && pendingTaskIds.has(task.id) && task.projectId && task.type.startsWith("canvas_") && !syncedCanvasTaskIdsRef.current.has(task.id));
        await Promise.all(
            candidates.map(async (task) => {
                syncedCanvasTaskIdsRef.current.add(task.id);
                try {
                    const session = captureUserSession();
                    const detail = task.resultJson ? task : await queryGenerationTask(task.id, { signal: session.signal });
                    assertCurrentUserSession(session);
                    if (!(await syncGenerationTaskToCanvasStore(detail))) syncedCanvasTaskIdsRef.current.delete(task.id);
                } catch (error) {
                    syncedCanvasTaskIdsRef.current.delete(task.id);
                    if (error instanceof Error && error.name === "AbortError") return;
                    recordDiagnosticEvent({ level: "warning", category: "task", code: "canvas_task_apply", taskId: task.id, canvasId: task.projectId, message: "任务结果尚未同步到画布" });
                }
            }),
        );
    }, []);

    const loadTasks = useCallback(
        async (showLoading = false, cursor?: string) => {
            const ownerId = useUserStore.getState().user?.id;
            const unread = ownerId ? useTaskHistoryUnreadStore.getState().byUser[ownerId] : undefined;
            if (showLoading) setLoading(true);
            if (cursor) setLoadingMore(true);
            try {
                const result = await listGenerationTaskPage({ limit: 100, activeOnly: false, cursor });
                if (ownerId !== useUserStore.getState().user?.id) return undefined;
                setHistory((current) => mergeTaskHistoryPage(current, result, cursor));
                if (!cursor && ownerId && unread) useTaskHistoryUnreadStore.getState().acknowledge(ownerId, unread);
                void syncCompletedCanvasTasks(result.tasks);
                return result.tasks;
            } catch (error) {
                if ((showLoading || cursor) && ownerId === useUserStore.getState().user?.id) message.error(error instanceof Error ? error.message : t("library.tasks.page.loadFailed"));
                return undefined;
            } finally {
                if (showLoading) setLoading(false);
                if (cursor) setLoadingMore(false);
            }
        },
        [message, syncCompletedCanvasTasks, t],
    );

    const openTaskDetail = useCallback(
        async (task: GenerationTask) => {
            const request = ++detailRequest.current;
            setDetailTask(task);
            setTaskLogs([]);
            setDetailLoading(true);
            setLogsLoading(isAdmin);
            const showError = (error: unknown) => {
                if (request === detailRequest.current) message.error(error instanceof Error ? error.message : t("library.tasks.page.detailLoadFailed"));
            };
            await Promise.all([
                queryGenerationTask(task.id)
                    .then((detail) => {
                        if (request === detailRequest.current && Date.parse(detail.updatedAt) >= Date.parse(task.updatedAt)) setDetailTask(detail);
                    })
                    .catch(showError)
                    .finally(() => {
                        if (request === detailRequest.current) setDetailLoading(false);
                    }),
                isAdmin
                    ? listTaskLogs(task.id)
                          .then((logs) => {
                              if (request === detailRequest.current) setTaskLogs(logs);
                          })
                          .catch(showError)
                          .finally(() => {
                              if (request === detailRequest.current) setLogsLoading(false);
                          })
                    : undefined,
            ]);
        },
        [isAdmin, message, t],
    );

    useEffect(() => {
        void loadTasks(true);
    }, [loadTasks]);

    const hasActiveTasks = taskStats.active > 0;
    useEffect(() => {
        let stopped = false;
        let timer = 0;
        const schedule = () => {
            timer = window.setTimeout(poll, !document.hidden && hasActiveTasks ? 10_000 : 60_000);
        };
        const poll = async () => {
            await loadTasks(false);
            if (!stopped) schedule();
        };
        const handleVisibility = () => {
            if (document.hidden) return;
            window.clearTimeout(timer);
            void poll();
        };
        schedule();
        document.addEventListener("visibilitychange", handleVisibility);
        return () => {
            stopped = true;
            window.clearTimeout(timer);
            document.removeEventListener("visibilitychange", handleVisibility);
        };
    }, [hasActiveTasks, loadTasks]);

    const runAction = async (id: string) => {
        setActingId(id);
        try {
            const currentTask = await queryGenerationTask(id);
            if (isTaskFailed(currentTask) && !canRetryGenerationTask(currentTask)) {
                void loadTasks(false);
                message.warning(taskAttentionReason(currentTask));
                return;
            }
            const savingMedia = currentTask.canRecoverMedia;
            const next = !isTaskFailed(currentTask) ? currentTask : savingMedia ? await recoverGenerationTaskMedia(id) : await retryGenerationTask(id);
            setHistory((current) => ({ ...current, tasks: current.tasks.map((item) => (item.id === id ? next : item)) }));
            setDetailTask((current) => (current?.id === id ? { ...current, ...next } : current));
            setStatusFilter(next.status === "succeeded" ? "succeeded" : "active");
            setPage(1);
            message.success(next.status === "succeeded" ? t("library.tasks.page.taskCompleted") : savingMedia ? t("library.tasks.page.recoveringMedia") : t("library.tasks.page.taskQueued"));
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("library.tasks.page.actionFailed"));
        } finally {
            setActingId("");
        }
    };

    const queryProviderTask = async (task: GenerationTask) => {
        const request = detailRequest.current;
        setActingId(task.id);
        try {
            const result = await queryFailedVideoProviderTask(task.id);
            if (!result.recovered) {
                const logs = await listTaskLogs(task.id);
                if (request === detailRequest.current) setTaskLogs(logs);
                message.info(result.providerStatus ? t("library.tasks.page.upstreamPendingWithStatus", { status: result.providerStatus }) : t("library.tasks.page.upstreamPending"));
                return;
            }
            if (request === detailRequest.current) setDetailTask(result.task);
            setHistory((current) => ({ ...current, tasks: current.tasks.map((item) => (item.id === task.id ? { ...item, ...result.task } : item)) }));
            const logs = await listTaskLogs(task.id);
            if (request === detailRequest.current) setTaskLogs(logs);
            await syncGenerationTaskToCanvasStore(result.task);
            window.dispatchEvent(new CustomEvent("wallet:updated"));
            void loadTasks(false);
            if (result.billingSettled) message.success(t("library.tasks.page.upstreamRecoveredSettled"));
            else message.warning(t("library.tasks.page.upstreamRecoveredUnsettled"));
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("library.tasks.page.upstreamQueryFailed"));
        } finally {
            setActingId("");
        }
    };

    const submitTask = async (values: TaskFormValues) => {
        setCreating(true);
        try {
            {
                const videoModel = values.model?.trim() || effectiveConfig.videoModel || effectiveConfig.model;
                if (values.operation !== "compare_versions" && !isAiConfigReady(effectiveConfig, videoModel)) {
                    message.error(t("library.tasks.page.videoModelMissing"));
                    return;
                }
                const requestConfig = { ...effectiveConfig, model: videoModel };
                const logicalModelId = values.operation === "compare_versions" ? "" : logicalModelIDForConfig(requestConfig);
                const task = await createGenerationTask({
                    projectId: values.projectId,
                    type: `video_${values.operation}`,
                    operation: values.operation,
                    prompt: values.prompt,
                    provider: values.operation === "compare_versions" ? "internal-agent" : "openai-compatible",
                    model: values.operation === "compare_versions" ? "version-router" : modelOptionName(videoModel),
                    ...(logicalModelId ? { logicalModelId } : {}),
                    input: {
                        source: "tasks-page",
                        mode: values.operation === "compare_versions" ? "workflow" : "video",
                        prompt: buildVideoOperationPrompt(values.operation, values.prompt, operationOptions.find((item) => item.value === values.operation)?.label || "其他视频操作"),
                        config: values.operation === "compare_versions" ? undefined : backendProviderConfig(requestConfig, "video"),
                        metadata: { videoEditOperation: values.operation },
                    },
                });
                setHistory((current) => ({ ...current, tasks: [task, ...current.tasks.filter((item) => item.id !== task.id)] }));
            }
            setStatusFilter("active");
            setPage(1);
            setCreateOpen(false);
            form.resetFields();
            message.success(t("library.tasks.page.created"));
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("library.tasks.page.createFailed"));
        } finally {
            setCreating(false);
        }
    };

    const detailContext = detailTask ? getTaskCanvasContext(detailTask, canvasById, domainProjectNameById) : null;
    const detailSummary = detailTask ? tasks.find((task) => task.id === detailTask.id) : undefined;
    useEffect(() => {
        // 列表不包含生成正文，任务状态推进后需要重新取得完整结果。
        if (detailTask && detailSummary && detailTask.status !== detailSummary.status && Date.parse(detailSummary.updatedAt) > Date.parse(detailTask.updatedAt)) {
            void openTaskDetail(detailSummary);
        }
    }, [detailTask, detailSummary, openTaskDetail]);
    // 计费和预览由列表摘要补充；详情返回时不能把已经存在的摘要字段清掉。
    const detailViewTask = detailTask
        ? {
              ...detailTask,
              billing: detailTask.billing ?? detailSummary?.billing,
              previewUrl: detailTask.previewUrl || detailSummary?.previewUrl,
              previewKind: detailTask.previewKind ?? detailSummary?.previewKind,
          }
        : null;
    // 搜索或筛选（不含状态）把已有任务全部过滤掉时显示「无结果」，而不是「还没有任务」。
    const searchOrFilterActive = Boolean(keyword.trim() || projectFilter !== "all" || kindFilter !== "all" || modelFilter !== "all");
    const filtersActive = searchOrFilterActive || statusFilter !== "all";
    const resetFilters = () => {
        setKeyword("");
        setProjectFilter("all");
        setKindFilter("all");
        setModelFilter("all");
        setStatusFilter("all");
        setPage(1);
    };
    const renderTaskList = (items: GenerationTask[]) => (
        <div className="task-center-list" data-billing={creditsEnabled || undefined}>
            {items.map(renderTaskRow)}
        </div>
    );

    return (
        <>
            <WorkspacePage className="library-page task-center-page">
                <div className="studio-band">
                    <header className="history-gallery-header">
                        <h1 className="sr-only">{t("library.tasks.page.title")}</h1>
                        <nav className="history-kind-tabs" aria-label={t("library.tasks.page.allKinds")}>
                            {taskKindTabs.map(([value, label]) => (
                                <button
                                    key={value}
                                    type="button"
                                    aria-pressed={kindFilter === value}
                                    onClick={() => {
                                        setKindFilter(value);
                                        setPage(1);
                                    }}
                                >
                                    {t(`library.tasks.${label}`)} <span>{taskStats.kinds[value]}</span>
                                </button>
                            ))}
                        </nav>
                        <CollectionToolbar label={t("library.tasks.page.title")}>
                            <Select<TaskStatusFilter>
                                ariaLabel={t("library.tasks.detail.status")}
                                className="history-status-select"
                                value={statusFilter}
                                onChange={(value) => {
                                    setStatusFilter(value);
                                    setPage(1);
                                }}
                                options={[
                                    { value: "all", label: t("library.tasks.gallery.allStatuses") },
                                    { value: "active", label: `${t("library.tasks.filter.active")} ${taskStats.active}` },
                                    { value: "succeeded", label: `${t("library.tasks.filter.succeeded")} ${taskStats.succeeded}` },
                                    { value: "failed", label: `${t("library.tasks.filter.failed")} ${taskStats.failed}` },
                                ]}
                            />
                            <Button
                                type="text"
                                aria-label={t(oldestFirst ? "library.tasks.gallery.oldestFirst" : "library.tasks.gallery.newestFirst")}
                                aria-pressed={oldestFirst}
                                title={t(oldestFirst ? "library.tasks.gallery.oldestFirst" : "library.tasks.gallery.newestFirst")}
                                icon={oldestFirst ? <ArrowUp /> : <ArrowDown />}
                                onClick={() => {
                                    setOldestFirst((value) => !value);
                                    setPage(1);
                                }}
                            />
                            <Button icon={<SlidersHorizontal />} aria-expanded={filtersOpen} aria-controls={filtersId} onClick={() => setFiltersOpen((open) => !open)}>
                                {t("account.layout.list.filter")}
                                {filtersActive ? (
                                    <>
                                        <span className="history-filter-dot" aria-hidden />
                                        <span className="sr-only">{t("account.layout.list.filterActive")}</span>
                                    </>
                                ) : null}
                            </Button>
                            <Button type={visibleTasks.length ? "primary" : "default"} icon={<Plus />} onClick={() => setCreateOpen(true)}>
                                {t("library.tasks.page.newTask")}
                            </Button>
                        </CollectionToolbar>
                    </header>
                    <div id={filtersId} hidden={!filtersOpen}>
                        <CollectionToolbar
                            active={filtersActive}
                            onReset={resetFilters}
                            trailing={
                                <div className="task-center-view-controls">
                                    {viewMode === "list" ? (
                                        <label className="task-center-group-toggle">
                                            <Switch size="sm" checked={groupEnabled} onChange={changeGroupEnabled} />
                                            <span>{t("library.tasks.page.groupByCanvas")}</span>
                                        </label>
                                    ) : null}
                                    <SegmentedControl<TaskViewMode>
                                        ariaLabel={t("library.tasks.page.viewMode")}
                                        value={viewMode}
                                        options={[
                                            { value: "list", icon: <List />, title: t("library.tasks.page.listView") },
                                            { value: "grid", icon: <LayoutGrid />, title: t("library.tasks.page.gridView") },
                                        ]}
                                        onChange={changeViewMode}
                                    />
                                </div>
                            }
                        >
                            <ListSearchInput
                                id="task-search"
                                name="taskSearch"
                                className="app-list-search task-center-search"
                                aria-label={t("library.tasks.page.searchPlaceholder")}
                                value={keyword}
                                placeholder={t("library.tasks.page.searchPlaceholder")}
                                onValueChange={(value) => {
                                    setKeyword(value);
                                    setPage(1);
                                }}
                            />
                            <Select
                                ariaLabel={t("library.tasks.detail.canvas")}
                                className="task-center-filter is-wide"
                                value={projectFilter}
                                onChange={(value) => {
                                    setProjectFilter(value);
                                    setPage(1);
                                }}
                                options={[{ label: t("library.tasks.page.allCanvases"), value: "all" }, ...projectOptions]}
                            />
                            <Select
                                ariaLabel={t("library.tasks.detail.model")}
                                className="task-center-filter is-wide"
                                value={modelFilter}
                                onChange={(value) => {
                                    setModelFilter(value);
                                    setPage(1);
                                }}
                                options={[{ label: t("library.tasks.page.allModels"), value: "all" }, ...modelOptions.map((model) => ({ label: model, value: model }))]}
                            />
                        </CollectionToolbar>
                    </div>
                </div>

                <div className="collection-content workspace-pagination-flow">
                    {loading && !tasks.length ? (
                        <TaskCenterSkeleton viewMode={viewMode} label={t("library.tasks.page.loading")} />
                    ) : visibleTasks.length ? (
                        viewMode === "grid" ? (
                            <div className="history-date-groups">
                                {dateGroups.map(([key, group]) => {
                                    const label = Number.isNaN(group.date.getTime()) ? t("library.tasks.gallery.unknownDate") : group.date.toLocaleDateString(currentLocale(), { year: "numeric", month: "2-digit", day: "2-digit" });
                                    return (
                                        <section key={key} aria-label={label} className="history-date-group">
                                            <h2>{label}</h2>
                                            <div className="task-center-grid">{group.items.map(renderTaskGridCard)}</div>
                                        </section>
                                    );
                                })}
                            </div>
                        ) : groupingActive ? (
                            <div className="task-center-groups">
                                {visibleTaskGroups.map((group) => (
                                    <section key={group.key} className="task-center-group">
                                        <TaskGroupHeader group={group} retrying={retryingGroup === group.key} onRetryFailed={() => void retryGroupTasks(group.key, group.tasks)} />
                                        {renderTaskList(group.tasks)}
                                    </section>
                                ))}
                            </div>
                        ) : (
                            renderTaskList(visibleTasks)
                        )
                    ) : tasks.length && searchOrFilterActive ? (
                        <WorkspaceNoResultsState compact query={keyword} onClear={resetFilters} />
                    ) : (
                        <WorkspaceState
                            compact
                            title={taskEmptyTitle(statusFilter)}
                            action={
                                <Button className="library-primary-action" type="primary" icon={<Plus className="size-3.5" />} onClick={() => setCreateOpen(true)}>
                                    {t("library.tasks.page.newTask")}
                                </Button>
                            }
                        />
                    )}
                    {nextCursor ? (
                        <div className="flex justify-center py-2">
                            <Button
                                loading={loadingMore}
                                onClick={async () => {
                                    const older = await loadTasks(false, nextCursor);
                                    if (older?.length && !groupingActive) setPage(oldestFirst ? 1 : Math.floor(filteredTasks.length / pageSize) + 1);
                                }}
                            >
                                {t("canvasC.workspaceHistory.older")}
                            </Button>
                        </div>
                    ) : null}
                    {!groupingActive && filteredTasks.length > pageSize ? (
                        <PaginationBar
                            current={page}
                            pageSize={pageSize}
                            total={filteredTasks.length}
                            pageSizeOptions={[20, 50, 100]}
                            onChange={(nextPage, nextPageSize) => {
                                setPage(nextPageSize !== pageSize ? 1 : nextPage);
                                setPageSize(nextPageSize);
                            }}
                        />
                    ) : null}
                </div>
            </WorkspacePage>
            <AppModal
                className="library-modal"
                width={520}
                title={t("library.tasks.create.title")}
                open={createOpen}
                onCancel={() => setCreateOpen(false)}
                onOk={form.submit}
                confirmLoading={creating}
                okText={t("library.tasks.create.submit")}
                destroyOnHidden={false}
            >
                <Form form={form} layout="vertical" initialValues={{ operation: "text_to_video" }} onFinish={submitTask}>
                    <Form.Item name="operation" label={t("library.tasks.create.operation")} rules={[{ required: true, message: t("library.tasks.create.operationRequired") }]}>
                        <Select appearance="field" options={operationOptions} />
                    </Form.Item>
                    <Form.Item name="prompt" label={t("library.tasks.create.prompt")} rules={[{ required: true, whitespace: true, message: t("library.tasks.create.promptRequired") }]}>
                        <Input.TextArea rows={5} placeholder={t("library.tasks.create.promptPlaceholder")} />
                    </Form.Item>
                    <Form.Item name="projectId" label={t("library.tasks.create.canvas")}>
                        <Select appearance="field" allowClear showSearch optionFilterProp="label" options={projectOptions} placeholder={projectOptions.length ? t("library.tasks.create.canvasPlaceholder") : t("library.tasks.create.noCanvas")} />
                    </Form.Item>
                    <Form.Item name="model" label={t("library.tasks.create.model")}>
                        <Input placeholder={t("library.tasks.create.modelPlaceholder")} />
                    </Form.Item>
                </Form>
            </AppModal>
            <TaskDetailModal
                task={detailViewTask}
                isAdmin={isAdmin}
                loading={detailLoading}
                logs={taskLogs}
                logsLoading={logsLoading}
                actingId={actingId}
                canvasName={detailContext ? (detailContext.projectName ? `${detailContext.canvasName} · ${detailContext.projectName}` : detailContext.canvasName) : ""}
                modelName={detailTask && (detailTask.model || detailTask.provider === "runninghub") ? formatModelName(effectiveConfig, detailTask) : ""}
                creditsEnabled={creditsEnabled}
                onClose={() => {
                    detailRequest.current += 1;
                    setDetailTask(null);
                }}
                onRetry={(task) => void runAction(task.id)}
                onQueryProvider={(task) => void queryProviderTask(task)}
                onExportDiagnostics={(task) => navigate(`/settings?section=diagnostics&taskId=${encodeURIComponent(task.id)}${task.projectId ? `&projectId=${encodeURIComponent(task.projectId)}` : ""}`)}
                onPreviewMedia={setMediaPreview}
            />
            <AppModal
                title={<span className="block truncate pr-8">{mediaPreview?.title || t("library.tasks.detail.previewTitle")}</span>}
                open={Boolean(mediaPreview)}
                onCancel={() => setMediaPreview(null)}
                footer={null}
                centered
                width="min(1040px, calc(100vw - 32px))"
                className="library-modal task-center-preview-modal"
            >
                {mediaPreview ? (
                    <MediaPreview
                        src={mediaPreview.url}
                        kind={mediaPreview.kind}
                        alt={mediaPreview.title}
                        controls={mediaPreview.kind === "video"}
                        className="max-h-[76vh] w-full bg-black object-contain"
                        fallbackClassName="task-center-preview-unavailable"
                    />
                ) : null}
            </AppModal>
        </>
    );
}

/** 首次读取的占位：列表模式给行骨架，网格模式给卡片骨架，切换后形状一致不跳。 */
function TaskCenterSkeleton({ viewMode, label }: { viewMode: TaskViewMode; label: string }) {
    if (viewMode === "grid") {
        return (
            <div className="task-center-grid" aria-busy="true" aria-label={label}>
                {Array.from({ length: 8 }, (_, index) => (
                    <div key={index} className="history-media-open is-skeleton" aria-hidden="true" />
                ))}
            </div>
        );
    }
    return (
        <div className="task-center-list" aria-busy="true" aria-label={label}>
            {Array.from({ length: 6 }, (_, index) => (
                <div key={index} className="task-center-row is-skeleton" aria-hidden="true">
                    <span className="task-center-thumb" />
                    <div className="task-center-row-main">
                        <span className="task-center-skeleton-line" />
                        <span className="task-center-skeleton-line is-sm" />
                    </div>
                </div>
            ))}
        </div>
    );
}

function groupTasksByCanvas(tasks: GenerationTask[], canvasById: Map<string, { title: string; projectId?: string }>, projectNameById: Map<string, string>): TaskGroup[] {
    const groups: TaskGroup[] = [];
    const byKey = new Map<string, TaskGroup>();
    for (const task of tasks) {
        const context = getTaskCanvasContext(task, canvasById, projectNameById);
        const key = task.projectId ? `canvas:${task.projectId}` : "unbound";
        let group = byKey.get(key);
        if (!group) {
            group = { key, title: context.canvasName, projectName: context.projectName, tasks: [] };
            byKey.set(key, group);
            groups.push(group);
        }
        group.tasks.push(task);
    }
    return groups;
}

function taskEmptyTitle(status: TaskStatusFilter) {
    if (status === "all") return translate("library.tasks.empty.allTitle");
    if (status === "active") return translate("library.tasks.empty.activeTitle");
    if (status === "succeeded") return translate("library.tasks.empty.succeededTitle");
    return translate("library.tasks.empty.failedTitle");
}
