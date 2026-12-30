import { canonicalize } from "json-canonicalize";
import { resourceFileUrl, resourceIdFromStorageKey } from "@/services/api/resources";
import {
    changeTeamAssetStatus,
    deleteRemoteAssets,
    deleteRemoteCanvasProject,
    applyRemoteCanvasOperations,
    getRemoteAsset,
    getRemoteAssetsByIds,
    getRemoteCanvasProject,
    getCanvasSyncStatus,
    getRemoteUserDataSnapshot,
    listRemoteAssetsPage,
    upsertRemoteAsset,
} from "@/services/api/user-data";
import type { CanvasEditProof, CanvasOperation, CanvasOperationsRequest } from "@/services/api/user-data";
import { ApiError } from "@/services/api/request";
import { recordDiagnosticEvent } from "@/services/diagnostics/client-diagnostics";
import { canvasContentHash, sameCanvasContent } from "@/lib/canvas/canvas-content";
import { canvasPersistentNodes } from "@/lib/canvas/canvas-persistent-nodes";
import { rebaseCanvasLocalEdits, restoreCachedDeliveryPlaceholders, retainDeliveredCanvasMedia, type CanvasTitleConflict } from "@/lib/canvas/canvas-sync-rebase";
import { fenceRejectedTaskTimestampMutation, repairLegacyTaskIdFence } from "@/lib/canvas/canvas-task-mutation";
import { assertCurrentUserSession, captureUserSession, getActiveUserScope } from "@/lib/user-scope";
import { localForageStorageForScope } from "@/lib/localforage-storage";
import { appQueryClient } from "@/lib/query-client";
import { parseAssetRecordList } from "@/lib/asset-record";
import { rebaseAssetSnapshot } from "@/lib/asset-storage-revision";
import { assetForRemoteSync } from "@/lib/asset-remote-sync";
import type { Asset } from "@/stores/use-asset-store";
import { consumeFreshAsset, flushAssetStorePersistence, getGenerationAssetDefaults, useAssetStore } from "@/stores/use-asset-store";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { flushCanvasStorePersistence, useCanvasStore, withCanvasStorePersistenceLock } from "@/stores/canvas/use-canvas-store";
import { useSyncProgressStore } from "@/stores/use-sync-progress-store";
import { useCanvasHistoryStore } from "@/stores/canvas/use-canvas-history-store";
import { awaitingCanvasUploadAsset, repairMissingCanvasAssets, rebindInconsistentCanvasAssets } from "@/services/canvas-asset-repair";
import { canvasNodeToAsset } from "@/lib/canvas/canvas-node-asset";
import { canvasPromptAssetMentionIds } from "@/lib/canvas/canvas-resource-references";
import { applyAgentCanvasPatch, mergeThreeWayValue, type AgentCanvasPatch } from "@/lib/canvas/agent-canvas-patch";
import { collectLocalMediaKeys, ensureRemoteResourceReferences, isLocalStorageKey, MissingLocalMediaError, restoreRemoteTextNodeContents } from "./user-data-sync-media";
import { canvasMutationBatchLimit, submitCanvasMutationBatches, type CanvasMutationBatchState } from "./canvas-mutation-batches";
import { canvasEditLeases } from "./canvas-edit-leases";
import { CanvasSyncPendingError, createSyncSingleFlight, isCanvasStorageWriteError, waitForCanvasSync, rememberSyncRecovery, saveCanvasRecoveryCopyLocked } from "@/lib/canvas/sync-recovery";

const syncSingleFlight = createSyncSingleFlight();

export { numberValue } from "./user-data-sync-media";

let activeRemoteUserId = "";
type RemoteUserDataPhase = "inactive" | "hydrating" | "ready" | "failed";

let remoteUserDataPhase: RemoteUserDataPhase = "inactive";
let syncTimer: number | null = null;
let syncPromise: Promise<void> | null = null;
let syncQueued = false;
let autoSyncQueued = false;
let syncRetryAttempt = 0;
let remoteOperationTail: Promise<void> = Promise.resolve();
let subscriptionsInstalled = false;
const remoteUserDataReadyListeners = new Set<() => void | Promise<void>>();
let acknowledgedAssets = new Map<string, Asset>();
let acknowledgedProjects = new Map<string, CanvasProject>();
type PendingCanvasMutation = CanvasMutationBatchState & {
    projectId: string;
    baseline?: CanvasProject;
    prepared: CanvasProject;
    localPrepared?: CanvasProject;
    rebaseSource?: CanvasProject;
    editVersions?: Record<string, number>;
    editSession?: string;
    createdAt: string;
};
const pendingCanvasMutations = new Map<string, PendingCanvasMutation>();
const rejectedCanvasDrafts = new Map<string, { draft: CanvasProject; revision?: number; error: ApiError }>();
type CanvasAdmission = { state: "submitting" | "accepted" | "uncertain"; revision?: number; node: CanvasProject["nodes"][number]; root?: CanvasProject["nodes"][number] };
const pendingCanvasAdmissions = new Map<string, Map<string, CanvasAdmission>>();
const journalMutationIds = new Map<string, string>();
const pendingCanvasMutationKey = "yingce:canvas-mutation-journal";
const confirmedCanvasBaselineKey = "yingce:canvas-confirmed-baselines";
const unbasedProjects = new Set<string>();
const unverifiedCache = new Map<string, CanvasProject>();
let syncDeadline = 0;
let pendingJournalScope = "";
let pendingJournalLoaded = false;
let incrementalSession = false;
let sessionEpoch = 0;
const verifiedProjects = new Set<string>();
const remoteDeletedProjects = new Set<string>();
const deletedCanvasMessage = "云端画布已删除，请导出当前草稿";
const verifiedAssets = new Set<string>();
const remoteDeletedAssets = new Set<string>();
type RemoteProjectLoad = { mode: "normal"; promise: Promise<CanvasProject | undefined> };
const remoteProjectLoadPromises = new Map<string, RemoteProjectLoad>();
const REMOTE_SYNC_RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const;

export function remoteUserDataRetryDelay(attempt: number, retryAfterMs = 0) {
    const normalizedAttempt = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
    const delay = REMOTE_SYNC_RETRY_DELAYS_MS[Math.min(normalizedAttempt, REMOTE_SYNC_RETRY_DELAYS_MS.length - 1)];
    return Math.max(delay, retryAfterMs);
}

function parseCanvasMutationJournal(raw: string | null) {
    const entries: PendingCanvasMutation[] = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(entries)) throw new Error("画布待同步记录格式无效，已保留原记录");
    const journal = new Map<string, PendingCanvasMutation>();
    for (const entry of entries) {
        if (!(entry?.projectId && entry.request?.mutationId && Array.isArray(entry.request.operations)) || journal.has(entry.projectId)) throw new Error("画布待同步请求格式无效，已保留原记录");
        journal.set(entry.projectId, entry);
    }
    return journal;
}

async function loadPendingCanvasMutationJournal(scope = getActiveUserScope()) {
    if (pendingJournalLoaded && pendingJournalScope === scope) return;
    pendingJournalScope = scope;
    pendingJournalLoaded = false;
    pendingCanvasMutations.clear();
    rejectedCanvasDrafts.clear();
    journalMutationIds.clear();
    const epoch = sessionEpoch;
    const raw = await localForageStorageForScope(scope).getItem(pendingCanvasMutationKey);
    if (epoch !== sessionEpoch || scope !== getActiveUserScope()) return;
    const repaired: string[] = [];
    for (const entry of parseCanvasMutationJournal(raw).values()) {
        const request = prepareJournalRequestForReplay(entry.request, entry.baseline, entry.prepared);
        if (request !== entry.request) repaired.push(entry.projectId);
        journalMutationIds.set(entry.projectId, entry.request.mutationId);
        pendingCanvasMutations.set(entry.projectId, request === entry.request ? entry : { ...entry, request });
    }
    if (repaired.length) await persistPendingCanvasMutationJournal(...repaired);
    if (epoch === sessionEpoch) pendingJournalLoaded = true;
}

/**
 * 修复旧版生成器写入 journal 的无效请求，这些请求服务端必然拒绝：
 * 1. 新画布请求在 create_canvas.patch 之后又追加了同字段 set_field（beforeValue 缺失或为 null），
 *    服务端先创建字段再校验基线，必然冲突；这些 set_field 与 patch 重复，直接移除。
 * 2. 已有画布的 set_field 因 undefined 被 JSON 丢弃属性，补回 JSON null 还原原始意图。
 * 3. 节点补丁的 undefined 被序列化丢弃，造成空 patch/before；只从 journal 原始快照恢复，不能使用当前云端值替代基线。
 * 服务端校验失败会整笔回滚、不写 receipt，因此沿用原 mutationId 不会触发 canvas_mutation_id_reused。
 */
export function repairPendingCanvasMutationRequest(request: CanvasOperationsRequest, baseline?: CanvasProject, prepared?: CanvasProject): CanvasOperationsRequest {
    let changed = false;
    const create = request.operations.find((operation) => operation.type === "create_canvas");
    const createdFields = new Set(create && create.type === "create_canvas" ? Object.keys(create.patch || {}) : []);
    const kept = request.operations.filter((operation) => {
        if (operation.type === "set_field" && operation.field === "projectId" && (operation.value === null || operation.value === undefined) && operation.beforeValue === "") {
            // 空字符串和缺省 projectId 都表示未关联项目。旧版本把这次语义上的 no-op
            // 记录成 set_field，服务端按字面字段比较时会误报冲突；移除它不会丢弃编辑。
            changed = true;
            return false;
        }
        if (!create || operation.type !== "set_field" || !createdFields.has(operation.field)) return true;
        changed = true;
        return false;
    });
    const operations = kept
        .map((operation) => {
            if (operation.type === "patch_node" && (!Object.keys(operation.patch).length || !Object.keys(operation.before || {}).length)) {
                const beforeNode = baseline?.nodes.find((node) => node.id === operation.id);
                const afterNode = prepared?.nodes.find((node) => node.id === operation.id);
                // 空补丁或空基线必然被服务端拒绝且没有成功回执，沿用原 mutationId 安全重试。
                // 缺少原快照时不猜测旧值；有效请求不重新生成，以免改变已确认请求的摘要。
                if (beforeNode && afterNode) {
                    const diff = diffCanvasObject(beforeNode as unknown as Record<string, unknown>, afterNode as unknown as Record<string, unknown>);
                    changed = true;
                    if (!Object.keys(diff.patch).length) return undefined;
                    fenceCanvasTaskPatch(diff, beforeNode);
                    return { ...operation, patch: diff.patch, before: diff.previous };
                }
            }
            if (operation.type !== "set_field") return operation;
            const hasBefore = Object.prototype.hasOwnProperty.call(operation, "beforeValue") && operation.beforeValue !== undefined;
            const hasValue = Object.prototype.hasOwnProperty.call(operation, "value") && operation.value !== undefined;
            if (hasBefore && hasValue) return operation;
            changed = true;
            return {
                ...operation,
                value: hasValue ? operation.value : canvasOperationValue(prepared?.[operation.field]),
                beforeValue: hasBefore ? operation.beforeValue : canvasOperationValue(baseline?.[operation.field]),
            };
        })
        .filter((operation): operation is CanvasOperation => operation !== undefined);
    return changed ? { ...request, operations } : request;
}

const SERVER_OPTIONAL_OPERATION_FIELDS = new Set<string>(["projectId", "starterMode", "appearance", "timeline"]);

function isGuaranteedServerRejectedRequest(request: CanvasOperationsRequest): boolean {
    const firstOp = request.operations[0];
    const create = firstOp && firstOp.type === "create_canvas" ? firstOp : undefined;
    const simulatedFields: Record<string, unknown> = create?.patch ? { ...create.patch } : {};
    for (let index = 0; index < request.operations.length; index++) {
        const operation = request.operations[index]!;
        if (operation.type === "create_canvas" && index > 0) {
            return true;
        }
        if (operation.type === "patch_node") {
            if (Object.keys(operation.patch || {}).length === 0 || Object.keys(operation.before || {}).length === 0) {
                return true;
            }
            continue;
        }
        if (operation.type === "set_field") {
            const hasBefore = Object.prototype.hasOwnProperty.call(operation, "beforeValue") && operation.beforeValue !== undefined;
            const hasValue = Object.prototype.hasOwnProperty.call(operation, "value") && operation.value !== undefined;
            if ((!hasBefore || !hasValue) && !SERVER_OPTIONAL_OPERATION_FIELDS.has(operation.field)) {
                return true;
            }
            if (create) {
                const exists = Object.prototype.hasOwnProperty.call(simulatedFields, operation.field) && simulatedFields[operation.field] !== undefined;
                const currentVal = exists ? canvasOperationValue(simulatedFields[operation.field]) : null;
                const effectiveBefore = hasBefore ? canvasOperationValue(operation.beforeValue) : null;
                const effectiveValue = hasValue ? canvasOperationValue(operation.value) : null;
                if (!canvasOperationValueEqual(currentVal, effectiveBefore) && !canvasOperationValueEqual(currentVal, effectiveValue)) {
                    return true;
                }
                if (effectiveValue === null) {
                    delete simulatedFields[operation.field];
                } else {
                    simulatedFields[operation.field] = effectiveValue;
                }
            }
        }
    }
    return false;
}

export function prepareJournalRequestForReplay(request: CanvasOperationsRequest, baseline?: CanvasProject, prepared?: CanvasProject): CanvasOperationsRequest {
    const candidate = repairPendingCanvasMutationRequest(request, baseline, prepared);
    if (candidate === request || !candidate.operations.length) return candidate;
    return isGuaranteedServerRejectedRequest(request) ? candidate : request;
}

function reportCanvasStorageFailure(canvasId: string, stage: "journal" | "cache" | "baseline" | "cleanup", error: unknown) {
    if (!isCanvasStorageWriteError(error)) throw error;
    useSyncProgressStore.getState().setProjectProgress(canvasId, { localPhase: "error", localError: error.message });
    recordDiagnosticEvent({ level: "warning", category: "runtime", canvasId, code: `canvas_storage_${stage}`, message: error.name === "QuotaExceededError" ? "QuotaExceededError" : "IndexedDB Blob IOError" });
}

async function persistPendingCanvasMutationJournal(...ids: string[]) {
    const scope = pendingJournalScope;
    if (!scope || !ids.length) return;
    const epoch = sessionEpoch;
    const storage = localForageStorageForScope(scope);
    // 其他标签页也持有独立的内存队列。锁内只替换本次操作，确认回执只允许清除同一请求。
    await withCanvasStorePersistenceLock(
        scope,
        async () => {
            const journal = parseCanvasMutationJournal(await storage.getItem(pendingCanvasMutationKey));
            if (epoch !== sessionEpoch || scope !== getActiveUserScope()) throw new DOMException("账号已切换", "AbortError");
            for (const id of ids) {
                const stored = journal.get(id)?.request.mutationId;
                const pending = pendingCanvasMutations.get(id);
                if (stored && stored !== journalMutationIds.get(id) && stored !== pending?.request.mutationId) {
                    if (pending) throw new CanvasSyncPendingError("其他标签页正在提交画布修改，已保留原请求");
                    continue;
                }
                if (pending) journal.set(id, pending);
                else journal.delete(id);
            }
            if (journal.size) await storage.setItem(pendingCanvasMutationKey, JSON.stringify([...journal.values()]));
            else await storage.removeItem(pendingCanvasMutationKey);
            if (epoch !== sessionEpoch) return;
            for (const id of ids) {
                const pending = pendingCanvasMutations.get(id);
                if (pending) journalMutationIds.set(id, pending.request.mutationId);
                else journalMutationIds.delete(id);
            }
        },
        { requireCrossRealmLock: true },
    );
}

function newCanvasMutationId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function parseConfirmedCanvasBaselines(raw: string | null) {
    const projects: CanvasProject[] = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(projects) || projects.some((project) => !project?.id || !Array.isArray(project.nodes) || !Array.isArray(project.connections))) throw new Error("画布同步基线格式无效，已保留原记录");
    return projects;
}

async function loadConfirmedCanvasBaselines() {
    const scope = getActiveUserScope();
    const epoch = sessionEpoch;
    const raw = await localForageStorageForScope(scope).getItem(confirmedCanvasBaselineKey);
    if (!raw || scope !== getActiveUserScope() || epoch !== sessionEpoch) return;
    for (const project of parseConfirmedCanvasBaselines(raw)) {
        if (!project.remoteContentHash || acknowledgedProjects.has(project.id) || unverifiedCache.has(project.id)) continue;
        const hash = await canvasContentHash(project);
        if (scope !== getActiveUserScope() || epoch !== sessionEpoch) return;
        if (project.remoteContentHash === hash) acknowledgedProjects.set(project.id, project);
    }
}

async function persistConfirmedCanvasBaselines(projects: CanvasProject[], deletedIds: string[] = []) {
    if (!projects.length && !deletedIds.length) return;
    const scope = getActiveUserScope();
    const epoch = sessionEpoch;
    const storage = localForageStorageForScope(scope);
    await withCanvasStorePersistenceLock(
        scope,
        async () => {
            const stored = parseConfirmedCanvasBaselines(await storage.getItem(confirmedCanvasBaselineKey));
            if (epoch !== sessionEpoch || scope !== getActiveUserScope()) throw new DOMException("账号已切换", "AbortError");
            const byId = new Map(stored.map((project) => [project.id, project]));
            let changed = false;
            for (const id of deletedIds) {
                if (byId.delete(id)) changed = true;
            }
            for (const project of projects) {
                const previous = byId.get(project.id);
                if (!project.remoteContentHash || (previous?.revision ?? 0) > (project.revision ?? 0)) continue;
                if (previous && previous.revision === project.revision && previous.remoteContentHash === project.remoteContentHash && sameCanvasContent(previous, project)) continue;
                byId.set(project.id, project);
                changed = true;
            }
            if (changed) await storage.setItem(confirmedCanvasBaselineKey, JSON.stringify([...byId.values()]));
        },
        { requireCrossRealmLock: true },
    );
}

async function cacheConfirmedCanvas(id: string, epoch: number) {
    const admissions = pendingCanvasAdmissions.get(id);
    const confirmed = acknowledgedProjects.get(id);
    if (admissions && confirmed) {
        const bindings = new Map(confirmed.nodes.filter((node) => node.metadata?.taskId).map((node) => [node.id, node.metadata?.taskClientOperationId]));
        for (const [operationId, admission] of admissions) {
            // 广播可能先于创建请求返回。其他节点的回执不能解除本节点的暂缓。
            if (admission.state === "submitting" && bindings.get(admission.node.id) !== operationId) continue;
            if (admission.revision === undefined || Number(confirmed.revision) >= admission.revision) admissions.delete(operationId);
        }
        if (!admissions.size) pendingCanvasAdmissions.delete(id);
    }
    const scope = getActiveUserScope();
    const ensureSession = () => {
        if (epoch !== sessionEpoch || scope !== getActiveUserScope()) throw new DOMException("账号已切换", "AbortError");
    };
    const onFailure = (stage: "cache" | "baseline") => (error: unknown) => {
        ensureSession();
        reportCanvasStorageFailure(id, stage, error);
    };
    try {
        await flushCanvasStorePersistence();
    } catch (error) {
        onFailure("cache")(error);
        return;
    }
    ensureSession();
    if (confirmed) await persistConfirmedCanvasBaselines([confirmed]).catch(onFailure("baseline"));
    ensureSession();
}

function cacheBasedOn(local: CanvasProject, baseline: CanvasProject | undefined) {
    return Boolean(baseline?.remoteContentHash && local.remoteContentHash === baseline.remoteContentHash && local.revision === baseline.revision);
}

function markUnverifiedCache(project: CanvasProject) {
    acknowledgedProjects.delete(project.id);
    unbasedProjects.add(project.id);
    if (!unverifiedCache.has(project.id)) unverifiedCache.set(project.id, project);
}

