// 用户数据同步前的媒体上行：把本地存储键、内联 data URL 上传成资源引用，再写入远端。
//
// 同一份内联数据按内容摘要去重上传。缺少本地文件时让调用方保留受影响的草稿。

import { getResourceBlob, isResourceUrl, resourceFileUrl, resourceIdFromStorageKey, resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import { getImageBlob } from "@/services/image-storage";
import { getMediaBlob } from "@/services/file-storage";
import { isUsableGenerationMedia } from "@/services/generation-artifact-sink";
import { rebaseCanvasBatchInputSignatures } from "@/lib/canvas/canvas-batch-input-signature";
import { getActiveUserScope } from "@/lib/user-scope";
import { createConcurrencyLimiter, sessionUploadQueue } from "@/lib/media-upload-queue";

export function numberValue(value: unknown) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : undefined;
}

export const LOCAL_STORAGE_KEY_PATTERN = /^(image|video|audio|file|video-reference|audio-reference|generation-video|create-upload):/;

export function collectLocalMediaKeys(value: unknown, set = new Set<string>()): string[] {
    if (!value || typeof value !== "object") return [...set];
    if (Array.isArray(value)) {
        for (const item of value) collectLocalMediaKeys(item, set);
        return [...set];
    }
    const record = value as Record<string, unknown>;
    if (typeof record.resourceKey === "string" && record.resourceKey.startsWith("file:canvas-upload:")) set.add(record.resourceKey);
    const storageKey = typeof record.storageKey === "string" ? record.storageKey : "";
    if (isLocalStorageKey(storageKey) && !resourceIdFromStorageKey(storageKey)) {
        set.add(storageKey);
    } else {
        const inline = inlineMediaDataUrl(record);
        if (inline) set.add(`${inline.length}:${inline.slice(0, 64)}:${inline.slice(-64)}`);
    }
    for (const child of Object.values(record)) {
        collectLocalMediaKeys(child, set);
    }
    return [...set];
}

/**
 * 修复早期版本已经把文本正文保存成资源 URL 的画布数据。
 * 上传文本时 prompt 与正文相同，优先使用 prompt，避免一次额外的资源下载；
 * 其他旧数据再从同一 storageKey 读取原始文件。
 */
export async function restoreRemoteTextNodeContents<T>(value: T, readText: (storageKey: string) => Promise<string | null> = readRemoteTextResource): Promise<T> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const record = value as Record<string, unknown>;
    if (!Array.isArray(record.nodes)) return value;
    const nodes = await Promise.all(
        record.nodes.map(async (item) => {
            if (!item || typeof item !== "object" || Array.isArray(item)) return item;
            const node = item as Record<string, unknown>;
            if (node.type !== "text") return item;
            const metadata = node.metadata;
            if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return item;
            const nextMetadata = { ...(metadata as Record<string, unknown>) };
            const storageKey = typeof nextMetadata.storageKey === "string" ? nextMetadata.storageKey : "";
            const content = typeof nextMetadata.content === "string" ? nextMetadata.content : "";
            if (!resourceIdFromStorageKey(storageKey) || !isResourceUrl(content)) return item;
            const prompt = typeof nextMetadata.prompt === "string" ? nextMetadata.prompt : "";
            const restored = prompt && !isResourceUrl(prompt) ? prompt : await readText(storageKey);
            if (!restored) return item;
            return { ...node, metadata: { ...nextMetadata, content: restored, ...(prompt && !isResourceUrl(prompt) ? {} : { prompt: restored }) } };
        }),
    );
    return { ...record, nodes } as T;
}

async function readRemoteTextResource(storageKey: string) {
    try {
        return (await getResourceBlob(storageKey))?.text() || null;
    } catch {
        return null;
    }
}

const MEDIA_UPLOAD_CONCURRENCY = 4;
const inFlightUploadsByMap = new WeakMap<Map<string, string>, Map<string, Promise<string>>>();

