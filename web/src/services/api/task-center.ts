import { generationErrorMessage, markTaskSubmissionOutcomeUncertain } from "@/lib/generation-error";
import { workspaceApiPath, workspaceTeamId } from "@/lib/workspace-routes";
import { createClientUUID } from "@/lib/client-id";
import { formatMicrocreditQuote } from "@/lib/credit-format";
import { ApiError, http, apiBaseURL, type BackendEnvelope } from "@/services/api/request";
import { consumeTaskTextStream, createTaskTextStreamParser, type TaskTextStreamEvent } from "@/services/api/task-text-stream";
import { recordDiagnosticEvent } from "@/services/diagnostics/client-diagnostics";
import { observeGenerationTaskStatus, observeGenerationTaskStatuses } from "@/services/generation-completion-tracker";
import { assertCurrentUserSession, captureUserSession, getActiveUserScope } from "@/lib/user-scope";
import { useTaskHistoryUnreadStore } from "@/stores/use-task-history-unread-store";
import { useUserStore } from "@/stores/use-user-store";

export type { BackendEnvelope } from "@/services/api/request";

export type TaskStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";
export type TaskBillingStatus = "reserved" | "running" | "settled" | "refunded" | "uncertain";
export type ProviderCancelStatus = "requested" | "confirmed" | "uncertain";
export type GenerationTaskResultState = "NOT_AVAILABLE" | "PENDING_MATERIALIZATION" | "MATERIALIZING" | "READY" | "FAILED_RETRYABLE" | "FAILED_PERMANENT";
export type GenerationTaskOutput = {
    outputIndex: number;
    mediaType: "image" | "video" | "audio";
    providerArtifactRef?: string;
    materializedAssetId?: string;
    materializationErrorCode?: string;
};

export type ArchivedTaskOutput = {
    outputIndex: number;
    mediaType: "image" | "video" | "audio";
    resourceId: string;
};

export type GenerationTask = {
    id: string;
    serverDelivery?: boolean;
    clientOperationId?: string;
    retryOf?: string;
    attemptGroupId?: string;
    projectId?: string;
    type: string;
    status: TaskStatus;
    progress?: number;
    stage?: string;
    mediaStage?: "download" | "upload" | "local_save" | "register" | "completed" | "checkpoint" | "billing" | "checkpoint_missing" | "original_unreadable" | "partial";
    canRecoverMedia?: boolean;
    canCancel?: boolean;
    prompt: string;
    operation?: string;
    provider?: string;
    model?: string;
    providerRequestId?: string;
    providerCancelStatus?: ProviderCancelStatus;
    providerCancelError?: string;
    providerCancelAttempts?: number;
    providerCancelRequestedAt?: string;
    providerCancelledAt?: string;
    errorCode?: string;
    officialStatus?: "pending" | "processing" | "completed" | "failed" | "cancelled";
    receiptRecorded?: boolean;
    previewUrl?: string;
    previewKind?: "image" | "video";
    previewPosterUrl?: string;
    inputJson?: string;
    resultJson?: string;
    resultState?: GenerationTaskResultState;
    outputs?: GenerationTaskOutput[];
    mediaOutputCount?: number;
    archivedOutputs?: ArchivedTaskOutput[];
    canvasRevision?: number;
    canvasDelivery?: { state: "pending" | "confirmed" | "recoverable" | "unavailable"; reason?: string; revision: number };
    textDraft?: string;
    error?: string;
    attempts: number;
    startedAt?: string;
    completedAt?: string;
    createdAt: string;
    updatedAt: string;
    /** 计费摘要：冻结额与实收分列，只有已结算订单才有 chargedMicrocredits。 */
    billing?: {
        /** 下单时的冻结额（预授权），不是实际扣费；与 reservedMicrocredits 相同。 */
        amountMicrocredits: number;
        reservedMicrocredits: number;
        /** 已结算（settled）时的实收，已扣除差额退回；其余状态不返回。 */
        chargedMicrocredits?: number;
        /** 已退回金额：结算时的差额退回，或失败后整笔退回。 */
        refundedMicrocredits: number;
        status: TaskBillingStatus;
    };
    clientContext?: {
        assetTitle?: string;
        conversationId?: string;
        messageId?: string;
        nodeId?: string;
        /** 工作台一次提交拆出的多个任务共用的批次 ID；batchIndex 为 0 时后端省略该字段。 */
        batchId?: string;
        batchIndex?: number;
        batchCount?: number;
        domainProjectId?: string;
        chapterId?: string;
        chapterOperation?: "characters" | "storyboard";
        shotId?: string;
        workflowStepId?: string;
        artifactType?: string;
    };
    created_at?: string;
    updated_at?: string;
};

export type ProviderTaskQueryResult = {
    task: GenerationTask;
    providerStatus: string;
    recovered: boolean;
    billingSettled: boolean;
};

export type TaskTextDelta = {
    id: string;
    taskId: string;
    sequence: number;
    content: string;
    byteCount: number;
    createdAt: string;
    expiresAt: string;
};

