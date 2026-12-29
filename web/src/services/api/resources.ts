import { nanoid } from "nanoid";
import { accountFileStorageUsageQueryKey } from "@/lib/account-storage-usage";
import { appQueryClient } from "@/lib/query-client";
import { runMediaTransfer, type TransferReply } from "./media-transfer";
import { getActiveUserScope } from "@/lib/user-scope";
import { resourceIdFromStorageKey } from "@/lib/resource-storage-key";
import { workspaceApiPath } from "@/lib/workspace-routes";
import { localForageStorageForScope } from "@/lib/localforage-storage";
import { http, apiBaseURL, ApiError } from "@/services/api/request";
import type { OSSConnectionTestInput, OSSConnectionTestResult, OSSProvider, S3Preset } from "@/lib/oss-settings";

export type RemoteResource = {
    id: string;
    userId: string;
    kind: "image" | "video" | "audio" | "file" | string;
    status: "pending" | "ready" | "failed" | "deleted" | string;
    provider: string;
    endpoint: string;
    bucket: string;
    objectKey: string;
    publicUrl: string;
    mimeType: string;
    size: number;
    width?: number;
    height?: number;
    durationMs?: number;
    etag?: string;
    playbackStatus?: string;
    playbackObjectKey?: string;
    playbackError?: string;
    error?: string;
    createdAt: string;
    updatedAt: string;
};

export type CanvasUploadRecoveryTarget = { nodeId: string; nodeType: string; uploadId?: string };
export type CanvasUploadRecoveryResult = { nodeId: string; state: "pending" } | { nodeId: string; state: "ready"; resource: RemoteResource; assetId?: string };

export async function recoverCanvasUploads(canvasId: string, targets: CanvasUploadRecoveryTarget[], signal: AbortSignal) {
    const { items } = await http.post<{ items: CanvasUploadRecoveryResult[] }>(`/canvas-projects/${encodeURIComponent(canvasId)}/upload-recovery`, { targets }, { signal });
    return items;
}

export type UserOSSSetting = {
    enabled: boolean;
    provider: OSSProvider;
    s3Preset: S3Preset;
    region: string;
    endpoint: string;
    cdnBaseUrl: string;
    cdnAuthMode: "" | "public" | "qiniu" | string;
    requireCDN: boolean;
    allowPrivateProxy: boolean;
    bucket: string;
    accessKeyId: string;
    hasAccessKeySecret: boolean;
    sessionToken?: string;
    hasSessionToken: boolean;
    pathStyle: boolean;
    allowUserStorage: boolean;
    publicBaseUrl: string;
    pathPrefix: string;
    testedAt?: string;
    testedDigest?: string;
    historyCount?: number;
    referencedResourceCount?: number;
    updatedAt?: string;
};

export type UserOSSSettingInput = Pick<UserOSSSetting, "enabled" | "provider" | "s3Preset" | "region" | "endpoint" | "cdnBaseUrl" | "bucket" | "accessKeyId" | "pathPrefix" | "pathStyle"> & {
    accessKeySecret?: string;
    sessionToken?: string;
    cdnAuthMode?: "" | "public" | "qiniu" | string;
    requireCDN?: boolean;
    allowPrivateProxy?: boolean;
};

/** totalBytes = baseBytes（后台全局容量）+ purchasedBytes（当前生效的扩容）。 */
export type AccountFileStorageUsage = {
    usedBytes: number;
    reservedBytes: number;
    totalBytes: number;
    baseBytes: number;
    purchasedBytes: number;
    nextExpiresAt?: string;
    overLimit: boolean;
    overLimitSince?: string;
    readOnlyAt?: string;
    readOnly: boolean;
};

export type ArkPrivateAssetSync = {
    resourceId: string;
    status: "active" | string;
};

export type ResourceUploadMeta = {
    width?: number;
    height?: number;
    durationMs?: number;
    fileName?: string;
    idempotencyKey?: string;
    expectedUserId?: string;
    signal?: AbortSignal;
};

/**
 * 资源直传失败。
 *
 * `permanent` 是这条边界上唯一重要的信息：媒体直传失败后，调用方默认会把文件留在本机
 * IndexedDB，并由云端数据同步用同一幂等键重传（见 user-data-sync 的 uploadLocalStorageKey）。
 * 但鉴权失效、越权、请求本身不合法这几类失败重传多少次都是同样结果，把它们也归入
 * "稍后自动同步" 等于向用户撒谎，必须当场抛出。
 */
export class ResourceUploadError extends Error {
    readonly status?: number;
    /** true 表示重试不会自愈，调用方不得降级为本地暂存。 */
    readonly permanent: boolean;

    constructor(message: string, options: { status?: number; permanent: boolean; cause?: unknown }) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause });
        this.name = "ResourceUploadError";
        this.status = options.status;
        this.permanent = options.permanent;
    }
}