async function preserveUnverifiedDraft(project: CanvasProject, cloudRevision?: number) {
    const id = project.id;
    const scope = getActiveUserScope();
    const epoch = sessionEpoch;
    const recoverySavedAt = await withCanvasStorePersistenceLock(scope, () => saveCanvasRecoveryCopyLocked(localForageStorageForScope(scope), project, cloudRevision), { requireCrossRealmLock: true }).catch((error) => {
        if (epoch === sessionEpoch && scope === getActiveUserScope() && isCanvasStorageWriteError(error)) reportCanvasStorageFailure(id, "cache", error);
        throw error;
    });
    if (epoch !== sessionEpoch || scope !== getActiveUserScope()) throw new DOMException("账号已切换", "AbortError");
    useSyncProgressStore.getState().setProjectProgress(id, { recoverySavedAt });
}

async function recoverUnverifiedCache(local: CanvasProject, remote: CanvasProject, hash: string) {
    const initial = unverifiedCache.get(local.id) ?? local;
    // 云端仍是原基线时，草稿中的删除也是可验证的编辑。
    if (cacheBasedOn(initial, { ...remote, remoteContentHash: hash })) return mergeLiveCanvas(remote, remote, local);
    if (!sameCanvasContent(initial, remote)) await preserveUnverifiedDraft(local, remote.revision);
    // 旧缓存仅用于识别本次打开后发生的输入，不能把整份缓存作为用户修改提交。
    return sameCanvasContent(initial, local) ? { ...remote, viewport: local.viewport } : mergeLiveCanvas(initial, remote, local);
}

// 请求可能早于画布主缓存落盘。不能把缺失或仍是旧版的缓存当成用户撤销了已提交的新增节点。
async function restorePendingCanvasDrafts(projects: CanvasProject[]) {
    const epoch = sessionEpoch;
    const restored = projects.map((project) => (pendingCanvasMutations.has(project.id) ? project : restoreCachedDeliveryPlaceholders(project, acknowledgedProjects.get(project.id))));
    if (!pendingCanvasMutations.size) return restored.every((project, index) => project === projects[index]) ? projects : restored;
    const drafts = new Map(restored.map((project) => [project.id, project]));
    for (const pending of pendingCanvasMutations.values()) {
        const local = drafts.get(pending.projectId);
        const submitted = pending.localPrepared ?? pending.prepared;
        if (submitted?.id !== pending.projectId) throw new Error("待同步的画布快照与请求不匹配，已保留原记录");
        if (local && !sameCanvasContent(local, pending.baseline) && local.remoteContentHash !== (await canvasContentHash(local))) {
            if (pending.rebaseSource || sameCanvasContent(local, submitted)) continue;
            const base = pending.baseline;
            if (!base) continue;
            // 缓存和日志未必来自同一窗口。旧缓存没有出现过的新增节点不能在回执后变成删除。
            const localIds = new Set(local.nodes.map((node) => node.id));
            const missingAddition = pending.request.operations.some((operation) => operation.type === "create_node" && !localIds.has(operation.node.id));
            if (!missingAddition && (cacheBasedOn(local, base) || (!base.remoteContentHash && local.revision === base.revision))) continue;
            if (epoch !== sessionEpoch) throw new DOMException("账号已切换", "AbortError");
            await preserveUnverifiedDraft(local, base.revision);
        }
        drafts.set(pending.projectId, local ? { ...submitted, viewport: local.viewport } : submitted);
    }
    return [...drafts.values()];
}

function sameTitleConflict(a: CanvasTitleConflict, b: CanvasTitleConflict) {
    return a.nodeId === b.nodeId && a.localTitle === b.localTitle && a.remoteTitle === b.remoteTitle;
}

async function updateTitleConflicts(id: string, change?: { add: CanvasTitleConflict[] } | { resolve: CanvasTitleConflict }) {
    const session = captureUserSession();
    const epoch = sessionEpoch;
    const storage = localForageStorageForScope(session.scope);
    const key = `yingce:canvas-title-conflicts:${id}`;
    await withCanvasStorePersistenceLock(session.scope, async () => {
        const raw = await storage.getItem(key);
        const stored: CanvasTitleConflict[] = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(stored) || stored.some((item) => typeof item?.localTitle !== "string" || typeof item.remoteTitle !== "string" || (item.nodeId !== undefined && typeof item.nodeId !== "string"))) {
            throw new Error("画布名称冲突记录无效，已保留原记录");
        }
        assertCurrentUserSession(session);
        if (epoch !== sessionEpoch) return;
        const next = change && "resolve" in change ? stored.filter((item) => !sameTitleConflict(item, change.resolve)) : stored;
        if (change && "add" in change) {
            for (const item of change.add) {
                if (!next.some((old) => sameTitleConflict(old, item))) next.push(item);
            }
        }
        if (change) {
            if (next.length) await storage.setItem(key, JSON.stringify(next));
            else await storage.removeItem(key);
        }
        assertCurrentUserSession(session);
        if (epoch !== sessionEpoch) return;
        const progress = useSyncProgressStore.getState();
        const current = progress.syncingProjects[id]?.titleConflicts ?? [];
        const pending = change && "resolve" in change ? current.filter((item) => !sameTitleConflict(item, change.resolve)) : [...current];
        for (const item of next) {
            if (!pending.some((old) => sameTitleConflict(old, item))) pending.push(item);
        }
        if (current.length || pending.length) progress.setProjectProgress(id, { titleConflicts: pending });
    });
}

export function resolveCanvasTitleConflict(id: string, item: CanvasTitleConflict) {
    return updateTitleConflicts(id, { resolve: item });
}

function mergeLiveCanvas(baseline: CanvasProject | undefined, remote: CanvasProject, local: CanvasProject) {
    const conflicts: CanvasTitleConflict[] = [];
    const merged = rebaseCanvasLocalEdits(baseline, remote, local, conflicts);
    if (conflicts.length) {
        const progress = useSyncProgressStore.getState();
        const pending = progress.syncingProjects[remote.id]?.titleConflicts || [];
        const additions = conflicts.filter((item) => !pending.some((old) => sameTitleConflict(old, item)));
        if (additions.length) {
            progress.setProjectProgress(remote.id, { titleConflicts: [...pending, ...additions] });
            const epoch = sessionEpoch;
            void updateTitleConflicts(remote.id, { add: additions }).catch((error) => {
                if (epoch === sessionEpoch) progress.setProjectProgress(remote.id, { localPhase: "error", localError: String(error) });
            });
        }
    }
    return merged;
}

function rebaseCanvas(baseline: CanvasProject | undefined, remote: CanvasProject, local: CanvasProject) {
    if (sameCanvasContent(local, remote)) return { ...remote, viewport: local.viewport };
    if (!baseline) throw new Error("缺少可信的画布同步基线，已保留本地草稿并暂停提交");
    return mergeLiveCanvas(admissionMergeBase(baseline, remote), remote, local);
}

export async function initializeRemoteUserDataSession(userId: string) {
    await withRemoteUserDataSyncExclusive(async () => {
        resetRemoteUserDataSync();
        const epoch = sessionEpoch;
        activeRemoteUserId = userId;
        await loadPendingCanvasMutationJournal();
        if (sessionEpoch !== epoch) throw new DOMException("账号已切换", "AbortError");
        incrementalSession = true;
        await loadConfirmedCanvasBaselines();
        if (sessionEpoch !== epoch) throw new DOMException("账号已切换", "AbortError");
        const cached = useCanvasStore.getState().projects;
        const projects = await restorePendingCanvasDrafts(cached);
        if (sessionEpoch !== epoch) throw new DOMException("账号已切换", "AbortError");
        if (projects !== cached) {
            if (useCanvasStore.getState().projects !== cached) throw new CanvasSyncPendingError("画布仍在更新，等待同步未确认的操作");
            useCanvasStore.setState({ projects });
        }
        for (const project of projects) {
            if (pendingCanvasMutations.has(project.id)) continue;
            const clean = project.remoteContentHash && project.remoteContentHash === (await canvasContentHash(project));
            if (sessionEpoch !== epoch) throw new DOMException("账号已切换", "AbortError");
            // 主缓存与确认基线独立落盘。旧的干净缓存不产生写操作，版本错位的草稿先向云端校准。
            if (clean) acknowledgedProjects.set(project.id, project);
            else if ((project.revision !== 0 || acknowledgedProjects.has(project.id)) && !cacheBasedOn(project, acknowledgedProjects.get(project.id))) {
                markUnverifiedCache(project);
            }
        }
        for (const pending of pendingCanvasMutations.values()) {
            if (pending.baseline) acknowledgedProjects.set(pending.projectId, pending.baseline);
        }
        // 尚在等待上传的本地文件和新增导入节点，不能仅凭缓存中的 assetId 当作已入库。
        const pendingLocalAssets = new Set<string>();
        const pendingUploadNodes = new Map<string, Set<string>>();
        // 新画布可能在登记素材时中断，尚未生成操作日志。只核对由这份草稿创建并引用的素材。
        const newCanvasAssets = new Map<string, Set<string>>();
        const unconfirmedImportAssets = new Map<string, Array<{ canvasId: string; nodeId: string }>>();
        for (const project of useCanvasStore.getState().projects) {
            const baseline = acknowledgedProjects.get(project.id);
            if (project.revision === 0 && !baseline && !pendingCanvasMutations.has(project.id)) newCanvasAssets.set(project.id, collectAssetIds(project));
            const confirmedNodes = new Set(baseline?.nodes.map((node) => node.id));
            for (const node of project.nodes) {
                // 素材缓存可能先于 PUT 回执落盘，此时节点甚至还没有 assetId。
                if (node.metadata?.fileUploadId || node.metadata?.fileUploadBindingPending) {
                    const ids = pendingUploadNodes.get(project.id) ?? new Set<string>();
                    ids.add(node.id);
                    pendingUploadNodes.set(project.id, ids);
                }
                if (node.metadata?.assetId && isLocalStorageKey(node.metadata.storageKey || "")) pendingLocalAssets.add(node.metadata.assetId);
                if (baseline && node.metadata?.importSource && node.metadata.assetId && !confirmedNodes.has(node.id)) {
                    const owners = unconfirmedImportAssets.get(node.metadata.assetId) || [];
                    owners.push({ canvasId: project.id, nodeId: node.id });
                    unconfirmedImportAssets.set(node.metadata.assetId, owners);
                }
            }
        }
        acknowledgedAssets = new Map(
            useAssetStore
                .getState()
                .assets.filter((asset) => {
                    if (asset.pendingLibraryUpload) return false;
                    const { canvasId, nodeId, source } = asset.metadata ?? {};
                    if (source === "canvas-upload" && typeof canvasId === "string" && typeof nodeId === "string" && pendingUploadNodes.get(canvasId)?.has(nodeId)) return false;
                    if (typeof asset.metadata?.canvasId === "string" && newCanvasAssets.get(asset.metadata.canvasId)?.has(asset.id)) return false;
                    if (pendingLocalAssets.has(asset.id) && collectLocalMediaKeys(asset).length) return false;
                    const pending = unconfirmedImportAssets.get(asset.id);
                    return !pending?.some((owner) => asset.metadata?.canvasId === owner.canvasId && asset.metadata?.nodeId === owner.nodeId);
                })
                .map((asset) => [asset.id, asset]),
        );
        remoteUserDataPhase = "ready";
        notifyRemoteUserDataReady();
        if (pendingCanvasMutations.size || newCanvasAssets.size || useAssetStore.getState().assets.some((asset) => asset.pendingLibraryUpload)) scheduleRemoteUserDataSync();
    });
}

function liveCanvasIfUnchanged(id: string, snapshot: CanvasProject | null | undefined) {
    const live = useCanvasStore.getState().openProject(id);
    if (live === snapshot) return live;
    if (!snapshot) return live ? undefined : null;
    return live && sameCanvasContent(live, snapshot) ? live : undefined;
}

export async function loadCanvasProjectForEditing(id: string, options: { onLoad?: (project: CanvasProject) => void } = {}) {
    const draft = useCanvasStore.getState().getDraftProject(id);
    if (draft) {
        options.onLoad?.(draft);
        return draft;
    }
    const mode = "normal";
    const existing = remoteProjectLoadPromises.get(id);
    const existingRequest = existing?.promise;
    if (existingRequest) {
        return existingRequest.then(async (loaded) => {
            if (loaded) options.onLoad?.(loaded);
            return loaded;
        });
    }
    const epoch = sessionEpoch;
    const initialScope = getActiveUserScope();
    const canPrefetchUnlocked = hasRemoteUserDataSyncSession() && !pendingCanvasMutations.has(id) && !useCanvasStore.getState().openProject(id) && !verifiedProjects.has(id);
    const request = (async () => {
        let prefetchedRemote: CanvasProject | undefined;
        if (canPrefetchUnlocked) {
            try {
                prefetchedRemote = await restoreRemoteTextNodeContents((await getRemoteCanvasProject(id)).project);
            } catch (error) {
                if (epoch !== sessionEpoch || getActiveUserScope() !== initialScope) throw new Error("账号已切换，请重新打开画布");
                if (!pendingCanvasMutations.has(id) && !useCanvasStore.getState().openProject(id)) throw error;
            }
        }
        return withRemoteUserDataSyncExclusive(async () => {
            if (epoch !== sessionEpoch) throw new Error("账号已切换，请重新打开画布");
            requireRemoteUserDataBaseline();
            await updateTitleConflicts(id);
            if (epoch !== sessionEpoch) throw new Error("账号已切换，请重新打开画布");
            const journal = pendingCanvasMutations.get(id);
            const pendingLocal = useCanvasStore.getState().openProject(id);
            if (journal && pendingLocal) {
                options.onLoad?.(pendingLocal);
                scheduleRemoteUserDataSync();
                return pendingLocal;
            }
            const scope = getActiveUserScope();
            const requireUnchangedLocal = (snapshot: CanvasProject | null | undefined, message: string) => {
                if (epoch !== sessionEpoch || getActiveUserScope() !== scope) throw new Error("账号已切换，请重新打开画布");
                const live = liveCanvasIfUnchanged(id, snapshot);
                if (live === undefined) throw new Error(message);
                return live;
            };
            let remote: CanvasProject;
            if (prefetchedRemote && scope === initialScope && !pendingLocal && !verifiedProjects.has(id)) {
                remote = prefetchedRemote;
            } else {
                try {
                    const knownRemote = verifiedProjects.has(id) ? acknowledgedProjects.get(id) : undefined;
                    remote = await restoreRemoteTextNodeContents((await readCanvasForSync(id, getRemoteCanvasProject(id, knownRemote))).project);
                } catch (error) {
                    if (epoch !== sessionEpoch) throw new Error("账号已切换，请重新打开画布");
                    const local = useCanvasStore.getState().openProject(id);
                    if (error instanceof ApiError && error.status === 404 && local?.revision === 0) {
                        options.onLoad?.(local);
                        return local;
                    }
                    throw error;
                }
            }
            if (epoch !== sessionEpoch) throw new Error("账号已切换，请重新打开画布");
            await loadReferencedAssets(collectCanvasLoadAssetIds(remote));
            const hash = await canvasContentHash(remote);
            if (epoch !== sessionEpoch || getActiveUserScope() !== scope) throw new Error("账号已切换，请重新打开画布");
            const local = useCanvasStore.getState().openProject(id);
            const cachedClean = local?.remoteContentHash && local.remoteContentHash === (await canvasContentHash(local));
            const dirty = local && (!verifiedProjects.has(id) && incrementalSession ? !cachedClean : !sameCanvasContent(acknowledgedProjects.get(id), local));
            let projected = remote;
            if (dirty && !sameCanvasContent(local, remote)) {
                const live = requireUnchangedLocal(local, "画布仍在更新，未确认操作已保留");
                const baseline = acknowledgedProjects.get(id) ?? pendingCanvasMutations.get(id)?.baseline;
                let merged: CanvasProject;
                try {
                    const result = baseline ? mergeLiveCanvas(baseline, remote, live || local) : await recoverUnverifiedCache(local, remote, hash);
                    merged = { ...result, remoteContentHash: hash };
                } catch (error) {
                    unbasedProjects.add(id);
                    throw error;
                }
                const currentLive = requireUnchangedLocal(local, "画布仍在更新，正在同步最新编辑");
                merged = { ...merged, viewport: currentLive?.viewport || merged.viewport };
                unbasedProjects.delete(id);
                unverifiedCache.delete(id);
                options.onLoad?.(merged);
                useCanvasStore.setState((state) => ({ projects: state.projects.map((item) => (item.id === id ? merged : item)) }));
                acknowledgedProjects.set(id, { ...remote, remoteContentHash: hash });
                verifiedProjects.add(id);
                await cacheConfirmedCanvas(id, epoch);
                const pending = pendingCanvasMutations.has(id) || !sameCanvasContent(remote, useCanvasStore.getState().openProject(id) ?? undefined);
                useSyncProgressStore
                    .getState()
                    .setProjectProgress(id, { phase: pending ? "pending" : "done", cloudRevision: remote.revision, pendingChanges: pending ? 1 : 0, errorKind: undefined, message: pending ? "保留本地未确认操作，等待自动重放" : "已确认云端画布基线" });
                if (pending) scheduleRemoteUserDataSync();
                return merged;
            }
            // Editing/generation may continue during the network request or draft write.
            // Viewport-only updates are not document edits and must not block adopting cloud content.
            const currentLive = requireUnchangedLocal(local, "画布仍在更新，已保留本地内容");
            const project = { ...remote, viewport: currentLive?.viewport || local?.viewport || remote.viewport || { x: 0, y: 0, k: 1 }, remoteContentHash: hash };
            options.onLoad?.(project);
            unbasedProjects.delete(id);
            unverifiedCache.delete(id);
            acknowledgedProjects.set(id, { ...remote, viewport: project.viewport, remoteContentHash: hash });
            verifiedProjects.add(id);
            useCanvasStore.setState((state) => ({ projects: local ? state.projects.map((item) => (item.id === id ? project : item)) : [...state.projects, project] }));
            await cacheConfirmedCanvas(id, epoch);
            const pending = pendingCanvasMutations.has(id) || !sameCanvasContent(remote, useCanvasStore.getState().openProject(id) ?? undefined);
            useSyncProgressStore.getState().setProjectProgress(id, { phase: pending ? "pending" : "done", cloudRevision: project.revision, pendingChanges: pending ? 1 : 0, message: pending ? "云端更新已合并，保留本地未确认操作" : "已确认云端画布基线" });
            if (pending) scheduleRemoteUserDataSync();
            return project;
        });
    })();
    const pending = { mode, promise: request } as RemoteProjectLoad;
    remoteProjectLoadPromises.set(id, pending);
    const clearPending = () => {
        if (remoteProjectLoadPromises.get(id) === pending) remoteProjectLoadPromises.delete(id);
    };
    void request.then(clearPending, clearPending);
    return request;
}

// Project remote changes into the live editor while retaining authored edits.
const agentCanvasListeners = new Set<(project: CanvasProject, previous: CanvasProject | undefined, source?: "sync" | "agent") => void>();

export function subscribeAgentCanvasRefresh(listener: (project: CanvasProject, previous: CanvasProject | undefined, source?: "sync" | "agent") => void) {
    agentCanvasListeners.add(listener);
    return () => {
        agentCanvasListeners.delete(listener);
    };
}

// 接单只确认目标节点，不能把同一时刻的其他本地编辑当作已保存。
// 同一操作的占位内容是后续文本编辑的共同起点，避免回读时重复拼接。
function admissionMergeBase(baseline: CanvasProject | undefined, remote: CanvasProject) {
    const admissions = pendingCanvasAdmissions.get(remote.id);
    if (!admissions || !baseline) return baseline;
    const nodes = new Map(baseline.nodes.map((node) => [node.id, node]));
    for (const incoming of remote.nodes) {
        const operationId = incoming.metadata?.taskClientOperationId;
        const admission = operationId && admissions.get(operationId);
        if (!admission || admission.node.id !== incoming.id || !incoming.metadata?.taskId || (admission.revision && Number(remote.revision) < admission.revision)) continue;
        const previous = nodes.get(incoming.id)?.metadata;
        if (previous?.taskClientOperationId === operationId && previous?.status === "loading") continue;
        nodes.set(incoming.id, admission.node);
        if (admission.root && incoming.metadata.batchRootId === admission.root.id) nodes.set(admission.root.id, admission.root);
    }
    return { ...baseline, nodes: [...nodes.values()] };
}

