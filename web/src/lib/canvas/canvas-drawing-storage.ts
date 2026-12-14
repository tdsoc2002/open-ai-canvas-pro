import localforage from "localforage";

import type { CanvasDrawingEngine } from "@/lib/canvas/canvas-drawing-engine";
import { readImageMeta } from "@/lib/image-utils";
import { assertCurrentUserSession, captureUserSession, getActiveUserScope } from "@/lib/user-scope";
import { getResourceBlob, resourceStorageKey, resolveResourceUrl, uploadResourceFile } from "@/services/api/resources";
import type { CanvasNodeMetadata } from "@/types/canvas";
import { imageToDataUrl } from "@/services/image-storage";

export type CanvasDrawingSnapshot = {
    drawingDocument?: CanvasNodeMetadata["drawingDocument"];
    version: 2;
    engine: CanvasDrawingEngine;
    snapshot: unknown;
    revision: number;
    updatedAt: string;
    shapeCount: number;
    pageCount: number;
};

export type CanvasDrawingRenderDraft = {
    blob: Blob;
    pageId: string;
    width: number;
    height: number;
    mimeType: string;
    background: "white";
    storageKey?: string;
    url?: string;
};

export type CanvasDrawingRender = CanvasDrawingRenderDraft & {
    version: 1;
    revision: number;
    updatedAt: string;
};

const drawingStore = localforage.createInstance({ name: "yingce", storeName: "drawing_documents" });
const drawingPreviewStore = localforage.createInstance({ name: "yingce", storeName: "drawing_previews" });
const drawingRenderStore = localforage.createInstance({ name: "yingce", storeName: "drawing_generation_renders" });
const INITIAL_DRAWING_RENDER_MAX_DIMENSION = 2048;
const INITIAL_DRAWING_RENDER_PADDING = 24;

type LegacyCanvasDrawingSnapshot = Omit<CanvasDrawingSnapshot, "version" | "engine"> & { version: 1 };

function drawingKey(projectId: string, drawingId: string) {
    return `${getActiveUserScope()}:${projectId}:${drawingId}`;
}

async function drawingBinding(projectId: string, drawingId: string) {
    const { useCanvasStore } = await import("@/stores/canvas/use-canvas-store");
    return useCanvasStore
        .getState()
        .openProject(projectId)
        ?.nodes.find((node) => node.type === "drawing" && node.metadata?.drawingId === drawingId)?.metadata;
}

async function drawingBlob(storageKey: string) {
    const session = captureUserSession();
    const blob = await getResourceBlob(storageKey);
    assertCurrentUserSession(session);
    if (!blob) throw new Error("绘图资源不可用");
    return blob;
}

export async function loadCanvasDrawing(projectId: string, drawingId: string, metadata?: CanvasNodeMetadata) {
    if (!projectId || !drawingId) return null;
    const binding = metadata ?? (await drawingBinding(projectId, drawingId));
    if (binding?.drawingDocument) {
        const document = normalizeCanvasDrawingSnapshot(JSON.parse(await (await drawingBlob(binding.drawingDocument.storageKey)).text()));
        if (!document || document.revision !== binding.drawingRevision || document.updatedAt !== binding.drawingUpdatedAt || !document.snapshot || typeof document.snapshot !== "object") throw new Error("绘图文档与画布版本不一致，请同步画布");
        return { ...document, drawingDocument: binding.drawingDocument };
    }
    const saved = await drawingStore.getItem<CanvasDrawingSnapshot | LegacyCanvasDrawingSnapshot>(drawingKey(projectId, drawingId));
    return normalizeCanvasDrawingSnapshot(saved);
}