const resourceCache = new Map<string, RemoteResource>();
const resourceRequests = new Map<string, Promise<RemoteResource>>();
type VideoPosterResource = Pick<RemoteResource, "id" | "size" | "width" | "height" | "mimeType">;
const videoPosters = new Map<string, VideoPosterResource>();
const hdVideoPosters = new Map<string, Blob>();
const missingResourceIds = new Set<string>();
export type ResourceAccessPurpose = "display" | "copy" | "download" | "browser-process" | "provider-input" | "ecommerce-export";
export type ResourceAccessVariant = "original" | "playback" | "thumbnail";
export type ResourceAccess = {
    resourceId: string;
    requestedVariant: ResourceAccessVariant;
    actualVariant: ResourceAccessVariant;
    url: string;
    delivery: "cdn" | "origin" | "platform-local" | "platform-proxy";
    issuedAt: string;
    expiresAt?: string;
    refreshAt: string;
    revision: string;
    fallbackReason?: string;
    originalWidth?: number;
    originalHeight?: number;
};

export type ResourceAccessFetchOptions = {
    /** Bypass both in-memory and persisted display-address caches. */
    forceRefresh?: boolean;
};

type ResourceAccessBatchItem = { resourceId: string; access?: ResourceAccess; error?: { msg?: string } };
type CachedResourceAccess = { value: ResourceAccess; expiresAt: number };
type ResourceAccessRequestPayload = {
    resourceId: string;
    purpose: ResourceAccessPurpose;
    variant: ResourceAccessVariant;
    downloadName?: string;
};
type PendingResourceAccess = {
    key: string;
    scope: string;
    generation: number;
    payload: ResourceAccessRequestPayload;
    resolve: (value: ResourceAccess) => void;
    reject: (reason?: unknown) => void;
};
const accessCache = new Map<string, CachedResourceAccess>();
const accessRequests = new Map<string, Promise<ResourceAccess>>();
const pendingResourceAccess = new Map<string, PendingResourceAccess>();
let resourceAccessBatchTimer: ReturnType<typeof setTimeout> | undefined;
const PERSISTED_DISPLAY_ACCESS_PREFIX = "resource-access-v1:";

function persistedDisplayAccessKey(resourceId: string, variant: ResourceAccessVariant) {
    return `${PERSISTED_DISPLAY_ACCESS_PREFIX}${resourceId}:${variant}`;
}

function pendingThumbnail(value: ResourceAccess) {
    return value.fallbackReason === "thumbnail_processing" || value.fallbackReason === "thumbnail_queue_full";
}

function shouldPersistDisplayAccess(value: ResourceAccess) {
    // 旧版缩略图记录指向原图，不能在启用真实缩略图后继续复用。
    if (value.requestedVariant === "thumbnail" && value.actualVariant !== "thumbnail") return false;
    // 只跨页面缓存 OSS/CDN 直连地址；平台本地/代理地址仍只在内存中保留，避免把平台签名凭据落到持久存储。
    return value.delivery === "cdn" || value.delivery === "origin";
}

function resourceAccessCacheExpiry(value: ResourceAccess, now = Date.now()) {
    if (pendingThumbnail(value)) return now + (Date.parse(value.refreshAt) - Date.parse(value.issuedAt));
    const expiresAt = value.expiresAt ? new Date(value.expiresAt).getTime() : Number.NaN;
    if (Number.isFinite(expiresAt) && expiresAt <= now + 1_000) return now;
    const refreshAt = value.refreshAt ? new Date(value.refreshAt).getTime() : Number.NaN;
    const candidates = [Number.isFinite(refreshAt) && refreshAt > now ? refreshAt : Number.POSITIVE_INFINITY, Number.isFinite(expiresAt) && expiresAt > now ? expiresAt - 15_000 : Number.POSITIVE_INFINITY].filter(Number.isFinite);
    if (candidates.length) return Math.max(now, Math.min(...candidates));
    return now + 5 * 60_000;
}

async function readPersistedDisplayAccess(scope: string, resourceId: string, variant: ResourceAccessVariant): Promise<CachedResourceAccess | undefined> {
    try {
        const raw = await localForageStorageForScope(scope).getItem(persistedDisplayAccessKey(resourceId, variant));
        if (!raw) return undefined;
        const parsed = JSON.parse(raw) as Partial<CachedResourceAccess>;
        if (!parsed.value?.url || !shouldPersistDisplayAccess(parsed.value) || typeof parsed.expiresAt !== "number") return undefined;
        const actualExpiresAt = parsed.value.expiresAt ? new Date(parsed.value.expiresAt).getTime() : Number.NaN;
        if (parsed.expiresAt <= Date.now() || (Number.isFinite(actualExpiresAt) && actualExpiresAt <= Date.now() + 1_000)) {
            await localForageStorageForScope(scope).removeItem(persistedDisplayAccessKey(resourceId, variant));
            return undefined;
        }
        return parsed as CachedResourceAccess;
    } catch {
        // 签名地址缓存只是性能优化，存储不可用或数据损坏时继续走后端签发。
        return undefined;
    }
}