export async function refreshCanvasAfterAgent(id: string, source: "sync" | "agent" = "agent") {
    const epoch = sessionEpoch;
    return withRemoteUserDataSyncExclusive(async () => {
        if (epoch !== sessionEpoch) throw new Error("账号已切换");
        if (!activeRemoteUserId) throw new Error("请先登录再刷新 Agent 画布结果");
        // A lost response may already include our submitted text. Resolve its
        // receipt before merging snapshots, or its insertion could be applied twice.
        if (pendingCanvasMutations.has(id)) {
            scheduleRemoteUserDataSync();
            return useCanvasStore.getState().openProject(id) || undefined;
        }
        const knownRemote = verifiedProjects.has(id) ? acknowledgedProjects.get(id) : undefined;
        const project = await restoreRemoteTextNodeContents((await readCanvasForSync(id, getRemoteCanvasProject(id, knownRemote))).project);
        if (epoch !== sessionEpoch) throw new Error("账号已切换");
        if (unverifiedCache.has(id)) {
            const result = await reconcileCanvasLocalEdits(id, undefined, project);
            if (result && !sameCanvasContent(result.project, project)) scheduleRemoteUserDataSync();
            return result?.project;
        }
        // 后台交付可能同时创建了新素材，轮询和首次打开画布要使用同一份绑定。
        await loadReferencedAssets(collectCanvasLoadAssetIds(project));
        if (epoch !== sessionEpoch) throw new Error("账号已切换");
        const current = useCanvasStore.getState().projects.find((candidate) => candidate.id === id);
        const baseline = acknowledgedProjects.get(id);
        const cachedDirty = current && incrementalSession && !verifiedProjects.has(id) && current.remoteContentHash !== (await canvasContentHash(current));
        const baselineClean = baseline && baseline.remoteContentHash === (await canvasContentHash(baseline));
        if (epoch !== sessionEpoch) throw new Error("账号已切换");

        let projected = project;
        if (current && (cachedDirty || !sameCanvasContent(baseline, current)) && !sameCanvasContent(current, project)) {
            // A missing/out-of-order Agent delta is recoverable when local and remote
            // edits touch different fields. Rebase the cloud snapshot onto the live
            // editor before escalating to a user-visible conflict.
            if (!cachedDirty && current.revision === project.revision && baseline?.revision === project.revision && sameCanvasContent(baseline, project)) {
                useSyncProgressStore.getState().setProjectProgress(id, { phase: "pending", message: "本地修改等待保存到云端" });
                scheduleRemoteUserDataSync();
                return current;
            }
            try {
                if (baseline ? cachedDirty && !baselineClean : !pendingCanvasAdmissions.has(id)) throw new Error("缺少画布合并基线");
                projected = mergeLiveCanvas(admissionMergeBase(baseline, project), project, current);
            } catch (error) {
                await preserveAgentConflict(current);
                throw error instanceof Error ? error : new Error("Agent 更新与本地编辑存在不可自动合并的冲突");
            }
        }

        const hash = await canvasContentHash(project);
        projected = { ...projected, viewport: current?.viewport || project.viewport, remoteContentHash: hash };
        if (epoch !== sessionEpoch || useCanvasStore.getState().openProject(id) !== (current || null)) throw new Error("画布仍在更新，请重新同步 Agent 结果");
        try {
            if (!sameCanvasContent(current, projected)) {
                for (const listener of agentCanvasListeners) listener(projected, current, source);
            }
        } catch (error) {
            if (current) await preserveAgentConflict(current);
            throw error;
        }
        acknowledgedProjects.set(id, { ...project, viewport: projected.viewport, remoteContentHash: hash });
        verifiedProjects.add(id);
        useCanvasStore.setState((state) => ({ projects: [...state.projects.filter((candidate) => candidate.id !== id), projected] }));
        await cacheConfirmedCanvas(id, epoch);
        const pending = !sameCanvasContent(project, useCanvasStore.getState().openProject(id) ?? undefined);
        useSyncProgressStore
            .getState()
            .setProjectProgress(id, { phase: pending ? "pending" : "done", cloudRevision: project.revision, pendingChanges: pending ? 1 : 0, errorKind: undefined, message: pending ? "云端结果已合并，本地修改等待保存" : "已同步云端画布结果" });
        if (pending) scheduleRemoteUserDataSync();
        return projected;
    });
}

export async function applyAgentCanvasPatches(id: string, patches: AgentCanvasPatch[]) {
    const epoch = sessionEpoch;
    return withRemoteUserDataSyncExclusive(async () => {
        if (epoch !== sessionEpoch || !activeRemoteUserId) throw new Error("账号已切换或未登录，已停止 Agent 画布同步");
        const baseline = acknowledgedProjects.get(id);
        const current = useCanvasStore.getState().projects.find((project) => project.id === id);
        if (!baseline || !current) throw new Error("缺少画布同步基线，需要重新读取画布");
        let remote = baseline;
        let projected = current;
        // A rejected delta requests a snapshot through createAgentCanvasSync.
        // Only that reconciliation can distinguish stale replay from a conflict.
        if (incrementalSession && !verifiedProjects.has(id) && baseline.remoteContentHash !== (await canvasContentHash(baseline))) throw new Error("本地画布基线尚未核对，等待自动校准");
        if (current.revision !== baseline.revision || !Number.isSafeInteger(baseline.revision)) throw new Error("画布同步基线已变化");
        const orderedPatches: AgentCanvasPatch[] = [];
        const seenRevisions = new Set<number>();
        for (const patch of [...patches].sort((left, right) => (left.revision ?? 0) - (right.revision ?? 0))) {
            if (!Number.isSafeInteger(patch.revision) || !Number.isSafeInteger(patch.baseRevision)) throw new Error("Agent 增量缺少版本，请重新读取画布");
            if (seenRevisions.has(patch.revision!)) continue;
            seenRevisions.add(patch.revision!);
            orderedPatches.push(patch);
        }
        for (const patch of orderedPatches) {
            if (patch.revision! <= remote.revision!) continue;
            if (patch.baseRevision !== remote.revision || patch.revision !== patch.baseRevision! + 1) throw new Error("Agent 画布增量版本不连续，请重新读取画布");
            remote = { ...applyAgentCanvasPatch(remote, patch), revision: patch.revision };
            projected = { ...applyAgentCanvasPatch(projected, patch), revision: patch.revision };
        }
        if (projected === current) return current;
        const hash = await canvasContentHash(remote);
        if (epoch !== sessionEpoch || useCanvasStore.getState().openProject(id) !== current) throw new Error("画布仍在更新，请重新同步 Agent 结果");
        remote = { ...remote, remoteContentHash: hash };
        projected = { ...projected, remoteContentHash: hash };
        if (!sameCanvasContent(projected, current)) {
            for (const listener of agentCanvasListeners) listener(projected, current);
        }
        acknowledgedProjects.set(id, remote);
        verifiedProjects.add(id);
        if (projected === current) return current;
        useCanvasStore.setState((state) => ({ projects: state.projects.map((project) => (project.id === id ? projected : project)) }));
        await persistConfirmedCanvasBaselines([remote]).catch((error) => {
            if (epoch !== sessionEpoch) throw error;
            reportCanvasStorageFailure(id, "baseline", error);
        });
        // Zustand persistence already coalesces store writes behind a short timer.
        // Agent output can arrive in bursts; waiting here would serialize every
        // patch batch behind a full-canvas IndexedDB write and compete with paint.
        useSyncProgressStore.getState().setProjectProgress(id, { phase: sameCanvasContent(remote, projected) ? "done" : "pending", message: "已同步 Agent 画布结果" });
        return projected;
    });
}

async function preserveAgentConflict(project: CanvasProject) {
    useSyncProgressStore.getState().setProjectProgress(project.id, { phase: "pending", pendingChanges: 1, message: "Agent 修改等待按原操作自动重放" });
    scheduleRemoteUserDataSync();
}

function pendingMutationCreatesCanvas(mutation: PendingCanvasMutation | undefined) {
    return mutation?.request.operations[0]?.type === "create_canvas";
}

export function mergeRemoteAssetsWithLocalPending(remoteAssets: Asset[], localAssets: Asset[]) {
    const merged = new Map(remoteAssets.map((asset) => [asset.id, asset]));
    for (const local of localAssets) {
        const remote = merged.get(local.id);
        // A local asset absent from the snapshot is an unacknowledged create.
        // A same-ID difference is an unconfirmed edit. Keep both kinds visible;
        // the normal save path will validate/rebase them against the server.
        if (!remote || !sameEntitySnapshot(remote, local)) merged.set(local.id, local);
    }
    return [...merged.values()];
}

async function waitForRemoteProjectLoads(projectIds?: string | readonly string[]) {
    const selected = projectIds === undefined ? undefined : new Set(typeof projectIds === "string" ? [projectIds] : projectIds);
    const pending = [...remoteProjectLoadPromises].filter(([id]) => selected === undefined || selected.has(id)).map(([, item]) => item.promise);
    if (pending.length) await Promise.all(pending);
}

export async function loadAssetLibraryPage(options: Parameters<typeof listRemoteAssetsPage>[0]) {
    const result = await listRemoteAssetsPage(options);
    // 分页列表是展示数据，不是同步快照。不要把每一页都合并进全局
    // asset store，否则滚动/翻页会不断重建并持久化整个素材数组。
    // 真正被画布引用的素材仍由 loadAssetsForUse 按 ID 拉取并写入 store。
    return { ...result, assets: parseAssetRecordList(result.assets) };
}

function acceptRemoteAssets(remoteAssets: Asset[], refresh = false) {
    const assets = parseAssetRecordList(remoteAssets);
    if (!assets.length) return;
    const current = new Map(useAssetStore.getState().assets.map((asset) => [asset.id, asset]));
    for (const asset of assets) {
        if (remoteDeletedAssets.has(asset.id)) continue;
        const local = current.get(asset.id);
        if (local?.pendingLibraryUpload) continue;
        const baseline = acknowledgedAssets.get(asset.id);
        const dirty = local && !sameEntitySnapshot(baseline, local);
        if (dirty && !refresh) continue;
        const next =
            dirty && local
                ? parseAssetRecordList(
                      rebaseAssetSnapshot({
                          document: { state: { assets: [asset] }, version: 0, storageRevision: 0, tombstones: { assets: {} } },
                          baseAssets: baseline ? [baseline] : [],
                          localAssets: [local],
                          baseRevision: 0,
                      }).state.assets,
                  )[0]
                : asset;
        acknowledgedAssets.set(asset.id, asset);
        verifiedAssets.add(asset.id);
        current.set(asset.id, next);
    }
    useAssetStore.setState({ assets: [...current.values()] });
}

/** 以服务端确认的单条记录建立新基线，并与本机未同步的编辑合并。 */
export function commitRemoteAssetChange(write: () => Promise<Asset>) {
    const epoch = sessionEpoch;
    return withRemoteUserDataSyncExclusive(async () => {
        if (epoch !== sessionEpoch) throw new Error("账号已切换，已停止旧会话保存");
        const asset = await write();
        if (epoch !== sessionEpoch) throw new Error("账号已切换，已停止旧会话保存");
        acceptRemoteAssets([asset], true);
    });
}

function collectAssetIds(value: unknown, ids = new Set<string>()): Set<string> {
    if (!value || typeof value !== "object") return ids;
    for (const [key, child] of Object.entries(value)) {
        if (key === "assetId" && typeof child === "string" && child) ids.add(child);
        else if (child && typeof child === "object") collectAssetIds(child, ids);
    }
    return ids;
}

function collectPromptAssetMentionIds(value: unknown, ids = new Set<string>()): Set<string> {
    if (typeof value === "string") canvasPromptAssetMentionIds(value).forEach((id) => ids.add(id));
    else if (value && typeof value === "object") Object.values(value).forEach((child) => collectPromptAssetMentionIds(child, ids));
    return ids;
}

/**
 * 打开画布时要读取的素材：字段绑定的 assetId 加上提示词里的 @[asset:ID]。
 * 登录走增量会话，素材 store 只有本机缓存；不补提示词引用，换设备或清缓存后生成必然找不到素材。
 * 同步依赖校验仍只用 collectAssetIds，提示词引用不阻塞画布保存。
 */
function collectCanvasLoadAssetIds(project: unknown) {
    return collectPromptAssetMentionIds(project, collectAssetIds(project));
}

async function readRemoteAssetBatches(ids: string[], options?: { onBatch?: (assets: Asset[]) => void; failedAssets?: Map<string, unknown> }) {
    const epoch = sessionEpoch;
    const records: Asset[] = [];
    for (let offset = 0; offset < ids.length; offset += 100) {
        const batch = ids.slice(offset, offset + 100);
        let assets: Asset[];
        try {
            assets = (await getRemoteAssetsByIds(batch)).assets;
        } catch (error) {
            if (!options?.failedAssets || epoch !== sessionEpoch) throw error;
            // 恢复写入时只暂停未核对的这一批，不能把查询失败当作云端不存在。
            for (const id of batch) options.failedAssets.set(id, error);
            continue;
        }
        if (epoch !== sessionEpoch) throw new Error("账号已切换，请重新读取素材");
        options?.onBatch?.(assets);
        records.push(...assets);
    }
    return records;
}

async function loadReferencedAssets(ids: Iterable<string>, refresh = false) {
    const loadedIds = new Set(useAssetStore.getState().assets.map((asset) => asset.id));
    const pending = [...new Set(ids)].filter((id) => refresh || !loadedIds.has(id) || !verifiedAssets.has(id));
    return readRemoteAssetBatches(pending, { onBatch: (assets) => acceptRemoteAssets(assets, refresh) });
}

function pendingImageKey(asset: Asset, scope: string) {
    if (asset.kind === "text") return;
    if (asset.kind !== "image") throw new Error("待同步素材类型异常，请刷新后重新选择");
    const key = asset.data.storageKey;
    if (!key || resourceIdFromStorageKey(key)) return;
    // 上传键为 image:<scope>:<nanoid>，团队 scope 自身含有分隔符。
    if (key.slice(0, key.lastIndexOf(":")) !== `image:${scope}`) throw new Error(`「${asset.title}」的本机原件不属于当前空间`);
    return key;
}

export function loadAssetsForExport(ids: string[], userId: string) {
    const session = captureUserSession();
    return withRemoteUserDataSyncExclusive(async () => {
        assertCurrentUserSession(session);
        if (activeRemoteUserId !== userId || (userId && userId !== session.userId)) throw new Error("账号已切换或同步会话尚未就绪，请重新选择素材");
        const local = new Map(useAssetStore.getState().assets.map((asset) => [asset.id, asset]));
        const remoteIds = ids.filter((id) => {
            const asset = local.get(id);
            if (!asset?.pendingLibraryUpload) return Boolean(userId);
            pendingImageKey(asset, session.scope);
            return false;
        });
        const records = await readRemoteAssetBatches(remoteIds);
        assertCurrentUserSession(session);
        const remote = new Map(parseAssetRecordList(records).map((asset) => [asset.id, asset]));
        const missing = userId ? remoteIds.filter((id) => !remote.has(id)) : ids.filter((id) => !local.has(id));
        if (missing.length) throw new Error(`素材不存在或无权导出：${missing.map((id) => local.get(id)?.title || id).join("、")}`);
        return ids.map((id) => remote.get(id) ?? local.get(id)!);
    });
}

export async function loadAssetsForUse(ids: Iterable<string>, options?: { refresh?: boolean }) {
    const epoch = sessionEpoch;
    const requestedIds = [...new Set(ids)];
    await withRemoteUserDataSyncExclusive(async () => {
        if (epoch !== sessionEpoch) throw new Error("账号已切换，请重新读取素材");
        if (options?.refresh && !activeRemoteUserId) throw new Error("请登录后刷新素材");
        if (activeRemoteUserId) await loadReferencedAssets(requestedIds, options?.refresh);
        const available = new Set(useAssetStore.getState().assets.map((asset) => asset.id));
        if (requestedIds.some((id) => !available.has(id) || (activeRemoteUserId && !verifiedAssets.has(id)))) throw new Error("部分素材不存在或无权访问，请重新选择素材");
    });
}

/**
 * 生成前补齐提示词 @[asset:ID] 引用的素材并返回最新素材列表。
 * 画布可能从本地日志打开而未经过远端加载；素材确实不存在时由 loadAssetsForUse 报错。
 */
export async function loadPromptMentionedAssets(prompt: string): Promise<Asset[]> {
    const loadedIds = new Set(useAssetStore.getState().assets.map((asset) => asset.id));
    const missingIds = canvasPromptAssetMentionIds(prompt).filter((id) => !loadedIds.has(id));
    if (missingIds.length) await loadAssetsForUse(missingIds);
    return useAssetStore.getState().assets;
}

export async function syncRemoteUserData(userId?: string | null) {
    const epoch = sessionEpoch;
    const scope = getActiveUserScope();
    const ensureSession = () => {
        if (epoch !== sessionEpoch || scope !== getActiveUserScope()) throw new Error("账号已切换，已停止旧会话恢复");
    };
    // 登录/切换账号时，服务端快照建立新的远端基线；本地 IndexedDB 只负责首屏缓存，
    // 不能把服务端已经删除或当前用户无权访问的实体重新补回去。后续增量保存必须基于这份基线做冲突校验。
    await withRemoteUserDataSyncExclusive(async () => {
        ensureSession();
        incrementalSession = false;
        if (activeRemoteUserId !== (userId || "")) acknowledgedProjects.clear();
        activeRemoteUserId = userId || "";
        if (activeRemoteUserId) await loadPendingCanvasMutationJournal();
        await loadConfirmedCanvasBaselines();
        acknowledgedAssets = new Map();
        if (!activeRemoteUserId) {
            remoteUserDataPhase = "inactive";
            return;
        }
        remoteUserDataPhase = "hydrating";
        try {
            // 登录只拉一次聚合快照。摘要列表再逐条请求详情会把 N 条数据放大成 2N+2 个请求，
            // 并且会在登录阶段同时触发大量媒体解析，任何一项失败都会污染登录结果。
            const snapshot = await getRemoteUserDataSnapshot();
            ensureSession();
            const cachedProjects = useCanvasStore.getState().projects;
            const localProjects = await restorePendingCanvasDrafts(cachedProjects);
            ensureSession();
            const localAssets = useAssetStore.getState().assets;
            const remoteById = new Map(snapshot.projects.map((project) => [project.id, project]));
            const queued: string[] = [];
            // Convert cached local edits into the same durable operation journal before replacing the cache.
            for (const local of localProjects) {
                const pending = pendingCanvasMutations.get(local.id);
                const remote = remoteById.get(local.id);
                if (!remote) {
                    if (pending ? !pendingMutationCreatesCanvas(pending) : local.revision !== 0) {
                        markRemoteCanvasDeleted(local.id);
                        continue;
                    }
                }
                if (remote) remoteDeletedProjects.delete(local.id);
                if (pending) continue;
                const clean = local.remoteContentHash && local.remoteContentHash === (await canvasContentHash(local));
                if (clean || sameCanvasContent(local, remote)) continue;
                const baseline = acknowledgedProjects.get(local.id);
                if (remote && !cacheBasedOn(local, baseline)) {
                    markUnverifiedCache(local);
                    useSyncProgressStore.getState().setProjectProgress(local.id, { phase: "pending", errorKind: "conflict", pendingChanges: 1, message: "正在获取云端基线，当前内容可继续编辑" });
                    continue;
                }
                if (hasServerTaskBinding(baseline, local)) {
                    unbasedProjects.add(local.id);
                    continue;
                }
                const operations = buildCanvasOperations(baseline, local);
                if (operations.length) {
                    queued.push(local.id);
                    pendingCanvasMutations.set(local.id, {
                        projectId: local.id,
                        request: { mutationId: newCanvasMutationId(), ...(baseline ? { baseRevision: baseline.revision } : {}), operations },
                        baseline,
                        prepared: local,
                        localPrepared: local,
                        createdAt: new Date().toISOString(),
                    });
                }
            }
            await persistPendingCanvasMutationJournal(...queued);
            const remoteProjects = await Promise.all(
                snapshot.projects.map(async (project) => {
                    const local = localProjects.find((item) => item.id === project.id);
                    const remoteContentHash = await canvasContentHash(project);
                    const pending = pendingCanvasMutations.has(project.id);
                    if (!unbasedProjects.has(project.id))
                        useSyncProgressStore
                            .getState()
                            .setProjectProgress(project.id, { phase: pending ? "pending" : "done", cloudRevision: project.revision, pendingChanges: pending ? 1 : 0, message: pending ? "保留未确认画布操作，等待重放" : "已保存到云端" });
                    return { ...project, viewport: local?.viewport || project.viewport || { x: 0, y: 0, k: 1 }, remoteContentHash };
                }),
            );
            const orphanProjects = localProjects.filter((project) => remoteDeletedProjects.has(project.id)).map((project) => ({ ...project, remoteContentHash: project.remoteContentHash }));
            // A revision-0 project can be absent from the cloud snapshot because its
            // create mutation has not been acknowledged yet. Keep it visible so the
            // pending journal can replay against the next session.
            const pendingProjects = localProjects
                .filter((project) => {
                    const pending = pendingCanvasMutations.get(project.id);
                    return Boolean(pending && pendingMutationCreatesCanvas(pending) && !remoteById.has(project.id));
                })
                .map((project) => ({ ...project, remoteContentHash: project.remoteContentHash }));
            const projects = [
                ...remoteProjects.map((project) => {
                    const pending = pendingCanvasMutations.get(project.id);
                    const local = localProjects.find((item) => item.id === project.id);
                    return (pending || unbasedProjects.has(project.id)) && local ? local : project;
                }),
                ...orphanProjects,
                ...pendingProjects.filter((project) => !remoteDeletedProjects.has(project.id)),
            ];
            const remoteAssets = parseAssetRecordList(snapshot.assets);
            const assets = mergeRemoteAssetsWithLocalPending(remoteAssets, localAssets);
            ensureSession();
            if (useCanvasStore.getState().projects !== cachedProjects) throw new CanvasSyncPendingError("当前编辑已保留，后台重新对齐云端");
            useCanvasStore.getState().replaceProjects(projects);
            useAssetStore.getState().replaceAssets(assets);
            await waitForCanvasSync(Promise.all([flushCanvasStorePersistence(), flushAssetStorePersistence()]));
            ensureSession();
            const confirmed = remoteProjects.filter((project) => !pendingCanvasMutations.has(project.id) && !unbasedProjects.has(project.id));
            for (const project of confirmed) acknowledgedProjects.set(project.id, project);
            await waitForCanvasSync(persistConfirmedCanvasBaselines(confirmed));
            ensureSession();
            acknowledgedAssets = new Map(remoteAssets.map((asset) => [asset.id, asset]));
            remoteUserDataPhase = "ready";
            syncRetryAttempt = 0;
            notifyRemoteUserDataReady();
            if (pendingCanvasMutations.size || unbasedProjects.size) scheduleRemoteUserDataSync();
        } catch (error) {
            ensureSession();
            remoteUserDataPhase = "failed";
            scheduleRemoteUserDataHydrationRetry(error);
            throw error;
        }
    });
}