export type TaskTextReplay = {
    deltas: TaskTextDelta[];
    textDraft?: string;
    finalText?: string;
    complete: boolean;
    status: TaskStatus;
    stage?: string;
    progress: number;
    error?: string;
};

export type TaskLog = {
    id: string;
    taskId: string;
    level: "info" | "warn" | "error";
    stage: string;
    errorCode?: string;
    /** 后端日志里的人读文本（已剥离 stage=/error= 等结构化字段），失败原因排查靠它。 */
    message?: string;
    provenance: "task_state" | "provider_observation" | "background_reconcile" | "manual_refresh" | "backend";
    observedAt?: string;
    createdAt: string;
};

export type CreateTaskInput = {
    idempotencyKey?: string;
    maxChargeMicrocredits?: number;
    projectId?: string;
    type?: string;
    operation?: string;
    prompt: string;
    provider?: string;
    model?: string;
    logicalModelId?: string;
    input?: Record<string, unknown>;
    canvas?: {
        mutationId?: string;
        baseRevision?: number;
        operations: unknown[];
        editProofs?: unknown[];
    };
};

type PendingTaskCanvasMutation = NonNullable<CreateTaskInput["canvas"]>;
const PENDING_TASK_CANVAS_MUTATION_TTL_MS = 30 * 60_000;
const PENDING_TASK_CANVAS_MUTATION_LIMIT = 256;
type PendingTaskCanvasEntry = { mutation: PendingTaskCanvasMutation; registeredAt: number; onAccepted?: (revision: number | undefined) => void; onReleased?: (uncertain?: boolean) => void };
const pendingTaskCanvasMutations = new Map<string, PendingTaskCanvasEntry>();

function pendingTaskCanvasMutationKey(scope: string, clientOperationId: string) {
    return `${scope}\0${clientOperationId}`;
}

function releasePendingTaskCanvasMutation(key: string, uncertain = false) {
    const entry = pendingTaskCanvasMutations.get(key);
    pendingTaskCanvasMutations.delete(key);
    entry?.onReleased?.(uncertain);
}

function prunePendingTaskCanvasMutations(now = Date.now()) {
    for (const [key, entry] of pendingTaskCanvasMutations) {
        if (now - entry.registeredAt > PENDING_TASK_CANVAS_MUTATION_TTL_MS) releasePendingTaskCanvasMutation(key);
    }
    while (pendingTaskCanvasMutations.size > PENDING_TASK_CANVAS_MUTATION_LIMIT) {
        const oldestKey = pendingTaskCanvasMutations.keys().next().value;
        if (oldestKey === undefined) break;
        releasePendingTaskCanvasMutation(oldestKey);
    }
}

export function registerPendingTaskCanvasMutation(clientOperationId: string, mutation: PendingTaskCanvasMutation, onAccepted?: PendingTaskCanvasEntry["onAccepted"], onReleased?: PendingTaskCanvasEntry["onReleased"]): void {
    const id = clientOperationId.trim();
    if (!id) return;
    const scope = getActiveUserScope();
    const key = pendingTaskCanvasMutationKey(scope, id);
    const now = Date.now();
    releasePendingTaskCanvasMutation(key);
    pendingTaskCanvasMutations.set(key, { mutation, registeredAt: now, onAccepted, onReleased });
    prunePendingTaskCanvasMutations(now);
}

export function clearPendingTaskCanvasMutation(clientOperationId: string): void {
    const id = clientOperationId.trim();
    if (!id) return;
    releasePendingTaskCanvasMutation(pendingTaskCanvasMutationKey(getActiveUserScope(), id));
}

export function capturePendingTaskCanvasMutation(clientOperationId: string | undefined) {
    const id = clientOperationId?.trim();
    if (!id) return undefined;
    prunePendingTaskCanvasMutations();
    const key = pendingTaskCanvasMutationKey(getActiveUserScope(), id);
    const entry = pendingTaskCanvasMutations.get(key);
    if (!entry) return undefined;
    // 重试可能复用操作 ID，迟到的回执和取消只归属于原来那一次占位。
    return {
        mutation: entry.mutation,
        accept(revision: number | undefined) {
            if (pendingTaskCanvasMutations.get(key) === entry) entry.onAccepted?.(revision);
        },
        release(uncertain = false) {
            if (pendingTaskCanvasMutations.get(key) === entry) releasePendingTaskCanvasMutation(key, uncertain);
        },
    };
}

const recoverableCanvasRejections = new Set(["canvas_submission_changed", "canvas_field_conflict", "canvas_object_missing", "canvas_edit_lease_conflict", "canvas_concurrent_write", "canvas_media_assets_pending"]);

function isStaleTaskCanvasMutationRejection(error: unknown): boolean {
    return error instanceof ApiError && (error.status === 400 || error.status === 409) && recoverableCanvasRejections.has(error.reason ?? "");
}

function isDefinitivePreChargeRejection(error: unknown): boolean {
    if (error instanceof DOMException && error.name === "AbortError") return false;
    return error instanceof ApiError && typeof error.status === "number" && error.status >= 400 && error.status < 500;
}