async function persistDisplayAccess(scope: string, resourceId: string, variant: ResourceAccessVariant, entry: CachedResourceAccess) {
    if (!shouldPersistDisplayAccess(entry.value) || entry.expiresAt <= Date.now()) return;
    try {
        await localForageStorageForScope(scope).setItem(persistedDisplayAccessKey(resourceId, variant), JSON.stringify(entry));
    } catch {
        // 不把本地缓存失败升级为资源访问失败。
    }
}
let accessGeneration = 0;

/**
 * Drop every in-memory access descriptor when the authenticated scope changes.
 * Signed URLs are credentials, so an old request must not be allowed to publish
 * its result into the next account's cache after a logout/login race.
 */
export function clearResourceAccessCache() {
    accessGeneration += 1;
    if (resourceAccessBatchTimer !== undefined) {
        clearTimeout(resourceAccessBatchTimer);
        resourceAccessBatchTimer = undefined;
    }
    const abortError = new DOMException("资源访问请求已因账号切换失效", "AbortError");
    pendingResourceAccess.forEach((entry) => entry.reject(abortError));
    pendingResourceAccess.clear();
    accessCache.clear();
    accessRequests.clear();
    resourceCache.clear();
    resourceRequests.clear();
    videoPosters.clear();
    hdVideoPosters.clear();
    missingResourceIds.clear();
}

export function resourceStorageKey(id: string) {
    return `resource:${id}`;
}

export function getUserOSSSetting(signal?: AbortSignal) {
    return http.get<{ setting: UserOSSSetting }>("/settings/oss", { signal });
}

export function updateUserOSSSetting(input: UserOSSSettingInput) {
    return http.patch<{ setting: UserOSSSetting }>("/settings/oss", input);
}

export function testUserOSSConnection(input: OSSConnectionTestInput) {
    return http.post<OSSConnectionTestResult>("/settings/oss/test", input);
}

export async function getAccountFileStorageUsage() {
    const data = await http.get<{ usage: AccountFileStorageUsage }>("/resources/storage-usage");
    return data.usage;
}

export async function syncResourceToArkPrivateAsset(id: string) {
    const data = await http.post<{ sync: ArkPrivateAssetSync }>(`/resources/${encodeURIComponent(id)}/ark-private-asset`);
    return data.sync;
}

export { resourceIdFromStorageKey };

export function isResourceUrl(url?: string) {
    return Boolean(resourceIdFromFileUrl(url));
}

export function resourceIdFromFileUrl(url: unknown) {
    if (typeof url !== "string") return;
    const path = url.trim().split(/[?#]/, 1)[0] || "";
    const base = String(apiBaseURL).replace(/\/+$/, "");
    const origin = globalThis.location?.origin;
    const sameSitePath = origin && path.startsWith(`${origin}/`) ? path.slice(origin.length) : path;
    const relative = path.startsWith(`${base}/`) ? path.slice(base.length) : /^\/api(\/.*)$/.exec(sameSitePath)?.[1];
    return /^\/(?:teams\/[^/]+\/workspace\/)?resources\/([\w-]{1,80})\/file$/.exec(relative || "")?.[1];
}

// 仅决定传输方式，实际单文件限制由服务端运行策略决定。
const CHUNK_UPLOAD_THRESHOLD = 50 << 20;
const pendingChunkKeys = new WeakMap<Blob, string>();

export async function uploadResourceFile(file: Blob, kind: "image" | "video" | "audio" | "file", meta?: ResourceUploadMeta, onProgress?: (uploadedBytes: number, totalBytes: number) => void): Promise<RemoteResource> {
    const name = meta?.fileName || (file instanceof File ? file.name : `${kind}.${extensionFromMime(file.type, kind)}`);
    // 分片与 multipart 两条路径的失败都要归一成 ResourceUploadError，
    // 否则调用方只能靠文案猜测该重试还是该报错。
    try {
        if (file.size > CHUNK_UPLOAD_THRESHOLD) {
            const resource = await uploadFileInChunks(file, name, kind, meta, onProgress);
            resourceCache.set(resourceCacheKey(resource.id), resource);
            return resource;
        }
        const formData = new FormData();
        formData.append("kind", kind);
        formData.append("file", file, name);
        if (meta?.width) formData.append("width", String(Math.round(meta.width)));
        if (meta?.height) formData.append("height", String(Math.round(meta.height)));
        if (meta?.durationMs) formData.append("durationMs", String(Math.round(meta.durationMs)));
        const data = await monitorUpload(meta?.signal, (signal, progress) =>
            http.post<{ resource: RemoteResource }>("/resources", formData, {
                ...scopedUploadConfig(meta, uploadRequestConfig(meta?.idempotencyKey)),
                signal,
                timeout: 0,
                onUploadProgress: ({ loaded, total }) => {
                    progress(loaded);
                    if (total && total > 0) onProgress?.(Math.min(file.size, (file.size * loaded) / total), file.size);
                },
            }),
        );
        resourceCache.set(resourceCacheKey(data.resource.id), data.resource);
        void appQueryClient.invalidateQueries({ queryKey: accountFileStorageUsageQueryKey });
        return data.resource;
    } catch (error) {
        throw normalizeUploadError(error);
    }
}

// 同一幂等标识复用分片会话或已完成的原件。每次只重放当前步骤。
async function retryUploadStep<T>(send: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    try {
        return await send();
    } catch (error) {
        if (!(error instanceof ApiError) || (error.status !== undefined && !error.retryable)) throw error;
        signal?.throwIfAborted();
        const delay = error.retryAfterMs ?? 350;
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                signal?.removeEventListener("abort", abort);
                resolve();
            }, delay);
            const abort = () => {
                clearTimeout(timer);
                reject(new DOMException("已取消上传", "AbortError"));
            };
            signal?.addEventListener("abort", abort, { once: true });
        });
        try {
            return await send();
        } catch (retryError) {
            // 第一次合并执行失败且会话已释放，保留原始的上游错误及其可恢复语义。
            if (retryError instanceof ApiError && retryError.status === 404) throw error;
            throw retryError;
        }
    }
}