// 接单事务已经把任务 ID 写入云端。浏览器收到同一次提交的回执只回读，不再发第二次绑定请求。
function hasServerTaskBinding(previous: CanvasProject | undefined, current: CanvasProject) {
    if (!previous || previous.nodes === current.nodes) return false;
    const accepted = current.nodes.filter((node) => node.metadata?.serverDelivery && node.metadata.taskId && node.metadata.taskClientOperationId);
    if (!accepted.length) return false;
    const before = new Map(previous.nodes.map((node) => [node.id, node.metadata]));
    return accepted.some((node) => {
        const old = before.get(node.id);
        return old?.serverDelivery && old.taskClientOperationId === node.metadata?.taskClientOperationId && !old.taskId;
    });
}

function hasNewMediaBindingOrResult(previous: CanvasProject | undefined, current: CanvasProject) {
    if (previous?.nodes === current.nodes) return false;
    const before = new Map(previous?.nodes.map((node) => [node.id, node.metadata]));
    return current.nodes.some((node) => {
        if (!node.metadata) return false;
        const old = before.get(node.id);
        if (node.type === "drawing") return !!node.metadata.drawingDocument && node.metadata.drawingDocument.storageKey !== old?.drawingDocument?.storageKey;
        const { taskId, storageKey, fileUploadId, fileUploadBindingPending } = node.metadata;
        if (taskId && taskId !== old?.taskId) return true;
        // 上传队列在素材确认后主动合并绑定。保留常规自动保存和离页刷新，避免每个原件另抢一次立即提交。
        if (fileUploadId && fileUploadBindingPending) return false;
        return Boolean(storageKey !== old?.storageKey && resourceIdFromStorageKey(storageKey));
    });
}

export function installRemoteUserDataAutoSync() {
    if (subscriptionsInstalled) return;
    subscriptionsInstalled = true;
    if (typeof window !== "undefined") {
        const flushPending = () => {
            if (!syncTimer || !hasRemoteUserDataSyncSession()) return;
            window.clearTimeout(syncTimer);
            syncTimer = null;
            syncDeadline = 0;
            void saveRemoteUserDataNow().catch((error) => console.warn("离开页面时画布同步尚未完成", error));
        };
        window.addEventListener("pagehide", flushPending);
        window.document?.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "hidden") flushPending();
        });
        window.addEventListener("online", () => {
            if (remoteUserDataPhase === "ready") scheduleRemoteUserDataSync();
            else if (activeRemoteUserId && remoteUserDataPhase === "failed") void syncRemoteUserData(activeRemoteUserId).catch(() => undefined);
        });
    }
    useCanvasStore.subscribe((state, previous) => {
        if (state.projects === previous.projects) return;
        const before = new Map(previous.projects.map((project) => [project.id, project]));
        const changed = state.projects.filter((project) => !sameCanvasContent(before.get(project.id), project));
        // Viewport writes are local persistence only. They must never enqueue a
        // cloud sync, even while the local persistence queue is being flushed.
        if (!changed.length) return;
        if (remoteUserDataPhase !== "ready") return;
        for (const project of changed) {
            if (remoteDeletedProjects.has(project.id)) continue;
            if (sameCanvasContent(acknowledgedProjects.get(project.id), project)) continue;
            // 新任务和成片是重开画布时的定位依据。排到下一轮就提交，后续拖动不能推迟这次保存。
            if (hasNewMediaBindingOrResult(before.get(project.id), project)) syncDeadline = Date.now();
            useSyncProgressStore.getState().setProjectProgress(project.id, { phase: "pending", message: "有修改等待保存" });
        }
        scheduleRemoteUserDataSync();
    });
    useAssetStore.subscribe((state, previous) => {
        if (state.assets === previous.assets) return;
        const before = new Map(previous.assets.map((asset) => [asset.id, asset]));
        if (state.assets.some((asset) => !remoteDeletedAssets.has(asset.id) && before.get(asset.id) !== asset)) {
            scheduleRemoteUserDataSync();
        }
    });
}

export function resetRemoteUserDataSync() {
    sessionEpoch += 1;
    // Old operations retain their epoch guards, but must never hold the next
    // account behind a stalled IndexedDB/network promise.
    remoteOperationTail = Promise.resolve();
    syncPromise = null;
    canvasEditLeases.reset();
    incrementalSession = false;
    verifiedProjects.clear();
    remoteDeletedProjects.clear();
    verifiedAssets.clear();
    remoteDeletedAssets.clear();
    remoteProjectLoadPromises.clear();
    activeRemoteUserId = "";
    remoteUserDataPhase = "inactive";
    acknowledgedAssets.clear();
    acknowledgedProjects.clear();
    unbasedProjects.clear();
    unverifiedCache.clear();
    syncDeadline = 0;
    pendingCanvasMutations.clear();
    rejectedCanvasDrafts.clear();
    pendingCanvasAdmissions.clear();
    journalMutationIds.clear();
    pendingJournalScope = "";
    pendingJournalLoaded = false;
    if (syncTimer) {
        window.clearTimeout(syncTimer);
        syncTimer = null;
    }
    syncRetryAttempt = 0;
    syncQueued = false;
    autoSyncQueued = false;
    useSyncProgressStore.getState().clearAll();
}

export function hasRemoteUserDataSyncSession() {
    return Boolean(activeRemoteUserId) && remoteUserDataPhase === "ready";
}

export function subscribeRemoteUserDataReady(listener: () => void | Promise<void>) {
    remoteUserDataReadyListeners.add(listener);
    if (hasRemoteUserDataSyncSession())
        void Promise.resolve()
            .then(listener)
            .catch((error) => console.warn("云端同步就绪回调失败", error));
    return () => {
        remoteUserDataReadyListeners.delete(listener);
    };
}

function notifyRemoteUserDataReady() {
    for (const listener of remoteUserDataReadyListeners) {
        void Promise.resolve()
            .then(listener)
            .catch((error) => console.warn("云端同步就绪回调失败", error));
    }
}

/**
 * 串行执行用户数据同步、账号切换和登出相关的远端操作。
 *
 * 前一个操作失败只影响它自己，不能让后续操作永远停在 rejected tail；当前操作的
 * 结果仍原样返回，由调用方决定如何提示或重试，避免同步层把写入失败伪装成成功。
 */
export function withRemoteUserDataSyncExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const pending = remoteOperationTail
        .then(
            () => undefined,
            () => undefined,
        )
        .then(operation);
    remoteOperationTail = pending.then(
        () => undefined,
        () => undefined,
    );
    return pending;
}

// projectId 仅用于调用方表明来源；保存仍按全量脏数据统一防抖。
export function scheduleRemoteUserDataSync(_projectId?: string) {
    if (!activeRemoteUserId || remoteUserDataPhase !== "ready") return;
    if (syncPromise) {
        autoSyncQueued = true;
        return;
    }
    autoSyncQueued = false;
    if (syncTimer) window.clearTimeout(syncTimer);
    if (!syncDeadline) syncDeadline = Date.now() + 5000;
    syncTimer = window.setTimeout(
        () => {
            syncTimer = null;
            syncDeadline = 0;
            void saveRemoteUserDataNow().catch((error) => console.warn("云端自动同步失败", error));
        },
        Math.min(1200, Math.max(0, syncDeadline - Date.now())),
    );
}

export function isRetryableRemoteSyncError(error: unknown) {
    if (error instanceof ApiError) return error.retryable || error.status === undefined || error.reason === "canvas_concurrent_write" || canReconcileCanvasRejection(error);
    if (error instanceof DOMException && error.name === "AbortError") return false;
    if (typeof error === "object" && error !== null && "permanent" in error) {
        return (error as { permanent?: unknown }).permanent !== true;
    }
    // Local storage and reconciliation can recover after space is freed or the
    // next cloud observation. Retry with bounded backoff, never a hot loop.
    return true;
}

function canvasLeaseDelay(error: ApiError) {
    const remaining = error.details?.retryAfterMs;
    return typeof remaining === "number" && Number.isFinite(remaining) ? Math.max(1_200, remaining + 100) : 1_200;
}

function scheduleRemoteUserDataRetry(error: unknown) {
    if (!isRetryableRemoteSyncError(error) || !activeRemoteUserId || remoteUserDataPhase !== "ready") return false;
    const delayMs = error instanceof ApiError && error.reason === "canvas_edit_lease_conflict" ? canvasLeaseDelay(error) : remoteUserDataRetryDelay(syncRetryAttempt, error instanceof ApiError ? error.retryAfterMs || 0 : 0);
    syncRetryAttempt = Math.min(syncRetryAttempt + 1, REMOTE_SYNC_RETRY_DELAYS_MS.length - 1);
    if (syncTimer) window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => {
        syncTimer = null;
        void saveRemoteUserDataNow().catch((retryError) => console.warn("云端自动重试失败", retryError));
    }, delayMs);
    return true;
}

function scheduleRemoteUserDataHydrationRetry(error: unknown) {
    if (!isRetryableRemoteSyncError(error) || !activeRemoteUserId || remoteUserDataPhase !== "failed") return false;
    const delayMs = remoteUserDataRetryDelay(syncRetryAttempt, error instanceof ApiError ? error.retryAfterMs || 0 : 0);
    syncRetryAttempt = Math.min(syncRetryAttempt + 1, REMOTE_SYNC_RETRY_DELAYS_MS.length - 1);
    if (syncTimer) window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => {
        syncTimer = null;
        void syncRemoteUserData(activeRemoteUserId).catch((retryError) => console.warn("云端数据基线自动恢复失败", retryError));
    }, delayMs);
    return true;
}

export function formatLocalSavedRemotePending(localAction: string, error: unknown): string {
    if (error instanceof MissingLocalMediaError) return `${localAction}，云端尚未保存。${error.message}`;
    if (error instanceof ApiError && error.status === 401) return `${localAction}，请重新登录以继续云端同步。`;
    if (error instanceof ApiError && error.status === 403) return `${localAction}，当前没有云端写入权限。`;
    return `${localAction}，正在自动同步。`;
}

/** 本地写已成功、云端同步失败：排队同一幂等重试，并返回可直接展示的 warning。不得回滚本地写，也不得说成已保存到云端。 */
export function localSavedRemotePendingMessage(localAction: string, error: unknown): string {
    if (!(error instanceof MissingLocalMediaError)) scheduleRemoteUserDataSync();
    return formatLocalSavedRemotePending(localAction, error);
}

export async function createCanvasProjectWithRemoteSync(title: string, projectId?: string, initialContent?: Partial<Pick<CanvasProject, "nodes" | "connections" | "chatSessions" | "activeChatId">>) {
    const id = useCanvasStore.getState().createProject(title, projectId);
    if (initialContent) useCanvasStore.getState().updateProject(id, initialContent);
    remoteDeletedProjects.delete(id);
    if (!activeRemoteUserId) return { id };
    try {
        await saveRemoteUserDataNow(id);
        return { id };
    } catch (syncError) {
        scheduleRemoteUserDataSync();
        return { id, syncError };
    }
}

export function changeTeamAssetStatusWithSync(ids: string[], status: "archived" | "confirmed") {
    const epoch = sessionEpoch;
    return withRemoteUserDataSyncExclusive(async () => {
        requireRemoteUserDataBaseline();
        if (epoch !== sessionEpoch) throw new Error("账号已切换，请重新选择素材");
        const { updatedAt } = await changeTeamAssetStatus(ids, status);
        if (epoch !== sessionEpoch) throw new Error("账号已切换，请在原空间确认素材状态");
        const changed = new Set(ids);
        for (const id of ids) {
            const baseline = acknowledgedAssets.get(id);
            if (baseline) acknowledgedAssets.set(id, { ...baseline, status, updatedAt });
        }
        useAssetStore.setState((state) => ({
            assets: state.assets.map((asset) => (changed.has(asset.id) ? { ...asset, status, updatedAt } : asset)),
        }));
        await flushAssetStorePersistence();
    });
}

export async function deleteAssetWithRemoteSync(id: string) {
    return deleteAssetsWithRemoteSync([id]);
}

// 仅取消本机新建的待上传记录。上传响应丢失时，先确认服务端是否已经入库。
export function cancelPendingLibraryUploads(ids: string[]) {
    const session = captureUserSession();
    return withRemoteUserDataSyncExclusive(async () => {
        assertCurrentUserSession(session);
        requireRemoteUserDataBaseline();
        if (!activeRemoteUserId || activeRemoteUserId !== session.userId) throw new Error("账号已切换，请重新选择素材");
        const remote = await readRemoteAssetBatches(ids);
        assertCurrentUserSession(session);
        const assets = useAssetStore.getState().assets;
        const pending = new Map(assets.filter((asset) => asset.pendingLibraryUpload && !asset.pendingLibraryBaseUpdatedAt).map((asset) => [asset.id, asset]));
        if (remote.length || ids.some((id) => !pending.has(id) || verifiedAssets.has(id) || acknowledgedAssets.has(id))) {
            throw new Error("素材同步状态已变化，请刷新后重新选择");
        }
        const references = collectCanvasLoadAssetIds([useCanvasStore.getState().projects, [...pendingCanvasMutations.values()], assets]);
        const removing = new Set(ids);
        const referenced = assets.find((asset) => removing.has(asset.id) && references.has(asset.id));
        if (referenced) throw new Error(`「${referenced.title}」仍被本机画布或素材引用，请先解除引用`);
        const keys = ids.map((id) => pendingImageKey(pending.get(id)!, session.scope)).filter((key) => key !== undefined);
        await useAssetStore.getState().removeAssets(ids, keys);
        await flushAssetStorePersistence();
    });
}

export async function deleteAssetsWithRemoteSync(ids: string[]) {
    const epoch = sessionEpoch;
    if (!ids.length || ids.length > 1000) throw new Error("每次请选择 1–1000 个素材删除");
    const assetIds = [...new Set(ids.map((id) => id.trim()))];
    if (assetIds.some((id) => !id)) throw new Error("素材 ID 不能为空");
    await withRemoteUserDataSyncExclusive(async () => {
        if (epoch !== sessionEpoch) throw new Error("账号已切换，请重新选择要删除的素材");
        if (activeRemoteUserId) {
            requireRemoteUserDataBaseline();
            await deleteRemoteAssets(assetIds);
            if (epoch !== sessionEpoch) throw new Error("账号已切换，请刷新原账号素材库确认删除结果");
            for (const id of assetIds) {
                remoteDeletedAssets.add(id);
                acknowledgedAssets.delete(id);
                verifiedAssets.delete(id);
            }
        }
        await useAssetStore.getState().removeAssets(assetIds);
        await flushAssetStorePersistence();
    });
    if (epoch !== sessionEpoch) throw new Error("账号已切换，请刷新原账号素材库确认删除结果");
    // 列表查询也会进入同步队列，必须在退出删除队列后触发，不能在队列内等待刷新。
    // 刷新慢或失败不应阻塞确认弹窗关闭，也不能把已完成的删除报告为失败。
    void Promise.all([appQueryClient.invalidateQueries({ queryKey: ["asset-library"] }, { throwOnError: true }), appQueryClient.invalidateQueries({ queryKey: ["asset-picker"] }, { throwOnError: true })]).catch((error) => {
        console.warn("素材删除后列表刷新失败", error);
    });
}