export async function confirmTeamGenerationTaskCharge(input: CreateTaskInput, count = 1, signal?: AbortSignal) {
    const session = captureUserSession();
    const { canvas: _canvas, ...quoteInput } = input;
    const quote = await http.post<{ maxChargeMicrocredits: number }>("/tasks/quote", quoteInput, { signal });
    assertCurrentUserSession(session);
    const total = quote.maxChargeMicrocredits * count;
    if (!Number.isSafeInteger(quote.maxChargeMicrocredits) || quote.maxChargeMicrocredits < 0 || !Number.isSafeInteger(total)) throw new Error("未取得有效的积分报价");
    if (!confirmTeamGenerationCharge(total)) throw new DOMException("已取消生成", "AbortError");
    assertCurrentUserSession(session);
    return quote.maxChargeMicrocredits;
}

export function confirmTeamGenerationCharge(total: number) {
    const amount = formatMicrocreditQuote(total, { roundUp: true });
    return window.confirm(`本次生成将从你的团队额度中扣除最多 ${amount} 积分，继续生成？`);
}

export async function createGenerationTask(input: CreateTaskInput, confirmedTeamCharge?: number) {
    const session = captureUserSession();
    if (workspaceTeamId) {
        const maxChargeMicrocredits = confirmedTeamCharge ?? (await confirmTeamGenerationTaskCharge(input));
        assertCurrentUserSession(session);
        const metadata = input.input?.metadata as { clientOperationId?: string; messageId?: string; batchIndex?: number } | undefined;
        const operationId = metadata?.clientOperationId || metadata?.messageId || createClientUUID();
        const batchSuffix = metadata?.batchIndex === undefined ? "" : `:batch:${metadata.batchIndex}`;
        input = { ...input, maxChargeMicrocredits, idempotencyKey: input.idempotencyKey || `${operationId}${batchSuffix}` };
    }
    const metadata = input.input?.metadata as { clientOperationId?: string; nodeId?: string; source?: string } | undefined;
    const clientOperationId = metadata?.clientOperationId?.trim();
    const nodeId = metadata?.nodeId?.trim();
    const entry = !input.canvas ? capturePendingTaskCanvasMutation(clientOperationId) : undefined;
    const registeredMutation = entry?.mutation;
    const payload: CreateTaskInput = registeredMutation && registeredMutation.operations.length > 0 ? { ...input, canvas: registeredMutation } : input;
    const ownerId = useUserStore.getState().user?.id;
    const fromWorkbench = metadata?.source === "workbench";
    const postTask = (body: CreateTaskInput) =>
        http.post<GenerationTask>("/tasks", body).catch((error) => {
            const uncertain = !isDefinitivePreChargeRejection(error);
            if (uncertain) markTaskSubmissionOutcomeUncertain(error);
            entry?.release(uncertain);
            throw error;
        });

    let taskPromise = postTask(payload);
    if (payload.canvas && payload.projectId && nodeId && clientOperationId) {
        const projectId = payload.projectId;
        const { canvas: _droppedCanvas, ...withoutCanvas } = payload;
        taskPromise = taskPromise.catch(async (error) => {
            if (!isStaleTaskCanvasMutationRejection(error)) throw error;
            // 本地基线落后服务端导致夹带画布操作冲突时，服务端事务已完整回滚；回退走整画布对账后用同一操作 ID 重提。
            const { prepareCanvasForGeneration } = await import("@/services/user-data-sync");
            assertCurrentUserSession(session);
            await prepareCanvasForGeneration(projectId, [{ nodeId, clientOperationId }]);
            assertCurrentUserSession(session);
            return postTask(withoutCanvas);
        });
    }

    return taskPromise.then((task) => {
        assertCurrentUserSession(session);
        if (task.serverDelivery) entry?.accept(task.canvasRevision);
        entry?.release();
        recordDiagnosticEvent({ level: "info", category: "task", message: "任务已创建", taskId: task.id, projectId: task.projectId });
        observeGenerationTaskStatus(task);
        notifyCanvasTaskCreated(task);
        if (!workspaceTeamId && (task.projectId || input.projectId || fromWorkbench)) useTaskHistoryUnreadStore.getState().mark(ownerId, task.id);
        // 创建任务时积分已被预占，不能等任务结束后才刷新可用余额。
        window.dispatchEvent(new CustomEvent("wallet:updated"));
        return task;
    });
}

export type GenerationTaskPageRequest = {
    limit: number;
    projectId?: string;
    activeOnly: boolean;
    videoResultsOnly?: boolean;
    mediaResultsOnly?: boolean;
    cursor?: string;
};

export type GenerationTaskPage<T = GenerationTask> = { tasks: T[]; nextCursor?: string };
type CanvasActiveTaskSummary = { total: number; tasks: GenerationTask[] };

export async function getCanvasActiveTaskSummary(projectId: string, signal?: AbortSignal) {
    const summary = await http.get<CanvasActiveTaskSummary>("/tasks/active-summary", { params: { projectId }, signal });
    observeGenerationTaskStatuses(summary.tasks);
    return summary;
}