async function uploadFileInChunks(file: Blob, name: string, kind: "image" | "video" | "audio" | "file", meta: ResourceUploadMeta | undefined, onProgress?: (uploadedBytes: number, totalBytes: number) => void) {
    const idempotencyKey = meta?.idempotencyKey?.trim() || pendingChunkKeys.get(file) || `chunk:${nanoid()}`;
    if (!meta?.idempotencyKey?.trim()) pendingChunkKeys.set(file, idempotencyKey);
    const scoped = { ...meta, expectedUserId: meta?.expectedUserId ?? getActiveUserScope() };
    const session = await retryUploadStep(
        () =>
            http.post<{ resource: RemoteResource } | { uploadId: string; chunkSize: number; chunkCount: number; received?: Record<string, string> }>(
                "/resources/uploads",
                {
                    fileName: name,
                    kind,
                    size: file.size,
                    width: meta?.width ? Math.round(meta.width) : undefined,
                    height: meta?.height ? Math.round(meta.height) : undefined,
                    durationMs: meta?.durationMs ? Math.round(meta.durationMs) : undefined,
                    idempotencyKey,
                },
                scopedUploadConfig(scoped, uploadRequestConfig(idempotencyKey)),
            ),
        scoped.signal,
    );
    // 已挂载的容量表只有在看到首笔预留后才开始轮询。
    void appQueryClient.invalidateQueries({ queryKey: accountFileStorageUsageQueryKey });
    if ("resource" in session) {
        pendingChunkKeys.delete(file);
        onProgress?.(file.size, file.size);
        return session.resource;
    }
    const path = `/resources/uploads/${encodeURIComponent(session.uploadId)}`;
    let completing = false;
    let transferred = 0;
    const report = (total: number) => {
        if (total <= transferred) return;
        transferred = total;
        onProgress?.(total, file.size);
    };
    try {
        for (let index = 0; index < session.chunkCount; index++) {
            const start = index * session.chunkSize;
            const end = Math.min(file.size, start + session.chunkSize);
            const blob = file.slice(start, end);
            const received = session.received?.[index];
            if (received && globalThis.crypto?.subtle) {
                const hash = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
                const digest = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
                if (digest !== received) throw new ResourceUploadError("待续传文件与原分片不一致", { status: 409, permanent: true });
                report(end);
                continue;
            }
            await retryUploadStep(() => {
                const config = scopedUploadConfig(scoped);
                return monitorUpload(scoped.signal, (signal, progress) =>
                    http.put<{ index: number }>(`${path}/chunks/${index}`, blob, {
                        ...config,
                        signal,
                        timeout: 0,
                        headers: { ...config.headers, "Content-Type": "application/octet-stream" },
                        onUploadProgress: ({ loaded }) => {
                            progress(loaded);
                            report(start + Math.min(loaded, blob.size));
                        },
                    }),
                );
            }, scoped.signal);
            report(end);
        }
        completing = true;
        const complete = await runMediaTransfer<{ resource: RemoteResource }>(
            "resources",
            path,
            () => retryUploadStep(() => http.post<TransferReply<{ resource: RemoteResource }>>(`${path}/complete`, undefined, { ...scopedUploadConfig(scoped, uploadRequestConfig(idempotencyKey)), params: { async: 1 } }), scoped.signal),
            scoped.signal,
        );
        pendingChunkKeys.delete(file);
        return complete.resource;
    } catch (error) {
        // 409 可能已有保存任务，合并或轮询失败也不能推断服务端已停止保存。
        const rejected = !completing && error instanceof ApiError && error.status !== undefined && error.status !== 409 && !error.retryable;
        if ((scoped.signal?.aborted || rejected) && scoped.expectedUserId === getActiveUserScope()) {
            pendingChunkKeys.delete(file);
            try {
                await http.delete(path, { ...scopedUploadConfig({ expectedUserId: scoped.expectedUserId }), timeout: 5000 });
            } catch (cleanupError) {
                if (!(cleanupError instanceof ApiError && cleanupError.status === 404)) console.warn("分片会话释放失败，将在到期时清理", cleanupError);
            }
        }
        throw error;
    } finally {
        if (scoped.expectedUserId === getActiveUserScope()) void appQueryClient.invalidateQueries({ queryKey: accountFileStorageUsageQueryKey });
    }
}
// 失败分类直接复用 request() 已经算好的 ApiError.retryable（408/425/429/5xx 可重试），
// 不在这里另起一套响应码判断，避免两处规则漂移。
// 差别只有一处：没有拿到任何 HTTP 响应（断网、超时）时 retryable 为 false，
// 但这种失败恰恰是最该退回本机等待重传的，因此单独按瞬时处理。
function normalizeUploadError(error: unknown): ResourceUploadError {
    if (error instanceof ResourceUploadError) return error;
    // 请求取消不是上传失败，保持原始语义交给调用方。
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    if (error instanceof ApiError) {
        const status = error.status;
        const permanent = status !== undefined && !error.retryable;
        // 分片阈值不是上传上限，代理拒绝时不能凭此推断允许的文件大小。
        if (status === 413 || (status === 400 && /body too large|MaxBytes/i.test(error.message))) return new ResourceUploadError("文件过大，无法上传", { status, permanent: true, cause: error });
        return new ResourceUploadError(error.message || "上传失败", { status, permanent, cause: error });
    }
    return new ResourceUploadError(error instanceof Error ? error.message : "上传失败", { permanent: false, cause: error });
}