export async function deleteCanvasProjectsWithRemoteSync(ids: string[]) {
    const epoch = sessionEpoch;
    const requestedIds = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
    const draftIds = requestedIds.filter((id) => useCanvasStore.getState().getDraftProject(id));
    if (draftIds.length) useCanvasStore.getState().deleteProjects(draftIds);
    const projectIds = requestedIds.filter((id) => !draftIds.includes(id));
    if (!projectIds.length) return;
    // 删除只依赖画布 ID，跳过编辑加载，避免关联素材的合同校验阻塞删除。
    await withRemoteUserDataSyncExclusive(async () => {
        if (epoch !== sessionEpoch) throw new Error("账号已切换，请重新选择要删除的画布");
        if (activeRemoteUserId) requireRemoteUserDataBaseline();
        const currentProjects = useCanvasStore.getState().projects;
        const projectById = new Map(currentProjects.map((project) => [project.id, project]));
        const deletedProjectIds: string[] = [];
        const deletedProjectObjects: CanvasProject[] = [];
        let deletionError: unknown;
        for (const id of projectIds) {
            try {
                if (activeRemoteUserId) {
                    await deleteRemoteCanvasProject(id);
                    if (epoch !== sessionEpoch) throw new Error("账号已切换，已停止清理画布缓存");
                    acknowledgedProjects.delete(id);
                    unverifiedCache.delete(id);
                    unbasedProjects.delete(id);
                    rejectedCanvasDrafts.delete(id);
                    pendingCanvasAdmissions.delete(id);
                    remoteDeletedProjects.delete(id);
                }
                useCanvasStore.getState().deleteProjects([id]);
                // 批量删除允许部分成功；每个已成功远端删除的实体都立即落实到本地 durable cache。
                await flushCanvasStorePersistence();
                if (epoch !== sessionEpoch) throw new Error("账号已切换，已停止清理画布缓存");
                await persistConfirmedCanvasBaselines([], [id]);
                deletedProjectIds.push(id);
                const project = projectById.get(id);
                if (project) deletedProjectObjects.push(project);
            } catch (error) {
                deletionError = error;
                break;
            }
        }
        if (deletedProjectObjects.length > 0) useCanvasHistoryStore.getState().recordDeletedProjects(deletedProjectObjects);

        if (incrementalSession) {
            void appQueryClient.invalidateQueries({ queryKey: ["canvas-library"] });
            if (deletionError) throw deletionError;
            return;
        }

        // 将属于被删除画布的所有媒体节点安全归档至素材库回收站 (status = "archived")
        const currentAssets = useAssetStore.getState().assets;
        const remainingProjects = useCanvasStore.getState().projects;
        const activeAssetIds = new Set<string>();
        for (const proj of remainingProjects) {
            for (const node of proj.nodes) {
                if (node.metadata?.assetId) activeAssetIds.add(node.metadata.assetId);
            }
            for (const clip of proj.timeline?.clips || []) {
                if (clip.directMedia?.assetId) activeAssetIds.add(clip.directMedia.assetId);
            }
        }
        let assetChanged = false;
        // 1. 已存在的关联素材标记为 archived
        const assetsToArchive = currentAssets.filter((asset) => {
            const canvasId = asset.metadata?.canvasId as string | undefined;
            return canvasId && deletedProjectIds.includes(canvasId) && !activeAssetIds.has(asset.id) && asset.status !== "archived";
        });
        for (const asset of assetsToArchive) {
            useAssetStore.getState().updateAsset(asset.id, { status: "archived" });
            assetChanged = true;
        }

        // 2. 对于画布中尚未入库的媒体节点，直接归档为回收站素材。
        // 素材字段统一交给 canvasNodeToAsset 组装，避免删除路径另起一套尺寸、MIME 和资源定位规则。
        for (const project of deletedProjectObjects) {
            for (const node of project.nodes || []) {
                const isMedia = node.type === "image" || node.type === "video" || node.type === "audio";
                if (!isMedia) continue;

                const existingAsset = node.metadata?.assetId ? currentAssets.find((a) => a.id === node.metadata?.assetId) : undefined;
                if (existingAsset) {
                    const owningCanvasId = existingAsset.metadata?.canvasId as string | undefined;
                    if (owningCanvasId === project.id && !activeAssetIds.has(existingAsset.id) && existingAsset.status !== "archived") {
                        useAssetStore.getState().updateAsset(existingAsset.id, { status: "archived" });
                        assetChanged = true;
                    }
                    continue;
                }

                const archivedAsset = canvasNodeToAsset(node, { canvasId: project.id, source: "canvas-manual" });
                if (!archivedAsset) continue;

                const title = node.title || `${project.title} - ${node.type === "image" ? "图片" : node.type === "video" ? "视频" : "音频"}`;
                const prompt = typeof node.metadata?.prompt === "string" ? node.metadata.prompt : "";
                useAssetStore.getState().addAsset({
                    ...archivedAsset,
                    title,
                    tags: node.type === "audio" ? ["画布音频"] : prompt ? [prompt.slice(0, 16)] : [node.type === "video" ? "画布视频" : "画布生成"],
                    category: "other",
                    status: "archived",
                    source: `已删除画布：${project.title}`,
                    metadata: {
                        ...archivedAsset.metadata,
                        canvasId: project.id,
                        sourceNodeId: node.id,
                    },
                });
                assetChanged = true;
            }
        }

        if (assetChanged) {
            await flushAssetStorePersistence();
            if (activeRemoteUserId) {
                try {
                    await drainRemoteUserDataChanges();
                } catch (syncErr) {
                    scheduleRemoteUserDataSync();
                    console.warn("回收站素材云端同步警告:", syncErr);
                }
            }
        }
        if (deletionError) throw deletionError;
    });
}

/** Persist asset records without replaying unrelated pending canvas edits. */
export function saveRemoteAssetsNow() {
    const epoch = sessionEpoch;
    if (!activeRemoteUserId) throw new Error("云端同步会话尚未建立，当前素材已保留在本地");
    requireRemoteUserDataBaseline();
    return withRemoteUserDataSyncExclusive(async () => {
        requireRemoteUserDataBaseline();
        if (epoch !== sessionEpoch) throw new Error("账号已切换，已停止旧会话保存");
        await saveRemoteUserDataBatch(new Map<string, string>(), { projectId: [] });
    });
}

/** Explicitly save a selected local-only asset before submitting it for review. */
export function ensureAssetAvailableForRecommendation(assetId: string) {
    const epoch = sessionEpoch;
    if (!activeRemoteUserId) throw new Error("请先登录后再推荐素材");
    requireRemoteUserDataBaseline();
    return withRemoteUserDataSyncExclusive(async () => {
        requireRemoteUserDataBaseline();
        if (epoch !== sessionEpoch) throw new Error("账号已切换，请重新提交推荐");
        try {
            const { asset: remote } = await getRemoteAsset(assetId);
            if (epoch !== sessionEpoch) throw new Error("账号已切换，请重新提交推荐");
            if (remote.status === "archived") throw new Error("素材不存在或已移入回收站，请刷新后重试");
            return;
        } catch (error) {
            if (!(error instanceof ApiError) || error.status !== 404) throw error;
        }
        const asset = useAssetStore.getState().assets.find((item) => item.id === assetId);
        if (!asset || asset.status === "archived") throw new Error("素材不存在或已移入回收站，请刷新后重试");
        const prepared = await ensureRemoteResourceReferences(assetForRemoteSync(asset), new Map<string, string>());
        if (epoch !== sessionEpoch) throw new Error("账号已切换，请重新提交推荐");
        if (useAssetStore.getState().assets.find((item) => item.id === assetId) !== asset) throw new Error("素材正在更新，请稍后重新提交");
        // Check again in case another sync created the record during upload.
        try {
            await getRemoteAsset(assetId);
        } catch (error) {
            if (!(error instanceof ApiError) || error.status !== 404) throw error;
            await upsertRemoteAsset(prepared);
            if (epoch !== sessionEpoch) throw new Error("账号已切换，请重新提交推荐");
            acknowledgedAssets.set(assetId, asset);
            verifiedAssets.add(assetId);
        }
    });
}

export async function saveRemoteUserDataNow(input?: string | readonly string[]) {
    const key = `${sessionEpoch}:${getActiveUserScope()}:${input === undefined ? "all" : JSON.stringify(typeof input === "string" ? [input] : [...input].sort())}`;
    await waitForCanvasSync(syncSingleFlight(key, () => performRemoteUserDataSave(input)));
}

type CanvasSaveTarget = { confirmed: () => boolean; pendingMessage: string };

async function saveAndConfirmCanvas(projectId: string, matches: (project: CanvasProject) => boolean, message: string) {
    const epoch = sessionEpoch;
    const targetConfirmed = () => {
        const confirmed = acknowledgedProjects.get(projectId);
        return epoch === sessionEpoch && !!confirmed && verifiedProjects.has(projectId) && matches(confirmed);
    };
    // 同画布可能已有一轮保存正在收尾，必须在它之后检查本轮绑定。
    let pending: MissingLocalMediaError | undefined;
    try {
        await waitForCanvasSync(performRemoteUserDataSave(projectId, undefined, { confirmed: targetConfirmed, pendingMessage: message }));
    } catch (error) {
        // 其他节点缺失本地文件时，已保存部分仍有独立的服务端回执。画布整体仍显示未保存。
        if (!(error instanceof MissingLocalMediaError)) throw error;
        pending = error;
    }
    if (epoch !== sessionEpoch) throw new DOMException("账号已切换", "AbortError");
    if (!targetConfirmed()) {
        if (pending) throw pending;
        throw new CanvasSyncPendingError(message);
    }
}

export type TaskCanvasMutationPayload = {
    mutationId: string;
    baseRevision?: number;
    operations: CanvasOperation[];
    editProofs?: CanvasEditProof[];
    onAccepted?: (revision: number | undefined) => void;
    onReleased?: (uncertain?: boolean) => void;
};

/**
 * 生成接单时随任务提交目标节点的最小画布操作，由后端在接单事务内原子写入并绑定任务。
 * 只处理目标节点（及其批次根节点），不等待整张画布保存；其余修改交给后台同步。
 */
export async function prepareTaskCanvasMutations(projectId: string, targets: readonly { nodeId: string; clientOperationId: string }[]): Promise<Map<string, TaskCanvasMutationPayload>> {
    if (!activeRemoteUserId || remoteUserDataPhase !== "ready" || !targets.length) return new Map();
    if (remoteDeletedProjects.has(projectId)) throw new ApiError(deletedCanvasMessage, { status: 404, reason: "not_found" });
    if (targets.some((target) => !target.nodeId.trim() || !target.clientOperationId.trim())) throw new Error("缺少生成目标或提交标识");
    const epoch = sessionEpoch;
    const assertSession = () => {
        if (epoch !== sessionEpoch) throw new DOMException("账号已切换", "AbortError");
    };
    // 在第一次异步准备前占住本次接单的节点，其他编辑仍可走普通保存。
    const nodes = new Map(
        useCanvasStore
            .getState()
            .openProject(projectId)
            ?.nodes.map((node) => [node.id, node]),
    );
    const pending = pendingCanvasAdmissions.get(projectId) ?? new Map<string, CanvasAdmission>();
    const reserved = new Map<string, CanvasAdmission>();
    for (const { nodeId, clientOperationId } of targets) {
        const node = nodes.get(nodeId);
        if (!node || node.metadata?.taskClientOperationId !== clientOperationId) continue;
        const rootId = node.metadata.batchRootId;
        const admission: CanvasAdmission = { state: "submitting", node, root: rootId && rootId !== nodeId ? nodes.get(rootId) : undefined };
        pending.set(clientOperationId, admission);
        reserved.set(clientOperationId, admission);
    }
    if (pending.size) pendingCanvasAdmissions.set(projectId, pending);
    const release = (id: string, admission: CanvasAdmission, uncertain = false) => {
        if (pendingCanvasAdmissions.get(projectId)?.get(id) !== admission || admission.state !== "submitting") return;
        if (uncertain) admission.state = "uncertain";
        else pending.delete(id);
        if (!pending.size) pendingCanvasAdmissions.delete(projectId);
        scheduleRemoteUserDataSync(projectId);
    };
    let mutations: Map<string, TaskCanvasMutationPayload> | undefined;
    try {
        mutations = await buildTaskCanvasMutations(projectId, targets, reserved, assertSession);
        assertSession();
        for (const [id, admission] of reserved) {
            const mutation = mutations.get(id);
            if (!mutation) continue;
            mutation.onReleased = (uncertain) => release(id, admission, uncertain);
            mutation.onAccepted = (revision) => {
                if (pendingCanvasAdmissions.get(projectId)?.get(id) !== admission) return;
                if (!useCanvasStore.getState().openProject(projectId) || (revision !== undefined && Number(acknowledgedProjects.get(projectId)?.revision) >= revision)) {
                    release(id, admission);
                    return;
                }
                admission.state = "accepted";
                admission.revision = revision;
                scheduleRemoteUserDataSync(projectId);
            };
        }
        return mutations;
    } finally {
        for (const [id, admission] of reserved) {
            if (!mutations?.has(id)) release(id, admission);
        }
    }
}

async function buildTaskCanvasMutations(projectId: string, targets: readonly { nodeId: string; clientOperationId: string }[], reserved: Map<string, CanvasAdmission>, assertSession: () => void): Promise<Map<string, TaskCanvasMutationPayload>> {
    await waitForRemoteProjectLoads(projectId);
    assertSession();
    const store = useCanvasStore.getState();
    store.materializeDraft(projectId);
    let current = store.openProject(projectId);
    if (!current) return new Map();
    const base = acknowledgedProjects.get(projectId);
    if (unverifiedCache.has(projectId)) throw new CanvasSyncPendingError("画布缓存尚未核对，请同步后再生成");

    const collectRelevantNodes = (project: CanvasProject) => {
        const nodesById = new Map(project.nodes.map((node) => [node.id, node]));
        const selected = new Map<string, CanvasProject["nodes"][number]>();
        for (const target of targets) {
            const node = nodesById.get(target.nodeId);
            if (!node) continue;
            const rootId = node.metadata?.batchRootId;
            const root = rootId && rootId !== node.id ? nodesById.get(rootId) : undefined;
            if (root) selected.set(root.id, root);
            selected.set(node.id, node);
        }
        return [...selected.values()];
    };
    let relevantNodes = collectRelevantNodes(current);
    if (!relevantNodes.length) return new Map();
    if (relevantNodes.some((node) => (node.type === "image" || node.type === "video" || node.type === "audio") && Boolean(node.metadata?.content || node.metadata?.storageKey) && !node.metadata?.assetId)) {
        repairMissingCanvasAssets(new Set([projectId]), incrementalSession);
        current = useCanvasStore.getState().openProject(projectId);
        if (!current) return new Map();
        relevantNodes = collectRelevantNodes(current);
    }

    // 就地重生成时，目标节点自身引用的素材必须先在云端存在；空白占位节点没有素材，这一步不产生请求。
    const assetsById = new Map(useAssetStore.getState().assets.map((asset) => [asset.id, asset]));
    for (const assetId of collectAssetIds(relevantNodes)) {
        const asset = assetsById.get(assetId);
        if (!asset || remoteDeletedAssets.has(assetId) || sameEntitySnapshot(acknowledgedAssets.get(assetId), asset)) continue;
        await saveRemoteAssetNow(assetId);
        assertSession();
    }

    const preparedNodes = await ensureRemoteResourceReferences(relevantNodes, new Map<string, string>());
    assertSession();
    const preparedById = new Map(preparedNodes.map((node) => [node.id, node]));
    const baseNodesById = new Map((base?.nodes || []).map((node) => [node.id, node]));
    const baseConnectionIds = new Set((base?.connections || []).map((connection) => connection.id));
    const createCanvasOp = base ? undefined : buildCreateCanvasOperation(current);
    const drafts: Array<{ clientOperationId: string; operations: CanvasOperation[]; touched: Set<string> }> = [];
    const allTouched = new Set<string>();

    const appendNode = (node: CanvasProject["nodes"][number], operations: CanvasOperation[], included: Set<string>, touched: Set<string>) => {
        const previous = baseNodesById.get(node.id);
        if (!previous) {
            operations.push({ type: "create_node", node });
            included.add(node.id);
            touched.add(node.id);
            allTouched.add(node.id);
            return;
        }
        const diff = diffCanvasObject(previous as unknown as Record<string, unknown>, node as unknown as Record<string, unknown>);
        if (!Object.keys(diff.patch).length) return;
        fenceCanvasTaskPatch(diff, previous);
        operations.push({ type: "patch_node", id: node.id, patch: diff.patch, before: diff.previous });
        touched.add(node.id);
        allTouched.add(node.id);
    };

    for (const target of targets) {
        const node = preparedById.get(target.nodeId);
        if (!node) continue;
        const operations: CanvasOperation[] = createCanvasOp ? [createCanvasOp] : [];
        const included = new Set<string>(baseNodesById.keys());
        const touched = new Set<string>();
        const rootId = node.metadata?.batchRootId;
        const root = rootId && rootId !== node.id ? preparedById.get(rootId) : undefined;
        const admission = reserved.get(target.clientOperationId);
        if (admission) {
            admission.node = node;
            admission.root = root;
        }
        if (root) appendNode(root, operations, included, touched);
        appendNode(node, operations, included, touched);
        // 只带两端都已在云端或本批创建的新连线，其余连线由后台同步补齐。
        for (const connection of current.connections) {
            if (baseConnectionIds.has(connection.id)) continue;
            const touchesTarget = [connection.fromNodeId, connection.toNodeId].some((id) => id === node.id || id === root?.id);
            if (!touchesTarget || !included.has(connection.fromNodeId) || !included.has(connection.toNodeId)) continue;
            operations.push({ type: "create_connection", connection });
        }
        drafts.push({ clientOperationId: target.clientOperationId, operations, touched });
    }

    const leased = base ? canvasEditLeases.versions(projectId) : {};
    const leasedTouched = new Set([...allTouched].filter((id) => id in leased));
    const proofs = leasedTouched.size ? await collectCanvasEditProofs(projectId, leasedTouched, assertSession) : [];
    assertSession();
    const result = new Map<string, TaskCanvasMutationPayload>();
    for (const draft of drafts) {
        const editProofs = proofs.filter((proof) => draft.touched.has(proof.nodeId));
        result.set(draft.clientOperationId, {
            mutationId: newCanvasMutationId(),
            ...(base && Number.isSafeInteger(base.revision) ? { baseRevision: base.revision } : {}),
            operations: draft.operations,
            ...(editProofs.length ? { editProofs } : {}),
        });
    }
    return result;
}

export async function recheckCanvasSubmission(id: string, nodeId: string, operationId: string) {
    const epoch = sessionEpoch;
    return withRemoteUserDataSyncExclusive(async () => {
        if (epoch !== sessionEpoch || !hasRemoteUserDataSyncSession()) throw new CanvasSyncPendingError("画布同步会话尚未就绪");
        if (pendingCanvasMutations.has(id)) {
            scheduleRemoteUserDataSync(id);
            throw new CanvasSyncPendingError("画布仍有未确认的保存，请稍后重新核对");
        }
        const remote = await readCanvasForSync(id, getRemoteCanvasProject(id)).catch((error) => {
            if (error instanceof ApiError && error.status === 404 && !acknowledgedProjects.has(id) && !remoteDeletedProjects.has(id)) return undefined;
            throw error;
        });
        if (epoch !== sessionEpoch) throw new DOMException("账号已切换", "AbortError");
        const current = useCanvasStore
            .getState()
            .openProject(id)
            ?.nodes.find((item) => item.id === nodeId)?.metadata;
        if (current?.taskClientOperationId !== operationId || current.taskId) return false;
        const saved = remote?.project.nodes.find((item) => item.id === nodeId)?.metadata;
        if ((saved?.taskClientOperationId || saved?.taskId) && saved.taskClientOperationId !== operationId) throw new CanvasSyncPendingError("云端节点已切换任务，请先同步画布");
        if (!remote || !saved?.taskId) return false;
        await reconcileCanvasLocalEdits(id, undefined, remote.project);
        if (syncQueued) scheduleRemoteUserDataSync(id);
        return true;
    });
}

export async function prepareCanvasForGeneration(id: string, targets: readonly { nodeId: string; clientOperationId: string }[]) {
    if (!targets.length || targets.some((target) => !target.nodeId.trim() || !target.clientOperationId.trim())) throw new Error("缺少生成目标或提交标识");
    useCanvasStore.getState().materializeDraft(id);
    await saveAndConfirmCanvas(
        id,
        (project) => {
            const nodes = new Map(project.nodes.map((node) => [node.id, node]));
            return targets.every(({ nodeId, clientOperationId }) => {
                const node = nodes.get(nodeId);
                return node?.metadata?.serverDelivery === true && node.metadata.taskClientOperationId === clientOperationId && node.metadata.status === "loading";
            });
        },
        "云端尚未确认生成节点，本次生成未提交",
    );
}

// 上传与编辑器合成没有下一次模型回调，直接提交当前节点并核对服务端回执。
export async function saveCanvasNodeBindings(projectId: string, nodes: CanvasProject["nodes"], targets: CanvasProject["nodes"], connections?: CanvasProject["connections"]) {
    const store = useCanvasStore.getState();
    const matches = (items: CanvasProject["nodes"]) =>
        targets.length > 0 &&
        targets.every(({ id, type, metadata }) => {
            const node = items.find((item) => item.id === id);
            if (!metadata || !node?.metadata || type !== node.type || node.metadata.taskId !== metadata.taskId || node.metadata.taskClientOperationId !== metadata.taskClientOperationId) return false;
            if (type === "batch-table") return node.metadata.status === "success" && !!node.metadata.batchTable?.rows.length && !node.metadata.listGeneration;
            if (type === "drawing") return !!metadata.drawingDocument?.storageKey && node.metadata.drawingDocument?.storageKey === metadata.drawingDocument.storageKey && node.metadata.drawingRevision === metadata.drawingRevision;
            return !!metadata.assetId && node.metadata.assetId === metadata.assetId && node.metadata.storageKey === metadata.storageKey;
        });
    const project = store.openProject(projectId);
    if (!project || !matches(nodes)) throw new CanvasSyncPendingError("画布节点已变化，请查看最新画布");
    store.updateProject(projectId, { nodes: canvasPersistentNodes(nodes, project.nodes), ...(connections ? { connections } : {}) });
    store.materializeDraft(projectId);
    await saveAndConfirmCanvas(projectId, (remote) => matches(remote.nodes), "云端尚未确认画布内容");
}