type GenerationTaskListOptions = { projectId?: string; activeOnly?: boolean };
type GenerationTaskListDependencies = {
    listBackend?(limit: number, options?: GenerationTaskListOptions, signal?: AbortSignal): Promise<GenerationTask[]>;
    listBackendPage?(request: GenerationTaskPageRequest, signal?: AbortSignal): Promise<GenerationTaskPage<GenerationTask>>;
};

function requestTaskPage(page: GenerationTaskPageRequest, signal?: AbortSignal) {
    const params = { pageSize: page.limit, projectId: page.projectId, activeOnly: page.activeOnly || undefined };
    return http.get<GenerationTaskPage>("/tasks", { params: { ...params, pagination: "cursor", cursor: page.cursor, videoResultsOnly: page.videoResultsOnly || undefined, mediaResultsOnly: page.mediaResultsOnly || undefined }, signal });
}

export async function listGenerationTaskPage(page: GenerationTaskPageRequest, signal?: AbortSignal) {
    const result = await requestTaskPage(page, signal);
    observeGenerationTaskStatuses(result.tasks);
    return result;
}

const defaultGenerationTaskListDependencies: GenerationTaskListDependencies = {
    listBackend: (limit, options, signal) => http.get<GenerationTask[]>("/tasks", { params: { pageSize: limit, projectId: options?.projectId, activeOnly: options?.activeOnly || undefined }, signal }),
};

export async function listGenerationTasks(limit = 30, options?: GenerationTaskListOptions, dependencies: GenerationTaskListDependencies = limit > 100 ? { listBackendPage: requestTaskPage } : defaultGenerationTaskListDependencies, signal?: AbortSignal) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const boundedLimit = Number.isFinite(limit) ? Math.max(1, Math.min(10_000, Math.trunc(limit))) : 30;
    const baseRequest = {
        limit: Math.min(100, boundedLimit),
        ...(options?.projectId ? { projectId: options.projectId } : {}),
        activeOnly: options?.activeOnly === true,
    } satisfies GenerationTaskPageRequest;
    const backendPageReader =
        dependencies.listBackendPage ??
        (async (page: GenerationTaskPageRequest, pageSignal?: AbortSignal) => ({
            tasks:
                (await dependencies.listBackend?.(
                    page.limit,
                    {
                        ...(page.projectId ? { projectId: page.projectId } : {}),
                        activeOnly: page.activeOnly,
                    },
                    pageSignal,
                )) ?? [],
        }));
    const backendTasks = await collectGenerationTaskPages(backendPageReader, baseRequest, boundedLimit, signal);
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    observeGenerationTaskStatuses(backendTasks);
    return backendTasks
        .filter((task) => !options?.projectId || task.projectId === options.projectId)
        .filter((task) => !options?.activeOnly || task.status === "queued" || task.status === "running")
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id))
        .slice(0, boundedLimit);
}