function getInFlightUploads(uploaded: Map<string, string>) {
    let inFlight = inFlightUploadsByMap.get(uploaded);
    if (!inFlight) {
        inFlight = new Map<string, Promise<string>>();
        inFlightUploadsByMap.set(uploaded, inFlight);
    }
    return inFlight;
}

const sharedUploadConcurrencyLimiter = createConcurrencyLimiter(MEDIA_UPLOAD_CONCURRENCY);

export async function ensureRemoteResourceReferences<T>(value: T, uploaded = new Map<string, string>(), onUploaded?: () => void, preserveTextContent = false, inFlight = getInFlightUploads(uploaded)): Promise<T> {
    const prepared = await ensureRemoteResourceReferencesValue(value, uploaded, inFlight, sessionUploadQueue(sharedUploadConcurrencyLimiter), onUploaded, preserveTextContent);
    return rebaseCanvasBatchInputSignatures(value, prepared, uploaded);
}

async function ensureRemoteResourceReferencesValue<T>(value: T, uploaded: Map<string, string>, inFlight: Map<string, Promise<string>>, limit: <R>(task: () => Promise<R>) => Promise<R>, onUploaded?: () => void, preserveTextContent = false): Promise<T> {
    if (!value || typeof value !== "object") return value;
    // 文本节点也会携带 file 资源的 storageKey。这个 key 用于素材归属和
    // Agent 读取文件，不能因此把节点正文替换成 /api/resources/.../file。
    const currentPreserveTextContent = preserveTextContent || (typeof (value as { type?: unknown }).type === "string" && (value as unknown as { type: string }).type === "text");
    if (Array.isArray(value)) {
        if (!value.length) return [] as unknown as T;
        const result = await Promise.all(value.map((item) => (item && typeof item === "object" ? ensureRemoteResourceReferencesValue(item, uploaded, inFlight, limit, onUploaded, currentPreserveTextContent) : item)));
        return result as T;
    }

    const entries = Object.entries(value);
    const resolvedChildren = await Promise.all(entries.map(([, child]) => (child && typeof child === "object" ? ensureRemoteResourceReferencesValue(child, uploaded, inFlight, limit, onUploaded, currentPreserveTextContent) : child)));
    const next: Record<string, unknown> = {};
    for (let index = 0; index < entries.length; index += 1) {
        next[entries[index]![0]] = resolvedChildren[index];
    }
    // 媒体素材的 data 和 metadata 指向同一份原件，必须同时替换，避免重开时另建素材。
    const metadata = next.metadata as Record<string, unknown> | undefined;
    if (metadata?.source === "canvas-upload" && typeof metadata.resourceKey === "string") {
        const promoted = uploaded.get(metadata.resourceKey);
        if (promoted && (next.data as Record<string, unknown> | undefined)?.storageKey === promoted) metadata.resourceKey = promoted;
    }

    const storageKey = typeof next.storageKey === "string" ? next.storageKey : "";
    const remoteResourceId = resourceIdFromStorageKey(storageKey);
    if (remoteResourceId) return applyResourceReference(next, storageKey, currentPreserveTextContent) as T;

    const uploadWithDedup = (identity: string, uploader: () => Promise<string>): Promise<string> => {
        const cached = uploaded.get(identity);
        if (cached) return Promise.resolve(cached);
        const existing = inFlight.get(identity);
        if (existing) return existing;
        const pending = limit(async () => uploaded.get(identity) ?? uploader())
            .then((resourceStorage) => {
                if (!uploaded.has(identity)) {
                    uploaded.set(identity, resourceStorage);
                    onUploaded?.();
                }
                return resourceStorage;
            })
            .finally(() => {
                if (inFlight.get(identity) === pending) inFlight.delete(identity);
            });
        inFlight.set(identity, pending);
        return pending;
    };

    // 文本素材没有 data.storageKey，原件身份在 metadata.resourceKey 中。与画布正文共用上传回执。
    if (typeof next.resourceKey === "string" && next.resourceKey.startsWith("file:canvas-upload:")) {
        const key = next.resourceKey;
        next.resourceKey = await uploadWithDedup(key, () => uploadLocalStorageKey(key, next));
    }
    if (!isLocalStorageKey(storageKey)) {
        const inline = inlineMediaDataUrl(next);
        if (!inline) return next as T;
        const identity = await inlineMediaUploadIdentity(inline);
        const resourceStorage = await uploadWithDedup(identity, () => uploadInlineDataUrl(inline, identity));
        return applyResourceReference(next, resourceStorage, currentPreserveTextContent) as T;
    }

    const resourceStorage = await uploadWithDedup(storageKey, () => uploadLocalStorageKey(storageKey, next));
    return applyResourceReference(next, resourceStorage, currentPreserveTextContent) as T;
}