export async function saveRecoveredCanvasMedia(projectId: string, taskId: string | undefined, kind: "image" | "video" | "audio", bindings: { nodeId: string; resourceId: string; assetId: string }[]) {
    await saveAndConfirmCanvas(
        projectId,
        (confirmed) =>
            bindings.length > 0 &&
            bindings.every(({ nodeId, resourceId, assetId }) => {
                const node = confirmed.nodes.find((item) => item.id === nodeId);
                return node?.type === kind && node.metadata?.status === "success" && node.metadata.taskId === taskId && node.metadata.assetId === assetId && resourceIdFromStorageKey(node.metadata.storageKey) === resourceId;
            }),
        "云端尚未确认生成结果已保存到画布，请检查同步状态",
    );
}

/** 关联项目时只确认当前素材，不复用可能携带过期状态的在途写请求。 */
export async function saveRemoteAssetNow(assetId: string) {
    await waitForCanvasSync(performRemoteUserDataSave([], assetId));
}

export async function prepareCanvasForCloudAction(id: string) {
    const epoch = sessionEpoch;
    try {
        useCanvasStore.getState().materializeDraft(id);
        await flushCanvasStorePersistence().catch((error) => {
            if (epoch !== sessionEpoch) throw error;
            reportCanvasStorageFailure(id, "cache", error);
        });
        if (epoch !== sessionEpoch) throw new DOMException("账号已切换", "AbortError");
        await saveRemoteUserDataNow(id);
    } catch (error) {
        // Callers retain their input without adding sync errors to task UI.
        throw new CanvasSyncPendingError(error instanceof Error ? error.message : undefined);
    }
}

async function performRemoteUserDataSave(input?: string | readonly string[], assetId?: string, target?: CanvasSaveTarget) {
    const projectId = input;
    const epoch = sessionEpoch;
    if (!activeRemoteUserId) throw new Error("云端同步会话尚未建立，当前内容已保留在本地");
    requireRemoteUserDataBaseline();
    await waitForRemoteProjectLoads(projectId);
    // Share serialization, not outcomes: a foreground save must run its own
    // selected canvas even when a background save of another canvas failed.
    const operation = withRemoteUserDataSyncExclusive(async () => {
        requireRemoteUserDataBaseline();
        if (epoch !== sessionEpoch) throw new Error("账号已切换，已停止旧会话保存");
        if (assetId) {
            await saveRemoteUserDataBatch(new Map(), { projectId, assetId });
            if (epoch !== sessionEpoch) throw new Error("账号已切换，已停止旧会话保存");
            const current = useAssetStore.getState().assets.find((asset) => asset.id === assetId);
            if (!current || !sameEntitySnapshot(acknowledgedAssets.get(assetId), current)) throw new Error("当前素材尚未确认同步，请稍后重试");
        } else await drainRemoteUserDataChanges({ projectId }, target);
    });
    syncPromise = operation;
    let syncFailed = false;
    let syncError: unknown;
    try {
        await operation;
        if (epoch === sessionEpoch) syncRetryAttempt = 0;
    } catch (error) {
        syncFailed = true;
        syncError = error;
    } finally {
        if (syncPromise === operation) {
            syncPromise = null;
            if (epoch === sessionEpoch && (autoSyncQueued || syncQueued)) scheduleRemoteUserDataSync();
        }
    }
    if (syncFailed) {
        if (epoch === sessionEpoch) scheduleRemoteUserDataRetry(syncError);
        throw syncError;
    }
}

function canvasOperationValueEqual(left: unknown, right: unknown) {
    return canonicalize(left) === canonicalize(right);
}

function diffCanvasObject(before: Record<string, unknown>, after: Record<string, unknown>, prefix = "") {
    const patch: Record<string, unknown> = {};
    const previous: Record<string, unknown> = {};
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const key of keys) {
        const path = prefix ? `${prefix}.${key}` : key;
        const hasBefore = Object.prototype.hasOwnProperty.call(before, key);
        const hasAfter = Object.prototype.hasOwnProperty.call(after, key);
        const oldValue = before[key];
        const newValue = after[key];
        if (oldValue === undefined && newValue === undefined) continue;
        if (hasBefore && hasAfter && oldValue && newValue && typeof oldValue === "object" && typeof newValue === "object" && !Array.isArray(oldValue) && !Array.isArray(newValue)) {
            const nested = diffCanvasObject(oldValue as Record<string, unknown>, newValue as Record<string, unknown>, path);
            Object.assign(patch, nested.patch);
            Object.assign(previous, nested.previous);
            continue;
        }
        // undefined 在对象 JSON 中会被丢弃，导致 before 或 patch 为空。
        // 服务端用 null 表示不存在/删除；缺省字段与 undefined 之间不需要发送修改。
        if (canvasOperationValueEqual(canvasOperationValue(oldValue), canvasOperationValue(newValue))) continue;
        previous[path] = canvasOperationValue(oldValue);
        patch[path] = canvasOperationValue(newValue);
    }
    return { patch, previous };
}

function canvasOperationValue(value: unknown) {
    return value === undefined ? null : value;
}

const CANVAS_OPERATION_FIELDS = ["title", "projectId", "chatSessions", "activeChatId", "starterMode", "appearance", "backgroundMode", "showImageInfo", "previsScenes", "timeline"] as const;
const mediaTaskFields = new Set(["status", "storageKey", "assetId", "errorDetails", "resourceReloadAvailable", "generationErrorCode", "failedPromptFingerprint", "generationEffectKeys", "serverDelivery", "retryOf", "attemptGroupId", "submissionFailed"]);

function fenceCanvasTaskPatch(diff: ReturnType<typeof diffCanvasObject>, previous: CanvasProject["nodes"][number]) {
    const { taskId, taskClientOperationId } = previous.metadata ?? {};
    const media = previous.type === "image" || previous.type === "video" || previous.type === "audio" || previous.metadata?.serverDelivery;
    const taskMutation = Object.keys(diff.patch).some((path) => {
        if (path === "metadata.taskUpdatedAt") return Boolean(diff.patch[path]);
        return path.startsWith("metadata.task") || (media && path.startsWith("metadata.") && mediaTaskFields.has(path.slice("metadata.".length)));
    });
    if (!taskMutation) return;
    // 同节点前后两次生成都可能处在 loading，迟到的成功、失败和提交中断都必须匹配原任务。
    if (taskId || taskClientOperationId || diff.patch["metadata.taskClientOperationId"]) {
        diff.previous["metadata.taskId"] = taskId ?? null;
        if (taskClientOperationId) diff.previous["metadata.taskClientOperationId"] = taskClientOperationId;
    }
}

function buildCreateCanvasOperation(next: CanvasProject): CanvasOperation {
    return {
        type: "create_canvas",
        id: next.id,
        folderId: next.initialFolderId,
        patch: {
            title: next.title,
            projectId: next.projectId,
            chatSessions: next.chatSessions,
            activeChatId: next.activeChatId,
            starterMode: next.starterMode,
            appearance: next.appearance,
            backgroundMode: next.backgroundMode,
            showImageInfo: next.showImageInfo,
            previsScenes: next.previsScenes,
            timeline: next.timeline,
        },
    };
}

export function buildCanvasOperations(base: CanvasProject | undefined, next: CanvasProject): CanvasOperation[] {
    const operations: CanvasOperation[] = [];
    if (!base) operations.push(buildCreateCanvasOperation(next));
    const baseNodes = new Map((base?.nodes || []).map((node) => [node.id, node]));
    const nextNodes = new Map(next.nodes.map((node) => [node.id, node]));
    for (const node of next.nodes) {
        const previous = baseNodes.get(node.id);
        if (!previous) {
            operations.push({ type: "create_node", node });
            continue;
        }
        const diff = diffCanvasObject(previous as unknown as Record<string, unknown>, node as unknown as Record<string, unknown>);
        if (Object.keys(diff.patch).length) {
            fenceCanvasTaskPatch(diff, previous);
            operations.push({ type: "patch_node", id: node.id, patch: diff.patch, before: diff.previous });
        }
    }
    for (const node of base?.nodes || []) {
        if (!nextNodes.has(node.id)) operations.push({ type: "remove_node", id: node.id, expected: node });
    }
    const baseConnections = new Map((base?.connections || []).map((connection) => [connection.id, connection]));
    const nextConnections = new Map(next.connections.map((connection) => [connection.id, connection]));
    for (const connection of next.connections) {
        const previous = baseConnections.get(connection.id);
        if (previous && !canvasOperationValueEqual(previous, connection)) {
            operations.push({ type: "update_connection", id: connection.id, connection, expected: previous });
        } else if (!previous) {
            operations.push({ type: "create_connection", connection });
        }
    }
    for (const connection of base?.connections || []) {
        if (!nextConnections.has(connection.id)) operations.push({ type: "remove_connection", id: connection.id, expected: connection });
    }
    // 新画布的字段已由 create_canvas.patch 写入；再追加 set_field(beforeValue=null)
    // 会在服务端看到刚创建的字段而判定冲突，所以只有已有基线时才生成字段操作。
    if (!base) return operations;
    for (const field of CANVAS_OPERATION_FIELDS) {
        // 服务端用 "" 或缺省表示空值，本地可能是 undefined、null 或空数组；语义相同时不生成写操作。
        if ((field === "projectId" || field === "activeChatId" || field === "starterMode") && !base[field] && !next[field]) continue;
        if ((field === "previsScenes" || field === "chatSessions") && (!base[field] || base[field]?.length === 0) && (!next[field] || next[field]?.length === 0)) continue;
        const previousValue = canvasOperationValue(base[field]);
        const nextValue = canvasOperationValue(next[field]);
        if (!canvasOperationValueEqual(previousValue, nextValue)) {
            operations.push({ type: "set_field", field, value: nextValue, beforeValue: previousValue });
        }
    }
    return operations;
}

class CanvasMutationRejectedError extends Error {
    constructor(
        readonly rejection: ApiError,
        readonly entry: PendingCanvasMutation,
    ) {
        super(rejection.message);
    }
}

async function submitPendingCanvasMutation(entry: PendingCanvasMutation) {
    try {
        return await submitCanvasMutation(entry);
    } catch (error) {
        if (error instanceof ApiError && (canReconcileCanvasRejection(error) || requiresCanvasCorrection(error))) throw new CanvasMutationRejectedError(error, pendingCanvasMutations.get(entry.projectId) ?? entry);
        throw error;
    }
}

async function submitCanvasMutation(entry: PendingCanvasMutation) {
    const epoch = sessionEpoch;
    const scope = getActiveUserScope();
    const assertSession = () => {
        if (epoch !== sessionEpoch || scope !== getActiveUserScope()) throw new Error("账号已切换，已停止旧会话保存");
    };
    return submitCanvasMutationBatches(entry, {
        persist: async () => {
            try {
                await persistPendingCanvasMutationJournal(entry.projectId);
            } catch (error) {
                assertSession();
                // 分批后才能判断是否为单次原子写入。保留原请求直到回读确认，不能跳过冲突重建或跨批次检查点。
                if (entry.remainingOperations !== undefined || pendingCanvasMutations.get(entry.projectId) !== entry) throw error;
                if (!entry.baseline && entry.request.operations[0]?.type !== "create_canvas") throw error;
                reportCanvasStorageFailure(entry.projectId, "journal", error);
            }
        },
        assertSession,
        newId: newCanvasMutationId,
        send: async (request) => {
            try {
                return await applyCanvasOperationsReplayingConcurrentWrites(entry.projectId, request, assertSession);
            } catch (error) {
                assertSession();
                // Only an explicit rejection permits a new request ID/body.
                if (!(error instanceof ApiError) || error.status !== 409 || error.reason !== "canvas_field_conflict") throw error;
                const candidate = repairPendingCanvasMutationRequest(request, entry.baseline, entry.prepared);
                const baseRepaired = candidate !== request ? candidate : undefined;
                const repaired = repairLegacyTaskIdFence(baseRepaired ?? request, entry.baseline, entry.prepared) ?? baseRepaired;
                const fenced = fenceRejectedTaskTimestampMutation(repaired ?? request, entry.baseline, entry.prepared) ?? repaired;
                if (!fenced) throw error;
                entry.request = { ...fenced, mutationId: newCanvasMutationId() };
                try {
                    await persistPendingCanvasMutationJournal(entry.projectId);
                } catch (storageError) {
                    if (epoch === sessionEpoch && pendingCanvasMutations.get(entry.projectId) === entry) entry.request = request;
                    throw storageError;
                }
                assertSession();
                return applyCanvasOperationsReplayingConcurrentWrites(entry.projectId, entry.request, assertSession);
            }
        },
    });
}

const CANVAS_CONCURRENT_WRITE_REPLAY_DELAYS_MS = [250, 600, 1200];

// 仅在直接读取、写入画布或申请编辑权时使用，不能把素材缺失当成删除。
function canvasNotFound(error: unknown) {
    return error instanceof ApiError && error.status === 404 && error.reason === "not_found";
}

export function readCanvasSyncStatus(id: string, signal: AbortSignal) {
    return readCanvasForSync(id, getCanvasSyncStatus(id, signal), { signal });
}

async function readCanvasForSync<T>(id: string, request: Promise<T>, options?: { signal?: AbortSignal; submitted?: boolean }) {
    const epoch = sessionEpoch;
    const scope = getActiveUserScope();
    const result = await request.catch((error) => {
        if (epoch !== sessionEpoch || scope !== getActiveUserScope()) throw new Error("账号已切换");
        // 新建草稿可能尚未提交。只有已经确认存在过的画布才能据此判定为远端删除。
        if (!options?.signal?.aborted && canvasNotFound(error) && (options?.submitted || acknowledgedProjects.has(id) || (useCanvasStore.getState().openProject(id)?.revision ?? 0) > 0)) markRemoteCanvasDeleted(id);
        throw error;
    });
    if (epoch !== sessionEpoch || scope !== getActiveUserScope()) throw new Error("账号已切换");
    return result;
}

async function collectCanvasEditProofs(projectId: string, ids: ReadonlySet<string>, assertSession: () => void, previous?: CanvasEditProof[]) {
    try {
        return await canvasEditLeases.proofs(projectId, ids, previous);
    } catch (error) {
        if (canvasNotFound(error)) {
            assertSession();
            markRemoteCanvasDeleted(projectId);
        }
        throw error;
    }
}

// canvas_concurrent_write 表示事务已回滚、写入身份未被占用：按原 mutationId 和原请求体短暂重放，
// 不重建基线，也不把这种瞬时并发上报成画布冲突。
async function applyCanvasOperationsReplayingConcurrentWrites(projectId: string, request: CanvasOperationsRequest, assertSession: () => void) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await applyRemoteCanvasOperations(projectId, request);
        } catch (error) {
            if (canvasNotFound(error) && request.operations[0]?.type !== "create_canvas") {
                assertSession();
                markRemoteCanvasDeleted(projectId);
                throw error;
            }
            if (!(error instanceof ApiError) || error.reason !== "canvas_concurrent_write" || attempt >= CANVAS_CONCURRENT_WRITE_REPLAY_DELAYS_MS.length) throw error;
            await new Promise((resolve) => setTimeout(resolve, CANVAS_CONCURRENT_WRITE_REPLAY_DELAYS_MS[attempt]));
            assertSession();
        }
    }
}

async function drainRemoteUserDataChanges(options: { projectId?: string | readonly string[] } = {}, target?: CanvasSaveTarget) {
    const uploaded = new Map<string, string>();
    let reconciliationPassAvailable = true;
    // A continuously edited canvas must yield the shared writer to other work.
    for (let pass = 0; pass < 2; pass++) {
        syncQueued = false;
        const reconciled = await saveRemoteUserDataBatch(uploaded, options);
        if (!syncQueued) return;
        // 本次目标已获云端确认，后续编辑仍需自动保存，不能阻塞已确认节点的提交。
        if (target?.confirmed()) {
            autoSyncQueued = true;
            return;
        }
        // Rebuilding a rejected journal is preparation, not a completed save.
        // Allow it one extra pass so edits during that preparation can finish,
        // while repeated rejection/continuous input still yields the writer.
        if (reconciled && reconciliationPassAvailable) {
            reconciliationPassAvailable = false;
            pass--;
        }
    }
    autoSyncQueued = true;
    throw new CanvasSyncPendingError(target?.pendingMessage ?? "新修改已保留，后台继续保存");
}

// Only a definitive rejection may discard a journal; unknown network outcomes
// must keep their mutation ID for receipt replay. canvas_mutation_id_reused
// means the ID already has a receipt for another body: replaying can never
// succeed, while a three-way rebase from the journal baseline applies the
// committed part only once.
function canReconcileCanvasRejection(error: unknown) {
    return error instanceof ApiError && [400, 409].includes(error.status || 0) && ["canvas_field_conflict", "canvas_object_missing", "canvas_edit_lease_conflict", "canvas_media_assets_pending", "canvas_mutation_id_reused"].includes(error.reason || "");
}

// 这些写入已经被服务端明确拒绝。等待用户修正草稿，不能让旧请求挡住随后的删除或替换。
function requiresCanvasCorrection(error: ApiError) {
    return (error.status === 400 && error.reason === "invalid_argument") || (error.status === 413 && error.reason === "payload_too_large") || (error.status === 409 && error.reason === "canvas_history_resources_missing");
}

async function preserveSyncRecovery(identity: string, value: object) {
    const scope = getActiveUserScope();
    const key = `yingce:canvas-recovery:${identity}:${newCanvasMutationId()}`;
    rememberSyncRecovery(scope, key, value);
    const write = Promise.resolve().then(() => localForageStorageForScope(scope).setItem(key, JSON.stringify({ ...value, savedAt: new Date().toISOString() })));
    try {
        await waitForCanvasSync(write, 2_000);
    } catch {
        // The copy remains exportable in memory when IndexedDB is full/unavailable.
    }
}