export async function importResourceFromUrl(url: string, kind: "image" | "video" | "audio" | "file", meta?: Omit<ResourceUploadMeta, "fileName">) {
    // 远程文件大小未知，由服务端按下载进度判定超时。
    const config = scopedUploadConfig(meta, uploadRequestConfig(meta?.idempotencyKey));
    const payload = { url, kind, width: meta?.width, height: meta?.height, durationMs: meta?.durationMs };
    const data = await runMediaTransfer<{ resource: RemoteResource }>(
        "resources",
        JSON.stringify([payload, meta?.idempotencyKey]),
        () => http.post<TransferReply<{ resource: RemoteResource }>>("/resources/import", payload, { ...config, params: { async: 1 } }),
        meta?.signal,
    );
    resourceCache.set(resourceCacheKey(data.resource.id), data.resource);
    return data.resource;
}

async function monitorUpload<T>(parent: AbortSignal | undefined, send: (signal: AbortSignal, progress: (loaded: number) => void) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    parent?.throwIfAborted();
    parent?.addEventListener("abort", abort, { once: true });
    let last = 0;
    let timer = setTimeout(abort, 120_000);
    try {
        return await send(controller.signal, (loaded) => {
            if (loaded <= last) return;
            last = loaded;
            clearTimeout(timer);
            timer = setTimeout(abort, 120_000);
        });
    } catch (error) {
        if (controller.signal.aborted && !parent?.aborted) throw new ResourceUploadError("上传长时间无进展，请重试", { permanent: false, cause: error });
        throw error;
    } finally {
        clearTimeout(timer);
        parent?.removeEventListener("abort", abort);
    }
}

function uploadRequestConfig(idempotencyKey?: string) {
    const value = idempotencyKey?.trim();
    return { timeout: 60_000, ...(value ? { headers: { "X-Idempotency-Key": value } } : {}) };
}

function scopedUploadConfig(meta?: ResourceUploadMeta, config?: ReturnType<typeof uploadRequestConfig>) {
    if (meta?.signal?.aborted || (meta?.expectedUserId && meta.expectedUserId !== getActiveUserScope())) throw new DOMException("账号已切换", "AbortError");
    return { ...config, signal: meta?.signal, headers: { ...config?.headers, ...(meta?.expectedUserId ? { "X-Canvas-Expected-User": meta.expectedUserId } : {}) } };
}

export function getResource(id: string): Promise<RemoteResource> {
    const generation = accessGeneration;
    const scope = getActiveUserScope();
    const cacheKey = resourceCacheKey(id);
    const cached = resourceCache.get(cacheKey);
    if (cached) return Promise.resolve(cached);
    if (missingResourceIds.has(cacheKey)) return Promise.reject(new Error("资源不存在或已被删除"));
    const pending = resourceRequests.get(cacheKey);
    if (pending) return pending;
    const task = http
        .get<{ resource: RemoteResource }>(`/resources/${encodeURIComponent(id)}`)
        .then((data) => {
            assertResourceRequestCurrent(generation, scope);
            resourceCache.set(cacheKey, data.resource);
            return data.resource;
        })
        .catch((error) => {
            assertResourceRequestCurrent(generation, scope);
            if (error instanceof ApiError && error.status === 404) missingResourceIds.add(cacheKey);
            throw error;
        })
        .finally(() => {
            if (resourceRequests.get(cacheKey) === task) resourceRequests.delete(cacheKey);
        });
    resourceRequests.set(cacheKey, task);
    return task;
}

// refreshResource 绕过缓存强制拉取资源最新状态（转码副本就绪轮询用），并回写缓存。
export function refreshResource(id: string): Promise<RemoteResource> {
    const generation = accessGeneration;
    const scope = getActiveUserScope();
    const cacheKey = resourceCacheKey(id);
    return http.get<{ resource: RemoteResource }>(`/resources/${encodeURIComponent(id)}`, { timeout: 15_000 }).then((data) => {
        assertResourceRequestCurrent(generation, scope);
        resourceCache.set(cacheKey, data.resource);
        missingResourceIds.delete(cacheKey);
        return data.resource;
    });
}