export async function saveCanvasDrawing(projectId: string, drawingId: string, engine: CanvasDrawingEngine, snapshot: unknown, previous?: CanvasDrawingSnapshot | null, preview?: Blob | null, render?: CanvasDrawingRenderDraft | null) {
    const session = captureUserSession();
    const summary = summarizeCanvasDrawing(engine, snapshot);
    const revision = (previous?.revision || 0) + 1;
    const updatedAt = new Date().toISOString();
    const next: CanvasDrawingSnapshot = {
        version: 2,
        engine,
        snapshot,
        revision,
        updatedAt,
        shapeCount: summary.shapeCount,
        pageCount: Math.min(summary.pageCount, 1),
    };
    const { hasRemoteUserDataSyncSession } = await import("@/services/user-data-sync");
    assertCurrentUserSession(session);
    if (hasRemoteUserDataSyncSession()) {
        const upload = async (blob: Blob, kind: "image" | "file", name: string) => {
            const resource = await uploadResourceFile(blob, kind, { fileName: name });
            assertCurrentUserSession(session);
            return { storageKey: resourceStorageKey(resource.id) };
        };
        const thumbnail = preview ? upload(preview, "image", "drawing-preview.png") : undefined;
        const [document, previewFile, renderFile] = await Promise.all([
            upload(new Blob([JSON.stringify(next)], { type: "application/json" }), "file", "drawing.json"),
            thumbnail,
            render && (render.blob === preview ? thumbnail : upload(render.blob, "image", "drawing-render.png")),
        ]);
        next.drawingDocument = { ...document, preview: previewFile, render: render && renderFile ? { ...renderFile, pageId: render.pageId, width: render.width, height: render.height, mimeType: render.mimeType } : undefined };
        return next;
    }
    if (previous?.drawingDocument) throw new Error("尚未连接云端，请保留绘图并稍后保存");
    const key = drawingKey(projectId, drawingId);
    await drawingStore.setItem(key, next);
    if (preview) await drawingPreviewStore.setItem(key, preview);
    else if (preview === null) await drawingPreviewStore.removeItem(key);
    if (render) {
        await drawingRenderStore.setItem<CanvasDrawingRender>(key, {
            ...render,
            version: 1,
            revision,
            updatedAt,
        });
    } else if (render === null) await drawingRenderStore.removeItem(key);
    assertCurrentUserSession(session);
    return next;
}

export async function createCanvasDrawingFromImage(projectId: string, drawingId: string, engine: CanvasDrawingEngine, image: { url: string; storageKey?: string; name: string; mimeType?: string }) {
    const dataUrl = await imageToDataUrl({ url: image.url, storageKey: image.storageKey, name: image.name, mimeType: image.mimeType });
    if (!dataUrl?.startsWith("data:image/")) throw new Error("无法读取来源图片");

    const { width, height, mimeType } = await readImageMeta(dataUrl);
    const source = { dataUrl, width, height, mimeType: mimeType || image.mimeType || "image/png", name: image.name || "来源图片" };
    const document =
        engine === "excalidraw" ? (await import("@/lib/canvas/canvas-drawing-excalidraw-document")).createExcalidrawDrawingFromImage(source) : await (await import("@/lib/canvas/canvas-drawing-tldraw-document")).createTldrawDrawingFromImage(source);

    // 来源图必须进入绘图快照本身，不能继续依赖可能被替换或清理的原节点 URL。
    try {
        const render = await createInitialDrawingRender(dataUrl, width, height, document.pageId);
        return await saveCanvasDrawing(projectId, drawingId, engine, document.snapshot, null, render.blob, render);
    } catch (error) {
        await removeCanvasDrawing(projectId, drawingId).catch((cleanupError) => console.warn("清理失败的绘图初始化数据失败", cleanupError));
        throw error;
    }
}

export async function loadCanvasDrawingPreview(projectId: string, drawingId: string, metadata?: CanvasNodeMetadata) {
    if (!projectId || !drawingId) return null;
    const document = (metadata ?? (await drawingBinding(projectId, drawingId)))?.drawingDocument;
    if (document) return document.preview ? drawingBlob(document.preview.storageKey) : null;
    return drawingPreviewStore.getItem<Blob>(drawingKey(projectId, drawingId));
}

export async function loadCanvasDrawingRender(projectId: string, drawingId: string, metadata?: CanvasNodeMetadata) {
    if (!projectId || !drawingId) return null;
    const binding = metadata ?? (await drawingBinding(projectId, drawingId));
    if (binding?.drawingDocument) {
        const render = binding.drawingDocument.render;
        if (!render) return null;
        if (!binding.drawingRevision || !binding.drawingUpdatedAt) throw new Error("缺少绘图版本");
        return { ...render, blob: await drawingBlob(render.storageKey), version: 1, revision: binding.drawingRevision, updatedAt: binding.drawingUpdatedAt, background: "white", url: resolveResourceUrl(render.storageKey) } satisfies CanvasDrawingRender;
    }
    return drawingRenderStore.getItem<CanvasDrawingRender>(drawingKey(projectId, drawingId));
}

export async function saveCanvasDrawingRenderPublication(projectId: string, drawingId: string, revision: number, publication: Pick<CanvasDrawingRenderDraft, "storageKey" | "url">) {
    const key = drawingKey(projectId, drawingId);
    const render = await drawingRenderStore.getItem<CanvasDrawingRender>(key);
    if (!render || render.revision !== revision) return false;
    await drawingRenderStore.setItem(key, { ...render, ...publication });
    return true;
}