export function applyResourceReference(payload: Record<string, unknown>, storageKey: string, preserveTextContent = false) {
    const resourceId = resourceIdFromStorageKey(storageKey);
    if (!resourceId) {
        throw new Error(`远端资源引用无效：${storageKey}`);
    }
    const url = resourceFileUrl(resourceId);
    payload.storageKey = storageKey;
    for (const key of preserveTextContent ? [] : ["content", "dataUrl", "url", "coverUrl"]) {
        if (typeof payload[key] === "string") payload[key] = url;
    }
    return payload;
}

export function inlineMediaDataUrl(payload: Record<string, unknown>) {
    for (const key of ["dataUrl", "content", "url", "coverUrl"]) {
        const value = payload[key];
        if (typeof value === "string" && /^data:(image|video|audio)\//i.test(value)) return value;
    }
    return "";
}

export async function uploadInlineDataUrl(dataUrl: string, identity: string) {
    const scope = getActiveUserScope();
    const response = await fetch(dataUrl);
    if (!response.ok) throw new Error("内嵌媒体读取失败");
    const blob = await response.blob();
    const kind: "image" | "video" | "audio" | "file" = blob.type.startsWith("image/") ? "image" : blob.type.startsWith("video/") ? "video" : blob.type.startsWith("audio/") ? "audio" : "file";
    const resource = await uploadResourceFile(blob, kind, { idempotencyKey: identity, expectedUserId: scope });
    return resourceStorageKey(resource.id);
}

export async function inlineMediaUploadIdentity(dataUrl: string) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(dataUrl));
    return `inline:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export class MissingLocalMediaError extends Error {
    readonly permanent = true;

    constructor(
        readonly storageKey: string,
        titles: string[] = [],
    ) {
        const affected = titles.length ? `（${titles.slice(0, 3).join("、")}${titles.length > 3 ? "等" : ""}）` : "";
        super(`本地媒体不存在${affected}，请重新添加缺失的文件或移除对应节点后再保存`);
    }
}

export async function getLocalMediaBlob(storageKey: string) {
    if (storageKey.startsWith("image:")) return getImageBlob(storageKey);
    const blob = await getMediaBlob(storageKey);
    if (storageKey.startsWith("generation-video:") && !isUsableGenerationMedia(blob)) return null;
    return blob;
}

export async function uploadLocalStorageKey(storageKey: string, payload: Record<string, unknown>) {
    const scope = getActiveUserScope();
    const blob = await getLocalMediaBlob(storageKey);
    if (!blob) throw new MissingLocalMediaError(storageKey);
    const kind = blob.type.startsWith("image/") ? "image" : blob.type.startsWith("video/") ? "video" : blob.type.startsWith("audio/") ? "audio" : "file";
    const resource = await uploadResourceFile(blob, kind, {
        fileName: typeof payload.originalFileName === "string" ? payload.originalFileName : blob instanceof File ? blob.name : undefined,
        width: numberValue(payload.naturalWidth) || numberValue(payload.width),
        height: numberValue(payload.naturalHeight) || numberValue(payload.height),
        durationMs: numberValue(payload.durationMs),
        idempotencyKey: storageKey,
        expectedUserId: scope,
    });
    return resourceStorageKey(resource.id);
}

export function isLocalStorageKey(value: string) {
    return LOCAL_STORAGE_KEY_PATTERN.test(value) && !resourceIdFromStorageKey(value);
}