async function reconcileCanvasLocalEdits(id: string, context?: { rejected: PendingCanvasMutation; retry?: { failedAssets: Map<string, unknown>; uploaded: Map<string, string> } }, snapshot?: CanvasProject) {
    const { rejected, retry } = context ?? {};
    const epoch = sessionEpoch;
    const scope = getActiveUserScope();
    const ensureSession = () => {
        if (epoch !== sessionEpoch || scope !== getActiveUserScope()) throw new Error("账号已切换，已停止画布恢复");
    };
    useSyncProgressStore.getState().setProjectProgress(id, { phase: "saving", errorKind: undefined, message: "正在对齐云端画布" });
    let incoming = snapshot;
    if (!incoming) {
        try {
            incoming = (await readCanvasForSync(id, getRemoteCanvasProject(id), { submitted: Boolean(rejected?.request.baseRevision) })).project;
        } catch (error) {
            ensureSession();
            if (remoteDeletedProjects.has(id)) throw error;
            // 首次接单未返回回执，且云端明确没有这张新画布，才允许普通保存接管草稿。
            const admissions = pendingCanvasAdmissions.get(id);
            const uncertainCreation = !rejected && !acknowledgedProjects.has(id) && admissions?.size && [...admissions.values()].every((item) => item.state === "uncertain");
            if (!uncertainCreation || !(error instanceof ApiError) || error.status !== 404) throw error;
            pendingCanvasAdmissions.delete(id);
            syncQueued = true;
            return;
        }
    }
    const remote = await restoreRemoteTextNodeContents(incoming);
    ensureSession();
    await loadReferencedAssets(collectCanvasLoadAssetIds(remote));
    const hash = await canvasContentHash(remote);
    ensureSession();
    const local = useCanvasStore.getState().openProject(id);
    if (!local) throw new Error("画布已关闭");
    const baseline = admissionMergeBase(rejected?.baseline ?? acknowledgedProjects.get(id), remote);
    const projection = !baseline && unverifiedCache.has(id) ? await recoverUnverifiedCache(local, remote, hash) : mergeLiveCanvas(baseline, remote, local);
    ensureSession();
    if (useCanvasStore.getState().openProject(id) !== local) throw new CanvasSyncPendingError("画布仍在更新，正在同步最新编辑");
    let project = { ...projection, remoteContentHash: hash };
    const acknowledged = { ...remote, remoteContentHash: hash };
    // A known rollback permits a replacement, but never an empty journal gap:
    // persist its new baseline and payload before projecting the merged cache.
    // Reload can then distinguish remote fields from actual local edits.
    if (retry && rejected) {
        const editVersions = canvasEditLeases.versions(id);
        const snapshot = await prepareCanvasSnapshot(local, baseline, retry.failedAssets, retry.uploaded);
        ensureSession();
        const localPrepared = snapshot.localSnapshot === local ? project : { ...rebaseCanvasLocalEdits(baseline, remote, snapshot.localSnapshot), remoteContentHash: hash };
        const prepared = { ...rebaseCanvasLocalEdits(baseline, remote, snapshot.prepared), remoteContentHash: hash };
        const replacement: PendingCanvasMutation = {
            projectId: id,
            request: { mutationId: newCanvasMutationId(), baseRevision: remote.revision, operations: buildCanvasOperations(acknowledged, prepared) },
            baseline: acknowledged,
            prepared,
            localPrepared,
            rebaseSource: snapshot.localSnapshot,
            editVersions: Object.fromEntries(Object.entries(editVersions).filter(([nodeId]) => !snapshot.deferred.has(nodeId))),
            editSession: canvasEditLeases.session(),
            createdAt: new Date().toISOString(),
        };
        pendingCanvasMutations.set(id, replacement);
        try {
            // 同一作品已由服务器交付且合并后没有写操作时，没有新请求需要持久化。
            if (replacement.request.operations.length) await persistPendingCanvasMutationJournal(id);
        } catch (error) {
            ensureSession();
            // 旧请求明确回滚。单次原子操作可以保留在内存中继续提交，跨批次仍需逐次持久化检查点。
            if (!isCanvasStorageWriteError(error) || replacement.request.operations.length > canvasMutationBatchLimit) {
                pendingCanvasMutations.set(id, rejected);
                throw error;
            }
            reportCanvasStorageFailure(id, "journal", error);
        }
        ensureSession();
        const latest = useCanvasStore.getState().openProject(id);
        if (!latest) throw new Error("画布已关闭");
        if (latest !== local) project = { ...rebaseCanvasLocalEdits(local, project, latest), remoteContentHash: hash };
    }
    for (const listener of agentCanvasListeners) listener(project, local, "sync");
    useCanvasStore.setState((state) => ({ projects: state.projects.map((item) => (item.id === id ? project : item)) }));
    acknowledgedProjects.set(id, acknowledged);
    await cacheConfirmedCanvas(id, epoch);
    ensureSession();
    verifiedProjects.add(id);
    unbasedProjects.delete(id);
    unverifiedCache.delete(id);
    const latest = useCanvasStore.getState().openProject(id);
    const pending = pendingCanvasMutations.has(id) || Boolean(latest && !sameCanvasContent(remote, latest));
    useSyncProgressStore.getState().setProjectProgress(id, { phase: pending ? "pending" : "done", pendingChanges: pending ? 1 : 0, errorKind: undefined, cloudRevision: remote.revision, message: pending ? "正在保存画布修改" : "已保存到云端" });
    if (pending) syncQueued = true;
    return { project, local };
}

async function libraryAssetNeedsWrite(payload: Asset, baseUpdatedAt?: string) {
    let remote: Asset;
    try {
        remote = (await getRemoteAsset(payload.id)).asset;
    } catch (error) {
        if (error instanceof ApiError && error.status === 404 && !baseUpdatedAt) return true;
        throw error;
    }
    // 写入成功但回执丢失时，按上传后的内容确认，不能把未确认的编辑当成新素材覆盖远端。
    if (canonicalize(parseAssetRecordList([remote])[0]) === canonicalize(payload)) return false;
    if (baseUpdatedAt && Date.parse(remote.updatedAt) === Date.parse(baseUpdatedAt)) return true;
    throw Object.assign(new Error("云端素材已变化，已保留本地修改，请核对后再保存"), { permanent: true });
}

async function syncRemoteAssetBatch(dirtyAssets: Asset[], uploaded: Map<string, string>, recovered: ReadonlyMap<string, Asset>) {
    const epoch = sessionEpoch;
    const requireCurrentSession = () => {
        if (epoch !== sessionEpoch) throw new Error("账号已切换，已停止旧会话保存");
    };
    const adoptedAssetIds = new Set<string>();
    const mergedAssets = new Map<string, Asset>();
    for (const source of dirtyAssets) {
        if (source.pendingLibraryUpload || remoteDeletedAssets.has(source.id)) continue;
        const baseline = acknowledgedAssets.get(source.id);
        if (!baseline) {
            const remote = recovered.get(source.id);
            if (!remote) continue;
            // 空缓存重建后也可能已有用户编辑；用实际生成默认值三方合并，不能整笔覆盖。
            const current = useAssetStore.getState().assets.find((asset) => asset.id === source.id);
            if (!sameEntitySnapshot(current, source)) throw new Error("素材仍在编辑，请重新同步");
            const [asset] = parseAssetRecordList([remote]);
            const defaults = getGenerationAssetDefaults(source.id);
            let merged: Asset;
            let edited: boolean;
            try {
                const contextKeys = ["clientContext", "conversationId", "messageId", "batchIndex"];
                // 创建/更新时间是各端记账信息，不属于用户编辑的字段。
                const content = (value: Asset): Asset => {
                    let result = { ...value, createdAt: asset.createdAt, updatedAt: asset.updatedAt };
                    if (!defaults) return result;
                    // 客户端上下文不是素材编辑；保留 projectIds 等业务元数据参与合并。
                    const metadata = { ...result.metadata };
                    for (const key of contextKeys) delete metadata[key];
                    result = { ...result, metadata };
                    if (result.kind === "image" || result.kind === "video" || result.kind === "audio") {
                        const resourceId = resourceIdFromStorageKey(result.data.storageKey);
                        if (resourceId) {
                            // 同一不可变资源的授权/缓存 URL 不代表编辑；独立封面仍参与比较。
                            const url = resourceFileUrl(resourceId);
                            const displayUrl = result.kind === "image" ? result.data.dataUrl : result.data.url;
                            const coverUrl = result.coverUrl === displayUrl ? (result.kind === "image" ? url : "") : result.coverUrl;
                            result =
                                result.kind === "image"
                                    ? { ...result, coverUrl, data: { ...result.data, dataUrl: url } }
                                    : result.kind === "video"
                                      ? { ...result, coverUrl, data: { ...result.data, url } }
                                      : { ...result, coverUrl, data: { ...result.data, url } };
                        }
                    }
                    return result;
                };
                // 无法证明生成默认值时保持保守；刷新后的旧缓存不能充当编辑基线。
                const remoteContent = content(asset);
                const mergedContent = mergeThreeWayValue(content(source), defaults ? content(defaults) : undefined, remoteContent) as Asset;
                edited = canonicalize(remoteContent) !== canonicalize(mergedContent);
                // 投影只用于判断编辑；未改字段保留远端原值，改动字段取本机真实 payload。
                const applyEdits = (stored: unknown, local: unknown, before: unknown, after: unknown): unknown => {
                    if (canonicalize(before) === canonicalize(after)) return stored;
                    if (before && after && typeof before === "object" && typeof after === "object" && !Array.isArray(before) && !Array.isArray(after)) {
                        const result = { ...(stored as Record<string, unknown>) };
                        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
                            const value = applyEdits(result[key], (local as Record<string, unknown>)?.[key], (before as Record<string, unknown>)[key], (after as Record<string, unknown>)[key]);
                            if (value === undefined) delete result[key];
                            else result[key] = value;
                        }
                        return result;
                    }
                    return local;
                };
                merged = applyEdits(asset, source, remoteContent, mergedContent) as Asset;
                if (defaults) {
                    const metadata = { ...merged.metadata };
                    for (const key of contextKeys) {
                        if (metadata[key] === undefined && source.metadata?.[key] !== undefined) metadata[key] = source.metadata[key];
                    }
                    merged = { ...merged, metadata };
                }
            } catch {
                throw assetRemoteVersionConflict();
            }
            acknowledgedAssets.set(source.id, edited ? asset : merged);
            verifiedAssets.add(source.id);
            if (!edited) adoptedAssetIds.add(source.id);
            else {
                merged = { ...merged, updatedAt: source.updatedAt };
                mergedAssets.set(source.id, merged);
            }
            useAssetStore.setState((state) => ({ assets: state.assets.map((item) => (item.id === source.id ? merged : item)) }));
        }
    }

    if (incrementalSession) {
        for (const source of dirtyAssets) {
            if (source.pendingLibraryUpload || remoteDeletedAssets.has(source.id)) continue;
            const baseline = acknowledgedAssets.get(source.id);
            if (!baseline || verifiedAssets.has(source.id)) continue;
            const { asset } = await getRemoteAsset(source.id);
            requireCurrentSession();
            if (Date.parse(asset.updatedAt) !== Date.parse(baseline.updatedAt)) throw assetRemoteVersionConflict();
            verifiedAssets.add(source.id);
        }
    }

    // 转换后的 resource: 引用只属于发往服务端的 payload，不能反写整份实时 store。
    // 已确认快照记录的是本次上传所依据的本地实体；上传期间的新编辑会在下一轮继续提交。
    // 素材先于画布提交。这样画布中的 resource: 引用一旦成为远端事实，
    // 对应 Asset 已经存在，刷新或换设备不会出现只占容量、不见素材的窗口。
    for (const dirty of dirtyAssets) {
        if (adoptedAssetIds.has(dirty.id) || remoteDeletedAssets.has(dirty.id)) continue;
        const source = mergedAssets.get(dirty.id) ?? dirty;
        const remotePayload = await ensureRemoteResourceReferences(assetForRemoteSync(source), uploaded);
        const promotedKey = source.metadata?.source === "canvas-upload" && typeof source.metadata.resourceKey === "string" ? uploaded.get(source.metadata.resourceKey) : undefined;
        if (source.kind === "image" && remotePayload.kind === "image" && source.coverUrl === source.data.dataUrl) remotePayload.coverUrl = remotePayload.data.dataUrl;
        requireCurrentSession();
        const needsWrite = !source.pendingLibraryUpload || (await libraryAssetNeedsWrite(remotePayload, source.pendingLibraryBaseUpdatedAt));
        requireCurrentSession();
        if (needsWrite) {
            await upsertRemoteAsset(remotePayload);
            requireCurrentSession();
        }
        if (source.pendingLibraryUpload) {
            const confirmed = { ...source };
            delete confirmed.pendingLibraryUpload;
            delete confirmed.pendingLibraryBaseUpdatedAt;
            acknowledgedAssets.set(source.id, confirmed);
            useAssetStore.setState((state) => ({
                assets: state.assets.map((item) => {
                    if (item === source) return confirmed;
                    if (item.id === source.id && item.pendingLibraryUpload) return { ...item, pendingLibraryBaseUpdatedAt: source.updatedAt };
                    return item;
                }),
            }));
        } else if (promotedKey && remotePayload.metadata?.resourceKey === promotedKey) {
            // 仅更新仍是本次快照的素材，上传期间的编辑交给下一轮处理。
            acknowledgedAssets.set(source.id, remotePayload);
            useAssetStore.setState((state) => ({ assets: state.assets.map((item) => (item === source ? remotePayload : item)) }));
        } else {
            acknowledgedAssets.set(source.id, source);
        }
        verifiedAssets.add(source.id);
    }
}

// 接单和上传都只暂缓对应节点及连线，旧节点保留云端版本，其余编辑可独立保存。
async function prepareCanvasSnapshot(source: CanvasProject, base: CanvasProject | undefined, failedAssets: Map<string, unknown>, uploaded: Map<string, string>, onUploaded?: () => void) {
    const missingKeys = new Set<string>();
    const missingIds = new Set<string>();
    for (const id of collectAssetIds(source)) {
        const failure = failedAssets.get(id);
        if (failure instanceof MissingLocalMediaError) {
            missingIds.add(id);
            missingKeys.add(failure.storageKey);
        } else if (failure !== undefined) throw failure;
    }
    const deferred = new Set(source.nodes.filter(awaitingCanvasUploadAsset).map((node) => node.id));
    const admissions = pendingCanvasAdmissions.get(source.id);
    let submitting = false;
    if (admissions) {
        for (const node of source.nodes) {
            const operationId = node.metadata?.taskClientOperationId;
            const admission = operationId && admissions.get(operationId);
            if (!admission || admission.state !== "submitting" || admission.node.id !== node.id) continue;
            submitting = true;
            deferred.add(node.id);
            if (admission.root) deferred.add(admission.root.id);
        }
    }
    let localSnapshot = source;
    let warning: MissingLocalMediaError | undefined;
    for (;;) {
        if (deferred.size || missingKeys.size) {
            const { nodes, connections, ...fields } = source;
            if (missingKeys.size) {
                const affected = (item: unknown) => [...collectAssetIds(item)].some((id) => missingIds.has(id)) || collectLocalMediaKeys(item).some((key) => missingKeys.has(key));
                const blocked = nodes.filter(affected);
                for (const node of blocked) deferred.add(node.id);
                warning = new MissingLocalMediaError([...missingKeys][0]!, blocked.map((node) => node.title).filter(Boolean));
                if (!blocked.length || affected(fields)) throw warning;
            }
            const previous = new Map(base?.nodes.map((node) => [node.id, node]));
            const safeNodes = nodes.flatMap<CanvasProject["nodes"][number]>((node) => {
                if (!deferred.has(node.id)) return node;
                const existing = previous.get(node.id);
                if (existing) return existing;
                if (!node.metadata?.fileUploadId || !awaitingCanvasUploadAsset(node)) return [];
                // create_node 只能追加。新上传先用原上传标识保留顺序，回执确认前不提交资源引用。
                const { fileUploadId, originalFileName } = node.metadata;
                return { ...node, metadata: { fileUpload: "uploading", fileUploadId, originalFileName } };
            });
            const available = new Set(safeNodes.map((node) => node.id));
            if (safeNodes.some((node) => node.parentId && !available.has(node.parentId))) throw warning ?? new CanvasSyncPendingError("正在等待上传节点完成绑定");
            const touchesDeferred = (edge: CanvasProject["connections"][number]) => deferred.has(edge.fromNodeId) || deferred.has(edge.toNodeId);
            const deferredEdges = new Set([...connections, ...(base?.connections || [])].filter(touchesDeferred).map((edge) => edge.id));
            const safeConnections = connections.filter((edge) => !deferredEdges.has(edge.id));
            for (const edge of base?.connections || []) {
                if (deferredEdges.has(edge.id) && available.has(edge.fromNodeId) && available.has(edge.toNodeId)) safeConnections.push(edge);
            }
            localSnapshot = { ...fields, nodes: safeNodes, connections: safeConnections };
        }
        try {
            // 占位节点不含资源引用。旧节点已在云端，不能让历史失效的本机键阻塞本次上传。
            const toUpload = deferred.size ? { ...localSnapshot, nodes: localSnapshot.nodes.filter((node) => !deferred.has(node.id)) } : localSnapshot;
            const prepared = await ensureRemoteResourceReferences(toUpload, uploaded, onUploaded);
            if (deferred.size) {
                const converted = new Map(prepared.nodes.map((node) => [node.id, node]));
                prepared.nodes = localSnapshot.nodes.map((node) => (deferred.has(node.id) ? node : converted.get(node.id)!));
            }
            // 绑定与清理上传标识同一次提交。localSnapshot 仍带标识，只有收到回执后才投影到本机。
            prepared.nodes = prepared.nodes.map((node) => {
                const meta = node.metadata;
                if (!meta?.fileUploadBindingPending || meta.fileUpload || !meta.assetId || !resourceIdFromStorageKey(meta.storageKey) || deferred.has(node.id)) return node;
                const metadata = { ...meta };
                delete metadata.fileUploadId;
                delete metadata.fileUploadBindingPending;
                return { ...node, metadata };
            });
            return { prepared: retainDeliveredCanvasMedia(base, prepared), localSnapshot, deferred, submitting, warning };
        } catch (error) {
            // 节点内的历史版本也可能只有 storageKey，没有独立的素材记录。
            if (!(error instanceof MissingLocalMediaError) || missingKeys.has(error.storageKey)) throw error;
            missingKeys.add(error.storageKey);
        }
    }
}

function markRemoteCanvasDeleted(id: string) {
    remoteDeletedProjects.add(id);
    useSyncProgressStore.getState().setProjectProgress(id, { phase: "error", errorKind: "conflict", pendingChanges: 1, leaseWait: undefined, message: deletedCanvasMessage });
}

function canvasSyncFailureMessage(error: unknown) {
    if (error instanceof MissingLocalMediaError) return error.message;
    if (error instanceof ApiError && error.status === undefined && error.retryable) {
        const code = (error.cause as { code?: string } | undefined)?.code;
        return code === "ECONNABORTED" || code === "ETIMEDOUT" ? "云端保存超时，将自动重试" : "无法连接云端，网络恢复后将自动同步";
    }
    return error instanceof Error ? `画布同步失败：${error.message}` : "画布同步失败";
}