async function collectGenerationTaskPages<T>(readPage: (request: GenerationTaskPageRequest, signal?: AbortSignal) => Promise<GenerationTaskPage<T>>, baseRequest: GenerationTaskPageRequest, limit: number, signal?: AbortSignal) {
    const items: T[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    do {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const response = await readPage({ ...baseRequest, ...(cursor ? { cursor } : {}) }, signal);
        const page = Array.isArray(response) ? { tasks: response as T[] } : response;
        items.push(...page.tasks);
        if (!page.nextCursor || seenCursors.has(page.nextCursor)) break;
        seenCursors.add(page.nextCursor);
        cursor = page.nextCursor;
    } while (items.length < limit);
    return items.slice(0, limit);
}

export function queryGenerationTask(id: string, options?: { signal?: AbortSignal }) {
    return http.get<GenerationTask>(`/tasks/${encodeURIComponent(id)}`, { signal: options?.signal }).then(observedTask);
}

/** 生成终态和画布交付是两次提交。只观察原任务，页面卸载不会撤销后台交付。 */
export async function waitForCanvasTaskDelivery(completed: GenerationTask, signal: AbortSignal) {
    const until = Date.now() + 30_000;
    let latest = completed;
    while (latest.canvasDelivery?.state === "pending" && Date.now() < until) {
        await delay(2000, signal);
        latest = await queryGenerationTask(completed.id, { signal });
    }
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    return latest.canvasDelivery;
}

/** 所有任务读取都汇入完成跟踪，生成完成提醒不依赖某个页面是否还在轮询。 */
function observedTask(task: GenerationTask) {
    observeGenerationTaskStatuses([task]);
    return task;
}

type GenerationTaskSubscriptionDependencies = {
    queryTask(id: string, options?: { signal?: AbortSignal }): Promise<GenerationTask>;
    waitTask(id: string, options?: { signal?: AbortSignal; initialTask?: GenerationTask; onTaskUpdate?: (task: GenerationTask) => void }): Promise<GenerationTask>;
};

export function createGenerationTaskSubscriptionService(dependencies: GenerationTaskSubscriptionDependencies) {
    type Listener = { onTask: (task: GenerationTask) => void; onUnavailable?: (error: unknown) => void };
    type Entry = {
        listeners: Set<Listener>;
        latest?: GenerationTask;
        controller?: AbortController;
        retry?: ReturnType<typeof setTimeout>;
        failures: number;
        scope: string;
    };
    const entries = new Map<string, Entry>();
    const publish = (entry: Entry, task: GenerationTask) => {
        if (entry.scope !== getActiveUserScope() || !entry.listeners.size) return;
        entry.latest = task;
        for (const listener of entry.listeners) listener.onTask(task);
    };
    const observe = (id: string, entry: Entry) => {
        if (entry.controller || !entry.listeners.size || entry.scope !== getActiveUserScope()) return;
        if (entry.latest && ["succeeded", "failed", "cancelled"].includes(entry.latest.status)) return;
        if (entry.retry) clearTimeout(entry.retry);
        entry.retry = undefined;
        const controller = new AbortController();
        entry.controller = controller;
        void (async () => {
            const initial = await dependencies.queryTask(id, { signal: controller.signal });
            if (controller.signal.aborted) return;
            publish(entry, initial);
            if (initial.status === "succeeded" || initial.status === "failed" || initial.status === "cancelled") return;
            const terminal = await dependencies.waitTask(id, {
                initialTask: initial,
                signal: controller.signal,
                onTaskUpdate: (task) => {
                    if (controller.signal.aborted) return;
                    entry.failures = 0;
                    publish(entry, task);
                },
            });
            if (!controller.signal.aborted) publish(entry, terminal);
        })()
            .catch((error) => {
                if (controller.signal.aborted || entry.scope !== getActiveUserScope() || isGenerationTaskTerminalError(error)) return;
                console.warn("生成任务观察中断", { taskId: id, error });
                for (const listener of entry.listeners) listener.onUnavailable?.(error);
            })
            .finally(() => {
                if (entry.controller !== controller) return;
                entry.controller = undefined;
                if (controller.signal.aborted || !entry.listeners.size || entry.scope !== getActiveUserScope()) return;
                if (entry.latest && ["succeeded", "failed", "cancelled"].includes(entry.latest.status)) return;
                const delayMs = Math.min(30_000, 2_000 * 2 ** Math.min(entry.failures++, 4));
                entry.retry = setTimeout(() => observe(id, entry), delayMs);
            });
    };
    const reconnect = () => {
        for (const [id, entry] of entries) observe(id, entry);
    };
    let listening = false;
    return {
        restart(task: GenerationTask) {
            const entry = entries.get(task.id);
            if (!entry || entry.scope !== getActiveUserScope()) return;
            if (entry.latest && Date.parse(entry.latest.updatedAt) > Date.parse(task.updatedAt)) return;
            entry.controller?.abort();
            entry.controller = undefined;
            entry.failures = 0;
            publish(entry, task);
            observe(task.id, entry);
        },
        subscribe(ids: readonly string[], onTask: (task: GenerationTask) => void, onUnavailable?: (error: unknown) => void) {
            if (!listening && typeof window !== "undefined") {
                window.addEventListener("online", reconnect);
                listening = true;
            }
            const uniqueIds = [...new Set(ids)];
            const listener: Listener = { onTask, onUnavailable };
            const ownedEntries = new Map<string, Entry>();
            for (const id of uniqueIds) {
                const old = entries.get(id);
                if (old && old.scope !== getActiveUserScope()) {
                    old.controller?.abort();
                    if (old.retry) clearTimeout(old.retry);
                    old.listeners.clear();
                    entries.delete(id);
                }
                const entry = entries.get(id) ?? { listeners: new Set<Listener>(), failures: 0, scope: getActiveUserScope() };
                entries.set(id, entry);
                ownedEntries.set(id, entry);
                entry.listeners.add(listener);
                if (entry.latest) listener.onTask(entry.latest);
                observe(id, entry);
            }
            return () => {
                for (const [id, entry] of ownedEntries) {
                    entry.listeners.delete(listener);
                    if (entry.listeners.size) continue;
                    entry.controller?.abort();
                    if (entry.retry) clearTimeout(entry.retry);
                    if (entries.get(id) === entry) entries.delete(id);
                }
                if (!entries.size && listening) {
                    window.removeEventListener("online", reconnect);
                    listening = false;
                }
            };
        },
    };
}

const generationTaskSubscriptionService = createGenerationTaskSubscriptionService({
    queryTask: (id, options) => queryGenerationTask(id, options),
    waitTask: (id, options) => waitForGenerationTask(id, options),
});

export function subscribeGenerationTasks(ids: readonly string[], listener: (task: GenerationTask) => void, onUnavailable?: (error: unknown) => void) {
    return generationTaskSubscriptionService.subscribe(ids, listener, onUnavailable);
}

export function appendTaskTextDelta(id: string, content: string) {
    return http.post<TaskTextDelta>(`/tasks/${encodeURIComponent(id)}/text-deltas`, { content });
}

export function completeTextReplayTask(id: string, text: string) {
    return http.post<GenerationTask>(`/tasks/${encodeURIComponent(id)}/text-replay-complete`, { text });
}

export function queryTaskTextReplay(id: string, after = 0) {
    return http.get<TaskTextReplay>(`/tasks/${encodeURIComponent(id)}/text-deltas`, { params: { after } });
}

async function restartGenerationTask(id: string, action: "retry" | "recover-media") {
    const session = captureUserSession();
    const task = await http.post<GenerationTask>(`/tasks/${encodeURIComponent(id)}/${action}`);
    assertCurrentUserSession(session);
    observeGenerationTaskStatus(task);
    generationTaskSubscriptionService.restart(task);
    window.dispatchEvent(new CustomEvent("wallet:updated"));
    return task;
}

export function retryGenerationTask(id: string) {
    return restartGenerationTask(id, "retry");
}

export function recoverGenerationTaskMedia(id: string) {
    return restartGenerationTask(id, "recover-media");
}

export function cancelGenerationTask(id: string) {
    return cancelTaskAt(`/tasks/${encodeURIComponent(id)}/cancel`);
}

export function cancelTeamWorkbenchTask(id: string) {
    return cancelTaskAt(`/workbench/tasks/${encodeURIComponent(id)}/cancel`);
}

function cancelTaskAt(path: string) {
    return http.post<GenerationTask>(path).then((task) => {
        observeGenerationTaskStatus(task);
        window.dispatchEvent(new CustomEvent("canvas:task-cancelled", { detail: { task } }));
        window.dispatchEvent(new CustomEvent("wallet:updated"));
        return task;
    });
}

export function queryFailedVideoProviderTask(id: string) {
    return http.post<ProviderTaskQueryResult>(`/tasks/${encodeURIComponent(id)}/query-provider`);
}

export function refreshGenerationTaskStatus(id: string, options?: { signal?: AbortSignal }) {
    return http.get<GenerationTask>(`/tasks/${encodeURIComponent(id)}`, { signal: options?.signal }).then(observedTask);
}

export function deleteGenerationTask(id: string) {
    return http.delete<void>(`/tasks/${encodeURIComponent(id)}`);
}

export async function listTaskLogs(id: string) {
    const raw = await http.get<Array<{ level?: unknown; message?: unknown; payload?: unknown; createdAt?: unknown }>>(`/tasks/${encodeURIComponent(id)}/logs`);
    return raw.map((log, index) => projectBackendSafeTaskLog(id, log, index));
}

export function formatTaskLog(log: TaskLog) {
    return [`stage=${log.stage}`, ...(log.errorCode ? [`error=${log.errorCode}`] : []), `provenance=${log.provenance}`, ...(log.message ? [log.message] : []), ...(log.observedAt ? [`observedAt=${log.observedAt}`] : [])].join(" ");
}

/** 剥离 key=value 结构化字段，保留人读文本；过长截断，避免日志行被 JSON 噪声淹没。 */
function taskLogHumanMessage(raw: { message?: unknown }) {
    if (typeof raw.message !== "string") return undefined;
    const cleaned = raw.message
        .replace(/(?:^|\s)[a-zA-Z_]+=(?:\S+)/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (!cleaned) return undefined;
    return cleaned.length > 300 ? `${cleaned.slice(0, 300)}…` : cleaned;
}

export function projectBackendSafeTaskLog(taskId: string, raw: { level?: unknown; message?: unknown; payload?: unknown; createdAt?: unknown }, index: number): TaskLog {
    const text = [raw.message, raw.payload].filter((value): value is string => typeof value === "string").join(" ");
    const stage = safeTaskLogStage(text) || "backend_event";
    const errorCode = safeTaskLogErrorCode(text);
    const message = taskLogHumanMessage(raw);
    const createdAt = typeof raw.createdAt === "string" && Number.isFinite(Date.parse(raw.createdAt)) ? raw.createdAt : "1970-01-01T00:00:00.000Z";
    return {
        id: `safe:${taskId}:${index}`,
        taskId,
        level: raw.level === "error" ? "error" : raw.level === "warn" ? "warn" : "info",
        stage,
        ...(errorCode ? { errorCode } : {}),
        ...(message ? { message } : {}),
        provenance: "backend",
        createdAt,
    };
}

function safeTaskLogStage(value: unknown) {
    if (typeof value !== "string") return undefined;
    const match = value.match(/(?:^|[^a-z0-9_])(queued|submitting|submitted|generating|submission_unknown|processing|completed|succeeded|failed|cancelled)(?:$|[^a-z0-9_])/i);
    return match?.[1]?.toLowerCase();
}

const SAFE_TASK_LOG_ERROR_CODES = new Set(["provider_query_failed", "provider_submission_unknown", "provider_reference_invalid"]);

function safeTaskLogErrorCode(value: unknown) {
    if (typeof value !== "string") return undefined;
    for (const match of value.matchAll(/(?:model|provider)_[a-z0-9_]{2,80}/gi)) {
        const errorCode = match[0].toLowerCase();
        if (SAFE_TASK_LOG_ERROR_CODES.has(errorCode)) return errorCode;
    }
    return undefined;
}

/**
 * 后端任务已进入失败/取消终态。只有这类错误代表“生成失败”；轮询连续失败、等待超时、
 * 结果读取失败都只是页面没跟上原任务，调用方应继续跟进而不是让用户重新付费生成。
 */
export class GenerationTaskTerminalError extends Error {
    readonly task: GenerationTask;

    constructor(message: string, task: GenerationTask) {
        super(message);
        this.name = "GenerationTaskTerminalError";
        this.task = task;
    }
}

export function isGenerationTaskTerminalError(error: unknown): error is GenerationTaskTerminalError {
    return error instanceof GenerationTaskTerminalError;
}

function terminalTaskError(task: GenerationTask) {
    return new GenerationTaskTerminalError(task.error ? generationErrorMessage(task.error) : `任务${task.status === "cancelled" ? "已取消" : "失败"}`, task);
}

export type WaitForGenerationTaskOptions = {
    textEventsSource?: "task" | "agent";
    signal?: AbortSignal;
    intervalMs?: number;
    timeoutMs?: number;
    initialTask?: GenerationTask;
    onTaskUpdate?: (task: GenerationTask) => void;
    onTextDelta?: (text: string) => void;
    useTextEvents?: boolean;
};

export async function waitForGenerationTask(id: string, options?: WaitForGenerationTaskOptions) {
    if (options?.onTextDelta || options?.useTextEvents) return waitForGenerationTaskTextEvents(id, options);
    const startedAt = Date.now();
    const intervalMs = options?.intervalMs || 2000;
    let lastTask = options?.initialTask;
    let lastQueryError: unknown;
    let consecutiveFailures = 0;
    try {
        while (Date.now() - startedAt < (options?.timeoutMs || taskWaitTimeoutMs(lastTask))) {
            if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
            let task: GenerationTask;
            try {
                task = await queryGenerationTask(id, { signal: options?.signal });
                lastTask = task;
                lastQueryError = undefined;
                consecutiveFailures = 0;
                options?.onTaskUpdate?.(task);
            } catch (error) {
                lastQueryError = error;
                consecutiveFailures += 1;
                // 连续失败说明查询通道已不可用，继续轮询只会空转到整体超时；
                // 保留少量容忍度（约 10 秒）以跳过瞬时抖动后直接报错，便于用户尽早处理。
                if (consecutiveFailures >= 5) {
                    throw error instanceof Error ? error : new Error(String(error));
                }
                await delay(intervalMs, options?.signal);
                continue;
            }
            if (task.status === "succeeded") return task;
            if (task.status === "failed" || task.status === "cancelled") throw terminalTaskError(task);
            await delay(intervalMs, options?.signal);
        }
    } catch (error) {
        if (options?.signal?.aborted) {
            // Abort 只停止当前页面的状态监听，不能把已发起的上游任务改成取消状态。
            throw new DOMException("Aborted", "AbortError");
        }
        throw error;
    }
    throw new Error(lastQueryError instanceof Error ? `任务状态同步失败：${lastQueryError.message}` : "任务执行超时，请稍后重试");
}

async function waitForGenerationTaskTextEvents(id: string, options: WaitForGenerationTaskOptions) {
    const session = captureUserSession();
    options = { ...options, signal: options.signal ? AbortSignal.any([session.signal, options.signal]) : session.signal };
    const startedAt = Date.now();
    const intervalMs = options.intervalMs || 1000;
    let lastTask = options.initialTask;
    let lastEventId = 0;
    // Agent subscriptions replay from cursor 0; an existing draft must not be
    // prepended to the same persisted deltas when reopening a conversation.
    let fullText = options.textEventsSource === "agent" ? "" : lastTask?.textDraft || "";
    let lastStreamError: unknown;
    if (!lastTask) {
        lastTask = await queryGenerationTask(id, { signal: options.signal });
        options.onTaskUpdate?.(lastTask);
    }
    const timeoutMs = options.timeoutMs || taskWaitTimeoutMs(lastTask);
    while (Date.now() - startedAt < timeoutMs) {
        assertCurrentUserSession(session);
        if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        let terminalReceived = false;
        try {
            const base = String(apiBaseURL).replace(/\/+$/, "");
            const cursor = lastEventId > 0 ? `?after=${encodeURIComponent(String(lastEventId))}` : "";
            const path = options.textEventsSource === "agent" ? `/agent/runs/${encodeURIComponent(id)}/events` : `/tasks/${encodeURIComponent(id)}/text-events`;
            const response = await fetch(`${base}${workspaceApiPath(path)}${cursor}`, {
                headers: { Accept: "text/event-stream", "X-Canvas-Expected-User": session.userId },
                credentials: "include",
                signal: options.signal,
            });
            assertCurrentUserSession(session);
            if (!response.ok) throw new TaskTextStreamFatalError(await taskTextStreamHTTPError(response));
            if (!(response.headers.get("content-type") || "").toLowerCase().includes("text/event-stream")) {
                throw new TaskTextStreamFatalError("任务文本流接口未返回事件流，请检查后端地址和反向代理配置");
            }
            if (!response.body) throw new Error("任务文本流不可用");
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            const parser = createTaskTextStreamParser();
            const onEvent = (event: TaskTextStreamEvent) => {
                assertCurrentUserSession(session);
                const payload = asTaskTextStreamRecord(event.data);
                if (event.event === "delta") {
                    const sequence = numberValue(payload.sequence) || event.id || 0;
                    if (sequence <= lastEventId) return;
                    const content = typeof payload.content === "string" ? payload.content : "";
                    lastEventId = sequence;
                    if (!content) return;
                    fullText += content;
                    options.onTextDelta?.(fullText);
                    if (lastTask) {
                        lastTask = { ...lastTask, textDraft: fullText };
                        options.onTaskUpdate?.(lastTask);
                    }
                    return;
                }
                if (event.event === "progress") {
                    if (!lastTask) return;
                    lastTask = {
                        ...lastTask,
                        ...(isTaskStatus(payload.status) ? { status: payload.status } : {}),
                        ...(typeof payload.stage === "string" ? { stage: payload.stage } : {}),
                        ...(numberValue(payload.progress) !== undefined ? { progress: numberValue(payload.progress) } : {}),
                    };
                    options.onTaskUpdate?.(lastTask);
                    return;
                }
                if (event.event === "terminal") {
                    terminalReceived = true;
                    if (typeof payload.finalText === "string" && payload.finalText !== fullText) {
                        fullText = payload.finalText;
                        options.onTextDelta?.(fullText);
                    }
                    return;
                }
                if (event.event === "error") throw new Error(typeof payload.message === "string" ? payload.message : "任务文本流不可用");
            };
            const cancelReader = () => void reader.cancel().catch(() => undefined);
            options.signal?.addEventListener("abort", cancelReader, { once: true });
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    assertCurrentUserSession(session);
                    if (done) break;
                    consumeTaskTextStream(parser, decoder.decode(value, { stream: true }), onEvent);
                }
                consumeTaskTextStream(parser, decoder.decode(), onEvent, true);
            } finally {
                options.signal?.removeEventListener("abort", cancelReader);
                await reader.cancel().catch(() => undefined);
                reader.releaseLock();
            }
            if (terminalReceived) {
                const completed = await queryGenerationTask(id, { signal: options.signal });
                options.onTaskUpdate?.(completed);
                if (completed.status === "succeeded") return completed;
                if (completed.status === "failed" || completed.status === "cancelled") throw terminalTaskError(completed);
            }
            lastStreamError = new Error("任务文本流连接提前结束");
        } catch (error) {
            assertCurrentUserSession(session);
            if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
            if (error instanceof TaskTextStreamFatalError || error instanceof GenerationTaskTerminalError) throw error;
            lastStreamError = error;
        }
        await delay(intervalMs, options.signal);
    }
    throw new Error(lastStreamError instanceof Error ? `任务文本流同步失败：${lastStreamError.message}` : "任务执行超时，请稍后重试");
}

function asTaskTextStreamRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function numberValue(value: unknown) {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isTaskStatus(value: unknown): value is TaskStatus {
    return value === "queued" || value === "running" || value === "succeeded" || value === "failed" || value === "cancelled";
}

class TaskTextStreamFatalError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "TaskTextStreamFatalError";
    }
}

async function taskTextStreamHTTPError(response: Response) {
    try {
        const payload = (await response.json()) as { msg?: unknown };
        if (typeof payload.msg === "string" && payload.msg.trim()) return payload.msg;
    } catch {
        // SSE 错误响应可能是空正文或网关 HTML，只返回状态码，避免泄露正文。
    }
    return `任务文本流请求失败（HTTP ${response.status}）`;
}

function taskWaitTimeoutMs(task?: GenerationTask) {
    const type = task?.type || "";
    // 等待上限必须不小于后端同类任务的执行超时（分镜 20 分钟、视频 120 分钟，见后台
    // 资源与策略），否则长任务会在前端被判超时、消息显示失败，而后端其实还在跑并最终成功。
    if (type.includes("storyboard")) return 25 * 60 * 1000;
    if (type.includes("video")) return 125 * 60 * 1000;
    if (type.includes("image")) return 10 * 60 * 1000;
    if (type.includes("text") || type.includes("audio")) return 12 * 60 * 1000;
    return 10 * 60 * 1000;
}

function delay(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
        }
        const abort = () => {
            window.clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
        };
        const timer = window.setTimeout(() => {
            signal?.removeEventListener("abort", abort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", abort, { once: true });
    });
}

function notifyCanvasTaskCreated(task: GenerationTask) {
    if (typeof window === "undefined" || !task.projectId) return;
    window.dispatchEvent(new CustomEvent("canvas:task-created", { detail: { task } }));
}