export async function removeCanvasDrawing(projectId: string, drawingId: string) {
    if (!projectId || !drawingId) return;
    await Promise.all([drawingStore.removeItem(drawingKey(projectId, drawingId)), drawingPreviewStore.removeItem(drawingKey(projectId, drawingId)), drawingRenderStore.removeItem(drawingKey(projectId, drawingId))]);
}

export async function cloneCanvasDrawing(projectId: string, sourceDrawingId: string, targetDrawingId: string) {
    const [source, preview, render] = await Promise.all([loadCanvasDrawing(projectId, sourceDrawingId), loadCanvasDrawingPreview(projectId, sourceDrawingId), loadCanvasDrawingRender(projectId, sourceDrawingId)]);
    if (!source) return null;
    const renderDraft = render
        ? ({
              blob: render.blob,
              pageId: render.pageId,
              width: render.width,
              height: render.height,
              mimeType: render.mimeType,
              background: render.background,
              storageKey: render.storageKey,
              url: render.url,
          } satisfies CanvasDrawingRenderDraft)
        : undefined;
    return saveCanvasDrawing(projectId, targetDrawingId, source.engine, source.snapshot, null, preview || undefined, renderDraft);
}

export function summarizeCanvasDrawing(engine: CanvasDrawingEngine, snapshot: unknown) {
    if (engine === "excalidraw") {
        const root = snapshot && typeof snapshot === "object" ? (snapshot as Record<string, unknown>) : {};
        const elements = Array.isArray(root.elements) ? root.elements : [];
        return { shapeCount: elements.filter((element) => Boolean(element) && typeof element === "object" && !(element as { isDeleted?: boolean }).isDeleted).length, pageCount: 1 };
    }
    const root = snapshot && typeof snapshot === "object" ? (snapshot as Record<string, unknown>) : {};
    const document = root.document && typeof root.document === "object" ? (root.document as Record<string, unknown>) : root;
    const pages = pagesFromSnapshot(document);
    const store = document.store;
    const shapeCount = countRecords(document.shapes, "shape:") || countRecords(store, "shape:");
    const pageCount = pages || countRecords(store, "page:");
    return { shapeCount, pageCount: Math.max(pageCount, 1) };
}

function normalizeCanvasDrawingSnapshot(saved: CanvasDrawingSnapshot | LegacyCanvasDrawingSnapshot | null) {
    if (!saved) return null;
    if (saved.version === 1) return { ...saved, version: 2, engine: "tldraw" } satisfies CanvasDrawingSnapshot;
    if (saved.version === 2 && (saved.engine === "tldraw" || saved.engine === "excalidraw")) return saved;
    throw new Error("绘图文档版本或引擎无效");
}

function pagesFromSnapshot(document: Record<string, unknown>) {
    const pages = document.pages;
    return pages && typeof pages === "object" && !Array.isArray(pages) ? Object.keys(pages).length : 0;
}

function countRecords(value: unknown, prefix: string) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return 0;
    return Object.keys(value).filter((key) => key.startsWith(prefix)).length;
}

async function createInitialDrawingRender(dataUrl: string, width: number, height: number, pageId: string): Promise<CanvasDrawingRenderDraft> {
    const source = await loadDrawingImage(dataUrl);
    const paddedWidth = width + INITIAL_DRAWING_RENDER_PADDING * 2;
    const paddedHeight = height + INITIAL_DRAWING_RENDER_PADDING * 2;
    const scale = Math.min(1, INITIAL_DRAWING_RENDER_MAX_DIMENSION / Math.max(paddedWidth, paddedHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(paddedWidth * scale));
    canvas.height = Math.max(1, Math.round(paddedHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("浏览器无法创建绘图预览");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, Math.round(INITIAL_DRAWING_RENDER_PADDING * scale), Math.round(INITIAL_DRAWING_RENDER_PADDING * scale), Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    const blob = await canvasToPngBlob(canvas);
    return {
        blob,
        pageId,
        width: canvas.width,
        height: canvas.height,
        mimeType: "image/png",
        background: "white",
    };
}

function loadDrawingImage(dataUrl: string) {
    return new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("来源图片无法载入绘图"));
        image.src = dataUrl;
    });
}

function canvasToPngBlob(canvas: HTMLCanvasElement) {
    return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("无法生成绘图预览"))), "image/png");
    });
}