function assertResourceRequestCurrent(generation: number, scope: string) {
    if (generation !== accessGeneration || scope !== getActiveUserScope()) {
        throw new DOMException("资源请求已因账号切换失效", "AbortError");
    }
}

const RESOURCE_ACCESS_BATCH_LIMIT = 100;
const RESOURCE_ACCESS_BATCH_DELAY_MS = 16;

function resourceAccessAbortError() {
    return new DOMException("资源访问请求已因账号切换失效", "AbortError");
}

function scheduleResourceAccessBatch() {
    if (resourceAccessBatchTimer !== undefined) return;
    resourceAccessBatchTimer = setTimeout(() => {
        resourceAccessBatchTimer = undefined;
        void flushResourceAccessBatch();
    }, RESOURCE_ACCESS_BATCH_DELAY_MS);
}

function enqueueResourceAccess(entry: Omit<PendingResourceAccess, "resolve" | "reject">) {
    return new Promise<ResourceAccess>((resolve, reject) => {
        pendingResourceAccess.set(entry.key, { ...entry, resolve, reject });
        scheduleResourceAccessBatch();
    });
}

async function completeResourceAccessBatchEntry(entry: PendingResourceAccess, item: ResourceAccessBatchItem | undefined) {
    if (entry.generation !== accessGeneration || entry.scope !== getActiveUserScope()) throw resourceAccessAbortError();
    if (!item?.access?.url) throw new Error(item?.error?.msg || "后端未返回资源访问地址");
    const value = item.access;
    const cachedEntry = { value, expiresAt: resourceAccessCacheExpiry(value) } satisfies CachedResourceAccess;
    if (cachedEntry.expiresAt > Date.now()) {
        accessCache.set(entry.key, cachedEntry);
        if (entry.payload.purpose === "display") await persistDisplayAccess(entry.scope, entry.payload.resourceId, entry.payload.variant, cachedEntry);
    }
    if (entry.generation !== accessGeneration || entry.scope !== getActiveUserScope()) {
        accessCache.delete(entry.key);
        throw resourceAccessAbortError();
    }
    return value;
}

async function flushResourceAccessBatch() {
    const currentScope = getActiveUserScope();
    const currentGeneration = accessGeneration;
    const queuedEntries = Array.from(pendingResourceAccess.values());
    pendingResourceAccess.clear();
    const entries: PendingResourceAccess[] = [];
    for (const entry of queuedEntries) {
        if (entry.scope !== currentScope || entry.generation !== currentGeneration) entry.reject(resourceAccessAbortError());
        else if (entries.length < RESOURCE_ACCESS_BATCH_LIMIT) entries.push(entry);
        else pendingResourceAccess.set(entry.key, entry);
    }
    if (!entries.length) {
        if (pendingResourceAccess.size) scheduleResourceAccessBatch();
        return;
    }

    try {
        const data = await http.post<{ items: ResourceAccessBatchItem[] }>(
            "/resources/access",
            entries.map((entry) => entry.payload),
            { timeout: 15_000 },
        );
        await Promise.all(
            entries.map(async (entry, index) => {
                try {
                    entry.resolve(await completeResourceAccessBatchEntry(entry, data.items?.[index]));
                } catch (error) {
                    entry.reject(error);
                }
            }),
        );
    } catch (error) {
        entries.forEach((entry) => entry.reject(error));
    } finally {
        if (pendingResourceAccess.size) scheduleResourceAccessBatch();
    }
}

export async function getResourceAccess(storageKey: string | undefined, purpose: ResourceAccessPurpose = "display", variant: ResourceAccessVariant = "original", downloadName = "", fetchOptions: ResourceAccessFetchOptions = {}) {
    const id = resourceIdFromStorageKey(storageKey);
    if (!id) throw new Error("当前媒体尚未上传到后端资源存储");
    const scope = getActiveUserScope();
    const generation = accessGeneration;
    const key = `${scope}:${id}:${purpose}:${variant}:${downloadName}`;
    const forceRefresh = fetchOptions.forceRefresh === true;
    if (forceRefresh) {
        accessCache.delete(key);
        const inFlightRefresh = accessRequests.get(key);
        if (inFlightRefresh) return inFlightRefresh;
        if (purpose === "display") {
            try {
                await localForageStorageForScope(scope).removeItem(persistedDisplayAccessKey(id, variant));
            } catch {
                // Persisted address caching is optional; the network request below remains authoritative.
            }
        }
    }
    const cached = accessCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const pending = accessRequests.get(key);
    if (pending) return pending;
    let request!: Promise<ResourceAccess>;
    request = (async () => {
        try {
            // 只跨页面复用普通展示地址。下载和模型输入地址可能包含更敏感的权限/文件名，仍只保留内存缓存。
            if (purpose === "display") {
                const persisted = await readPersistedDisplayAccess(scope, id, variant);
                assertResourceRequestCurrent(generation, scope);
                if (persisted) {
                    accessCache.set(key, persisted);
                    return persisted.value;
                }
            }
            return await enqueueResourceAccess({
                key,
                scope,
                generation,
                payload: { resourceId: id, purpose, variant, ...(downloadName ? { downloadName } : {}) },
            });
        } catch (error) {
            if (error instanceof ApiError) throw new Error(error.message || "获取对象存储地址失败");
            throw error;
        } finally {
            if (accessRequests.get(key) === request) accessRequests.delete(key);
        }
    })();
    accessRequests.set(key, request);
    return request;
}