async function saveRemoteUserDataBatch(uploaded: Map<string, string>, options: { projectId?: string | readonly string[]; assetId?: string } = {}) {
    const epoch = sessionEpoch;
    const requireCurrentSession = () => {
        if (epoch !== sessionEpoch) throw new Error("账号已切换，已停止旧会话保存");
    };
    // 中央兜底：任何调用方只要把持久媒体写进画布，提交前都会先补齐素材记录与 assetId。
    // 页面级入口会及时登记工作素材；这里负责阻止遗漏入口形成远端幽灵资源。
    const projectsBeforeRepair = useCanvasStore.getState().projects;
    const selectedProjectIds = options.projectId === undefined ? undefined : new Set(typeof options.projectId === "string" ? [options.projectId] : options.projectId);
    if (selectedProjectIds && [...selectedProjectIds].some((id) => remoteDeletedProjects.has(id))) throw new ApiError(deletedCanvasMessage, { status: 404, reason: "not_found" });
    const syncProjectIds = selectedProjectIds === undefined ? undefined : new Set([...selectedProjectIds].filter((id) => projectsBeforeRepair.some((project) => project.id === id)));
    const changedProjectIds = new Set(
        projectsBeforeRepair
            .filter((project) => {
                if (remoteDeletedProjects.has(project.id) || unverifiedCache.has(project.id) || (syncProjectIds && !syncProjectIds.has(project.id))) return false;
                return pendingCanvasMutations.has(project.id) || !sameCanvasContent(acknowledgedProjects.get(project.id), project);
            })
            .map((project) => project.id),
    );
    repairMissingCanvasAssets(changedProjectIds, incrementalSession);
    const currentProjects = useCanvasStore.getState().projects;
    const currentAssets = useAssetStore.getState().assets;
    const dirtyProjects = [];
    for (const source of currentProjects) {
        if (remoteDeletedProjects.has(source.id) || (selectedProjectIds && !selectedProjectIds.has(source.id))) continue;
        const base = acknowledgedProjects.get(source.id);
        if (!pendingCanvasMutations.has(source.id) && !pendingCanvasAdmissions.has(source.id) && base && sameCanvasContent(base, source)) {
            rejectedCanvasDrafts.delete(source.id);
            // 撤销或移除缺失的本地节点后，草稿可能正好回到已确认版本，无需再发空操作。
            const progress = useSyncProgressStore.getState();
            const current = progress.syncingProjects[source.id];
            if (current?.phase === "pending") {
                progress.setProjectProgress(source.id, { phase: "done", total: 0, completed: 0, pendingChanges: 0, errorKind: undefined, leaseWait: undefined, cloudRevision: base.revision, message: "已保存到云端" });
            }
            continue;
        }
        dirtyProjects.push({ source, editVersions: canvasEditLeases.versions(source.id) });
    }
    const canvasAssetIds = selectedProjectIds?.size ? new Set(currentProjects.filter((project) => selectedProjectIds.has(project.id)).flatMap((project) => [...collectAssetIds(project)])) : undefined;
    const dirtyAssets = currentAssets.filter((asset) => {
        if (remoteDeletedAssets.has(asset.id)) return false;
        if (options.assetId && asset.id !== options.assetId) return false;
        if (sameEntitySnapshot(acknowledgedAssets.get(asset.id), asset)) return false;
        if (!canvasAssetIds || canvasAssetIds.has(asset.id)) return true;
        const { canvasId, nodeId } = asset.metadata ?? {};
        if (typeof canvasId !== "string" || !selectedProjectIds?.has(canvasId)) return false;
        // 仅按来源关联的素材随现存节点保存，节点已移除后仍由素材自己的写路径处理。
        return !nodeId || currentProjects.some((project) => project.id === canvasId && project.nodes.some((node) => node.id === nodeId));
    });
    if (!dirtyProjects.length && !dirtyAssets.length) return;

    let reconciled = false;
    const assetSyncEpoch = sessionEpoch;
    const failedAssets = new Map<string, unknown>();
    // 首次提交可跳过探测。断网重开或丢回执后按批核对，只有查询成功且未命中的才视作待创建。
    const unconfirmed = dirtyAssets.filter((asset) => !asset.pendingLibraryUpload && !acknowledgedAssets.has(asset.id) && !consumeFreshAsset(asset)).map((asset) => asset.id);
    const recovered = new Map<string, Asset>();
    if (unconfirmed.length) {
        for (const asset of await readRemoteAssetBatches(unconfirmed, { failedAssets })) recovered.set(asset.id, asset);
        requireCurrentSession();
    }
    // 素材之间互不依赖，受控并发同步；整批仍在同一写入通道内，失败按素材收集。
    let nextAsset = 0;
    const syncNextAsset = async () => {
        while (nextAsset < dirtyAssets.length) {
            const asset = dirtyAssets[nextAsset++]!;
            if (failedAssets.has(asset.id)) continue;
            try {
                await syncRemoteAssetBatch([asset], uploaded, recovered);
            } catch (error) {
                requireCurrentSession();
                if (error instanceof AssetSyncConflictError) {
                    try {
                        const { asset: remote } = await getRemoteAsset(asset.id);
                        requireCurrentSession();
                        const current = useAssetStore.getState().assets.find((item) => item.id === asset.id);
                        if (current) await preserveSyncRecovery(`asset:${asset.id}`, { asset: current });
                        requireCurrentSession();
                        if (useAssetStore.getState().assets.find((item) => item.id === asset.id) !== current) {
                            failedAssets.set(asset.id, new CanvasSyncPendingError());
                            continue;
                        }
                        acknowledgedAssets.set(asset.id, remote);
                        verifiedAssets.add(asset.id);
                        useAssetStore.setState((state) => ({ assets: state.assets.map((item) => (item.id === asset.id ? remote : item)) }));
                        continue;
                    } catch (recoveryError) {
                        error = recoveryError;
                    }
                }
                failedAssets.set(asset.id, error);
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(3, dirtyAssets.length) }, syncNextAsset));
    if (dirtyAssets.some((asset) => asset.pendingLibraryUpload && !failedAssets.has(asset.id))) {
        void appQueryClient.invalidateQueries({ queryKey: ["asset-library"] });
    }
    const errors: unknown[] = dirtyProjects.length ? [] : [...failedAssets.values()];
    for (const { source, editVersions } of dirtyProjects) {
        // 立即保存后仍可能有防抖中的自动保存。明确拒绝过的同一草稿仅在修正、基线变化或主动保存时再提交。
        const rejectedDraft = rejectedCanvasDrafts.get(source.id);
        if (rejectedDraft && !selectedProjectIds && !pendingCanvasMutations.has(source.id) && rejectedDraft.revision === acknowledgedProjects.get(source.id)?.revision && sameCanvasContent(rejectedDraft.draft, source)) {
            errors.push(rejectedDraft.error);
            continue;
        }
        rejectedCanvasDrafts.delete(source.id);
        // 其他画布的自动保存和持续输入也会唤醒全局队列，不能因此提前争抢同一节点。
        const wait = useSyncProgressStore.getState().syncingProjects[source.id]?.leaseWait;
        if (wait && wait.until > Date.now()) {
            errors.push(new ApiError("正在等待编辑权", { status: 409, reason: "canvas_edit_lease_conflict", details: { nodeId: wait.nodeId, retryAfterMs: wait.until - Date.now() } }));
            continue;
        }
        const keysToUpload = collectLocalMediaKeys(source);
        const total = keysToUpload.length;
        useSyncProgressStore.getState().setProjectProgress(source.id, {
            projectId: source.id,
            total,
            completed: 0,
            phase: total > 0 ? "uploading" : "saving",
            leaseWait: undefined,
            errorKind: undefined,
            pendingChanges: 1,
            message: total > 0 ? "正在同步媒体至云端" : "正在保存画布",
        });
        const onMediaUploaded = () => {
            if (total > 0) {
                useSyncProgressStore.getState().incrementProjectCompleted(source.id);
            }
        };
        try {
            requireCurrentSession();
            const pendingJournal = pendingCanvasMutations.get(source.id);
            // 原请求的素材已在提交前处理完。只有冲突重建时新绑定的素材还可能需要先上传。
            if (pendingJournal?.rebaseSource && failedAssets.size) {
                const knownAssets = collectAssetIds(pendingJournal.baseline);
                for (const id of collectAssetIds(pendingJournal.prepared)) {
                    if (!knownAssets.has(id) && failedAssets.has(id)) throw failedAssets.get(id);
                }
            }
            const admissions = pendingCanvasAdmissions.get(source.id);
            const needsConfirmation = admissions && [...admissions.values()].some((item) => item.state !== "submitting");
            if (unbasedProjects.has(source.id) || (!pendingJournal && (needsConfirmation || hasServerTaskBinding(acknowledgedProjects.get(source.id), source)))) {
                await reconcileCanvasLocalEdits(source.id);
                reconciled = true;
                continue;
            }
            let current = useCanvasStore.getState().openProject(source.id);
            if (!current) throw new Error("画布已关闭，停止提交操作");
            if (pendingJournal?.rebaseSource && pendingJournal.localPrepared?.remoteContentHash && current.remoteContentHash !== pendingJournal.localPrepared.remoteContentHash) {
                // The replacement journal commits before the projected cache.
                // A reload in that gap still has the pre-merge draft. Reapply
                // its staged projection once, preserving later local input.
                const projected = rebaseCanvasLocalEdits(pendingJournal.rebaseSource, pendingJournal.localPrepared, current);
                for (const listener of agentCanvasListeners) listener(projected, current, "sync");
                useCanvasStore.setState((state) => ({ projects: state.projects.map((item) => (item.id === source.id ? projected : item)) }));
                await flushCanvasStorePersistence();
                requireCurrentSession();
                current = useCanvasStore.getState().openProject(source.id);
                if (!current) throw new Error("画布已关闭，停止提交操作");
            }
            const base = acknowledgedProjects.get(source.id);
            let acknowledgedEditVersions = editVersions;
            let preparedForMutation: CanvasProject;
            let mediaWarning: MissingLocalMediaError | undefined;
            let savedRevision: number | undefined;
            let remoteSnapshot: CanvasProject | undefined;
            let directlyConfirmed: { prepared: CanvasProject; updatedAt?: string } | undefined;
            if (pendingJournal) {
                acknowledgedEditVersions = pendingJournal.editSession === canvasEditLeases.session() ? pendingJournal.editVersions || {} : {};
                preparedForMutation = pendingJournal.localPrepared ?? pendingJournal.prepared;
                const repairedRequest = prepareJournalRequestForReplay(pendingJournal.request, pendingJournal.baseline, pendingJournal.prepared);
                if (repairedRequest !== pendingJournal.request) {
                    pendingJournal.request = repairedRequest;
                    await persistPendingCanvasMutationJournal(source.id);
                }
                useSyncProgressStore.getState().setProjectProgress(source.id, { phase: "saving", message: "正在重放未确认的画布操作" });
                // 旧队列可能只记录了 undefined 与缺省值之间的无效变化，没有需要发送的修改。
                if (pendingJournal.request.operations.length) {
                    const ids = new Set([...pendingJournal.request.operations, ...(pendingJournal.remainingOperations || [])].flatMap((operation) => (operation.type === "create_node" ? [operation.node.id] : "id" in operation ? [operation.id] : [])));
                    const ownedVersions = canvasEditLeases.versions(source.id);
                    if (pendingJournal.editSession !== canvasEditLeases.session()) {
                        acknowledgedEditVersions = Object.fromEntries((pendingJournal.request.editProofs || []).filter((proof) => ids.has(proof.nodeId) && !(proof.nodeId in ownedVersions)).map((proof) => [proof.nodeId, 1]));
                    }
                    const proofs = await collectCanvasEditProofs(source.id, ids, requireCurrentSession, pendingJournal.request.editProofs);
                    if (proofs.length) {
                        const replaced = new Set(proofs.map((proof) => proof.nodeId));
                        pendingJournal.request.editProofs = [...(pendingJournal.request.editProofs || []).filter((proof) => !replaced.has(proof.nodeId)), ...proofs];
                    }
                    requireCurrentSession();
                    const response = await submitPendingCanvasMutation(pendingJournal);
                    requireCurrentSession();
                    savedRevision = Number(response.project.revision);
                } else {
                    savedRevision = Number(current.revision);
                }
            } else {
                // 新请求与素材同步使用同一份本地快照，上传期间加入的媒体随下一批提交。
                const { localSnapshot, prepared, deferred, submitting, warning } = await prepareCanvasSnapshot(source, base, failedAssets, uploaded, onMediaUploaded);
                requireCurrentSession();
                mediaWarning = warning;
                if (deferred.size) acknowledgedEditVersions = Object.fromEntries(Object.entries(editVersions).filter(([id]) => !deferred.has(id)));
                preparedForMutation = localSnapshot;
                const operations = buildCanvasOperations(base, prepared);
                // 新画布的 create_canvas 也随任务提交。接单回调会安排回读，不能把暂缓的节点标为已保存。
                if (submitting && (!base || !operations.length)) {
                    if (warning) throw warning;
                    const message = "正在等待生成任务接单";
                    useSyncProgressStore.getState().setProjectProgress(source.id, { phase: "pending", pendingChanges: 1, message });
                    if (selectedProjectIds) errors.push(new CanvasSyncPendingError(message));
                    continue;
                }
                if (!operations.length) {
                    if (warning) throw warning;
                    if (deferred.size && !selectedProjectIds) {
                        useSyncProgressStore.getState().setProjectProgress(source.id, { phase: "pending", pendingChanges: 1, message: "正在等待上传节点完成绑定" });
                        continue;
                    }
                    // No cloud write is needed, but local persistence and progress
                    // still need the same completion path as a submitted mutation.
                    remoteSnapshot = { ...prepared, revision: localSnapshot.revision };
                } else {
                    const request: CanvasOperationsRequest = {
                        mutationId: newCanvasMutationId(),
                        ...(base ? { baseRevision: base.revision } : {}),
                        operations,
                    };
                    if (base) {
                        const ids = new Set(operations.flatMap((operation) => (operation.type === "create_node" ? [operation.node.id] : "id" in operation ? [operation.id] : [])));
                        request.editProofs = await collectCanvasEditProofs(source.id, ids, requireCurrentSession);
                    }
                    requireCurrentSession();
                    const entry: PendingCanvasMutation = {
                        projectId: source.id,
                        request,
                        baseline: base,
                        prepared,
                        localPrepared: localSnapshot,
                        editVersions: acknowledgedEditVersions,
                        editSession: canvasEditLeases.session(),
                        createdAt: new Date().toISOString(),
                    };
                    pendingCanvasMutations.set(source.id, entry);
                    useSyncProgressStore.getState().setProjectProgress(source.id, { phase: "saving", message: base ? "正在提交画布操作" : "正在创建画布" });
                    const response = await submitPendingCanvasMutation(entry);
                    if (assetSyncEpoch !== sessionEpoch) throw new Error("账号已切换，已停止旧会话保存");
                    savedRevision = Number(response.project.revision);
                    // 单批原样提交、服务端未改写文档且版本号紧接基线，说明期间没有其他写入方；直接以提交内容为确认快照，省去整画布回读。
                    if (entry.request === request && !entry.remainingOperations?.length && !response.project.serverRewritten && base && Number.isSafeInteger(base.revision) && savedRevision === Number(base.revision) + 1) {
                        directlyConfirmed = { prepared, updatedAt: response.project.updatedAt };
                    }
                }
            }
            if (directlyConfirmed) {
                const { prepared, updatedAt } = directlyConfirmed;
                remoteSnapshot = { ...prepared, chatSessions: prepared.chatSessions ?? [], revision: savedRevision, ...(updatedAt ? { updatedAt } : {}) };
            }
            if (!remoteSnapshot && !Number.isSafeInteger(savedRevision)) throw new Error("服务端未返回有效画布版本");
            const remote = remoteSnapshot ?? (await restoreRemoteTextNodeContents((await readCanvasForSync(source.id, getRemoteCanvasProject(source.id), { submitted: true })).project));
            requireCurrentSession();
            if (!remoteSnapshot && savedRevision !== undefined && (!Number.isSafeInteger(remote.revision) || remote.revision! < savedRevision)) throw new CanvasSyncPendingError("正在等待已提交的画布版本");
            if (!remoteSnapshot && remote.revision !== savedRevision) await loadReferencedAssets(collectCanvasLoadAssetIds(remote));
            const remoteHash = await canvasContentHash(remote);
            requireCurrentSession();
            const latest = useCanvasStore.getState().openProject(source.id);
            if (!latest) throw new Error("画布已关闭，停止提交操作");
            const acknowledged = { ...remote, viewport: latest.viewport || remote.viewport, remoteContentHash: remoteHash };
            let projected = acknowledged;
            if (sameCanvasContent(latest, preparedForMutation)) {
                projected = acknowledged;
            } else {
                projected = { ...rebaseCanvas(preparedForMutation, acknowledged, latest), remoteContentHash: remoteHash };
            }
            if (!sameCanvasContent(latest, projected)) {
                for (const listener of agentCanvasListeners) listener(projected, latest, "sync");
            }
            useCanvasStore.setState((state) => ({ projects: state.projects.map((project) => (project === latest ? projected : project)) }));
            // 回读已确认的操作不因本地缓存失败而重复提交，保留本地写队列和独立的错误状态。
            acknowledgedProjects.set(source.id, acknowledged);
            verifiedProjects.add(source.id);
            await cacheConfirmedCanvas(source.id, epoch);
            requireCurrentSession();
            pendingCanvasMutations.delete(source.id);
            await persistPendingCanvasMutationJournal(source.id).catch((error) => {
                requireCurrentSession();
                reportCanvasStorageFailure(source.id, "cleanup", error);
            });
            requireCurrentSession();
            canvasEditLeases.acknowledged(source.id, acknowledgedEditVersions);
            // Release even when newer local input exists. Another device must
            // get a write turn while both users keep typing continuously.
            await canvasEditLeases.yield(source.id);
            requireCurrentSession();
            const currentAfterSave = useCanvasStore.getState().openProject(source.id);
            const pending = Boolean(currentAfterSave && !sameCanvasContent(acknowledged, currentAfterSave));
            useSyncProgressStore.getState().setProjectProgress(source.id, {
                phase: pending ? "pending" : "done",
                cloudRevision: Number(remote.revision),
                pendingChanges: pending ? 1 : 0,
                errorKind: undefined,
                message: pending ? "有新修改等待保存" : "已保存到云端",
            });
            if (pending && mediaWarning) throw mediaWarning;
            if (pending) syncQueued = true;
        } catch (error) {
            if (epoch !== sessionEpoch) throw error;
            if (error instanceof CanvasMutationRejectedError) {
                try {
                    const rejected = error.entry;
                    if (requiresCanvasCorrection(error.rejection)) {
                        // 先确认已成功的前几批，不能将明确拒绝的部分重新排队。
                        const partial = rejected.request.baseRevision !== rejected.baseline?.revision && rejected.remainingOperations !== undefined;
                        const recovery = partial ? await reconcileCanvasLocalEdits(source.id, { rejected }) : undefined;
                        const original = rejected.localPrepared ?? rejected.prepared;
                        const draft = recovery?.project ?? original;
                        await flushCanvasStorePersistence();
                        requireCurrentSession();
                        pendingCanvasMutations.delete(source.id);
                        await persistPendingCanvasMutationJournal(source.id);
                        requireCurrentSession();
                        const latest = useCanvasStore.getState().openProject(source.id);
                        const corrected = (recovery && !sameCanvasContent(recovery.local, original)) || (latest && !sameCanvasContent(latest, draft));
                        if (corrected) {
                            syncQueued = true;
                            reconciled = true;
                            continue;
                        }
                        rejectedCanvasDrafts.set(source.id, { draft, revision: acknowledgedProjects.get(source.id)?.revision, error: error.rejection });
                        throw error.rejection;
                    }
                    if (error.rejection.reason === "canvas_edit_lease_conflict") {
                        canvasEditLeases.invalidate(source.id, new Set(rejected.request.editProofs?.map((proof) => proof.nodeId)));
                    }
                    if (error.rejection.reason === "canvas_media_assets_pending") {
                        const assets = await loadReferencedAssets(collectAssetIds(source), true);
                        requireCurrentSession();
                        rebindInconsistentCanvasAssets(assets, new Set([source.id]));
                    }
                    await reconcileCanvasLocalEdits(source.id, { rejected, retry: { failedAssets, uploaded } });
                    if (error.rejection.reason === "canvas_edit_lease_conflict" && error.rejection.details?.retryAfterMs) throw error.rejection;
                    reconciled = true;
                    continue;
                } catch (recoveryError) {
                    error = recoveryError;
                }
            }
            const resourcesMissing = error instanceof MissingLocalMediaError || (error instanceof ApiError && error.reason === "canvas_history_resources_missing");
            if (assetSyncEpoch !== sessionEpoch) throw error;
            if (remoteDeletedProjects.has(source.id)) {
                errors.push(error);
                continue;
            }
            const waitingForWriter = error instanceof ApiError && error.reason === "canvas_edit_lease_conflict";
            const leaseWait = error instanceof ApiError && waitingForWriter && typeof error.details?.nodeId === "string" ? { nodeId: error.details.nodeId, until: Date.now() + canvasLeaseDelay(error) } : undefined;
            const transient = error instanceof ApiError && (error.retryable || error.reason === "canvas_concurrent_write");
            const errorKind = waitingForWriter ? undefined : resourcesMissing ? "resources" : transient ? "network" : error instanceof ApiError && error.status === 409 ? "conflict" : "local";
            useSyncProgressStore.getState().setProjectProgress(source.id, {
                phase: "pending",
                errorKind,
                leaseWait,
                pendingChanges: 1,
                message: waitingForWriter ? "正在等待编辑权" : canvasSyncFailureMessage(error),
            });
            errors.push(error);
        }
    }
    if (errors.length) throw errors.find(isRetryableRemoteSyncError) ?? errors[0];
    if (failedAssets.size) scheduleRemoteUserDataRetry([...failedAssets.values()].find(isRetryableRemoteSyncError) ?? failedAssets.values().next().value);
    if (dirtyProjects.length) void appQueryClient.invalidateQueries({ queryKey: ["canvas-library"] });
    return reconciled;
}

class AssetSyncConflictError extends Error {}

function assetRemoteVersionConflict() {
    return new AssetSyncConflictError("素材远端基线已变化，未确认修改会在下一轮同步中重新校验");
}

function requireRemoteUserDataBaseline() {
    if (remoteUserDataPhase !== "ready") throw new Error("云端数据基线尚未建立，已停止写入");
}

function sameEntitySnapshot<T>(acknowledged: T | undefined, current: T) {
    return acknowledged !== undefined && (acknowledged === current || canonicalize(acknowledged) === canonicalize(current));
}