export async function prepareResourceVideoPlayback(id: string, signal: AbortSignal) {
    const generation = accessGeneration;
    const scope = getActiveUserScope();
    const path = `/resources/${encodeURIComponent(id)}/video-playback`;
    const { access } = await runMediaTransfer<{ access: ResourceAccess }>("preview", path, () => http.post<TransferReply<{ access: ResourceAccess }>>(path, undefined, { signal, params: { async: 1 } }), signal);
    assertResourceRequestCurrent(generation, scope);
    const entry = { value: access, expiresAt: resourceAccessCacheExpiry(access) };
    accessCache.set(`${scope}:${id}:display:playback:`, entry);
    await persistDisplayAccess(scope, id, "playback", entry);
    return access;
}

/** 生成中的描述携带原件地址，画布等待预览就绪，避免冷启动时批量下载原图。 */
export async function getDisplayImageAccess(storageKey: string | undefined, variant: ResourceAccessVariant, signal: AbortSignal) {
    const generation = accessGeneration;
    const scope = getActiveUserScope();
    const started = performance.now();
    while (true) {
        signal.throwIfAborted();
        assertResourceRequestCurrent(generation, scope);
        const access = await getResourceAccess(storageKey, "display", variant);
        signal.throwIfAborted();
        assertResourceRequestCurrent(generation, scope);
        if (!pendingThumbnail(access) || performance.now() - started >= 20_000) return access;
        await new Promise<void>((resolve, reject) => {
            const abort = () => {
                clearTimeout(timer);
                reject(signal.reason);
            };
            const timer = setTimeout(
                () => {
                    signal.removeEventListener("abort", abort);
                    resolve();
                },
                Date.parse(access.refreshAt) - Date.parse(access.issuedAt),
            );
            signal.addEventListener("abort", abort, { once: true });
        });
    }
}

/** 模型上游读取资源使用更长 TTL，但仍走统一资源访问合同。 */
export async function getResourceInputURL(storageKey?: string) {
    return (await getResourceAccess(storageKey, "provider-input")).url;
}

/**
 * Resolve a platform delivery URL against the configured API origin.
 *
 * Cloud deliveries are already absolute CDN/origin URLs. Local/proxy
 * deliveries are intentionally returned by the backend as controlled API
 * paths; when the frontend talks to a separate backend origin, resolving the
 * path here prevents a Blob read from accidentally targeting the web origin.
 */
export function resolveResourceAccessURL(url: string) {
    if (!url || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url)) return url;
    const base = String(apiBaseURL).trim();
    if (!/^https?:\/\//i.test(base)) return url;
    return new URL(url, `${base.replace(/\/+$/, "")}/`).toString();
}

function resourceCacheKey(id: string) {
    return `${getActiveUserScope()}:${id}`;
}

export function resourceFileUrl(id: string) {
    const base = String(apiBaseURL).replace(/\/+$/, "");
    return `${base}${workspaceApiPath(`/resources/${encodeURIComponent(id)}/file`)}`;
}

function hdVideoPosterPath(id: string) {
    return `/resources/${encodeURIComponent(id)}/video-poster/hd`;
}

export async function getResourceHDVideoPoster(id: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const url = hdVideoPosterPath(id);
    const key = resourceCacheKey(workspaceApiPath(url));
    const cached = hdVideoPosters.get(key);
    if (cached) {
        hdVideoPosters.delete(key);
        hdVideoPosters.set(key, cached);
        return cached;
    }
    const generation = accessGeneration;
    const scope = getActiveUserScope();
    const { data } = await http.raw<Blob>({ method: "get", url, signal, responseType: "blob", timeout: 0 });
    signal.throwIfAborted();
    assertResourceRequestCurrent(generation, scope);
    if (!data.size || data.type.split(";")[0] !== "image/jpeg") throw new Error("高清封面格式无效");
    // 仅保留最近查看的压缩首帧，节点退出焦点后可释放解码图。
    if (hdVideoPosters.size >= 6) hdVideoPosters.delete(hdVideoPosters.keys().next().value!);
    hdVideoPosters.set(key, data);
    return data;
}

export function forgetResourceVideoPoster(storageKey?: string) {
    const id = resourceIdFromStorageKey(storageKey);
    if (!id) return;
    videoPosters.delete(resourceCacheKey(id));
    hdVideoPosters.delete(resourceCacheKey(workspaceApiPath(hdVideoPosterPath(id))));
}

export async function ensureResourceVideoPoster(id: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const key = resourceCacheKey(id);
    const cached = videoPosters.get(key);
    if (cached) return cached;
    const scope = getActiveUserScope();
    const generation = accessGeneration;
    const path = `/resources/${encodeURIComponent(id)}/video-poster`;
    const { resource } = await runMediaTransfer<{ resource: VideoPosterResource }>("preview", path, () => http.post<TransferReply<{ resource: VideoPosterResource }>>(path, undefined, { signal, params: { async: 1 } }), signal);
    assertResourceRequestCurrent(generation, scope);
    // 分批挂载的同源节点可能错过在途请求；这里只缓存持久资源描述，不缓存视频或签名地址。
    if (videoPosters.size >= 256) videoPosters.delete(videoPosters.keys().next().value!);
    const poster = { id: resource.id, width: resource.width, height: resource.height, size: resource.size, mimeType: resource.mimeType };
    videoPosters.set(key, poster);
    return poster;
}

export function resolveResourceUrl(storageKey?: string, fallback = "") {
    const id = resourceIdFromStorageKey(storageKey);
    // 资源引用本身已经包含稳定 ID；恢复/展示阶段不需要再查一遍元数据。
    // 需要 publicUrl、mime 或尺寸时必须显式调用 getResource，避免隐式 N+1。
    return id ? resourceFileUrl(id) : fallback;
}

export function resolveResourceVariantUrl(storageKey: string | undefined, variant: ResourceAccessVariant, fallback = "") {
    const id = resourceIdFromStorageKey(storageKey);
    return id ? `${resourceFileUrl(id)}?variant=${encodeURIComponent(variant)}` : fallback;
}

// playbackVariantUrl 返回浏览器兼容播放副本 URL（H.265→H.264 转码结果）。
// 副本就绪前由后端回退原件，调用方再按需降级。
export function playbackVariantUrl(id: string) {
    const base = String(apiBaseURL).replace(/\/+$/, "");
    return `${base}/resources/${encodeURIComponent(id)}/file?variant=playback`;
}

export function resourceOriginalFallbackUrl(id: string) {
    return resourceFileUrl(id) + "?download=1&fallback=1";
}

export async function getResourceBlob(storageKey: string, purpose: ResourceAccessPurpose = "browser-process", options?: { imageDownload?: boolean; signal?: AbortSignal }) {
    const id = resourceIdFromStorageKey(storageKey);
    if (!id) return null;
    const scope = getActiveUserScope();
    const generation = accessGeneration;
    options?.signal?.throwIfAborted();
    const access = await getResourceAccess(storageKey, purpose);
    assertResourceRequestCurrent(generation, scope);
    const resolvedUrl = resolveResourceAccessURL(access.url);
    const isPublicSigned = access.url.includes("/public/resources/");
    // CDN/origin/public-signed URLs carry their own authorization and must not
    // receive the application session cookie. Only session-bound private URLs
    // require include + no-store; public signed URLs return ACAO:* with no Vary:Origin
    // so both browsers and edge caches can reuse them safely.
    const credentials = !isPublicSigned && (access.delivery === "platform-local" || access.delivery === "platform-proxy") ? "include" : "omit";
    const cacheMode: RequestCache = isPublicSigned || credentials === "omit" ? "default" : "no-store";
    const timeout = AbortSignal.timeout(60_000);
    const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    try {
        const response = await fetch(resolvedUrl, { credentials, mode: "cors", cache: cacheMode, signal });
        if (!response.ok) throw new Error(`资源读取失败（${response.status}）`);
        const blob = await response.blob();
        assertResourceRequestCurrent(generation, scope);
        return blob;
    } catch (error) {
        // 仅在用户下载图片副本、直连原件被浏览器拒读或断流时使用工作区的授权备用下载。
        if (!options?.imageDownload || purpose !== "browser-process" || isPublicSigned || credentials !== "omit" || !(error instanceof TypeError)) throw error;
        signal.throwIfAborted();
        assertResourceRequestCurrent(generation, scope);
        const response = await fetch(resourceOriginalFallbackUrl(id), { credentials: "include", cache: "no-store", redirect: "error", signal, referrerPolicy: "no-referrer" });
        if (response.status !== 200) throw new Error(`图片原件下载失败（${response.status}）`);
        const blob = await response.blob();
        assertResourceRequestCurrent(generation, scope);
        if (!blob.size || !blob.type.startsWith("image/")) throw new Error("未能读取有效的图片原件");
        return blob;
    }
}

function extensionFromMime(mimeType: string, kind: string) {
    if (mimeType.includes("png")) return "png";
    if (mimeType.includes("jpeg")) return "jpg";
    if (mimeType.includes("webp")) return "webp";
    if (mimeType.includes("gif")) return "gif";
    if (mimeType.includes("mp4")) return "mp4";
    if (mimeType.includes("webm")) return "webm";
    if (mimeType.includes("mpeg")) return "mp3";
    if (mimeType.includes("wav")) return "wav";
    return kind === "image" ? "png" : "bin";
}
