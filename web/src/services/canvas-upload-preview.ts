// 上传中节点的本地预览地址只保存在当前页面内存里。
// 不写入节点 metadata：blob: 地址一旦进入画布数据会被同步到服务端，刷新或换设备后即失效。
// thumb：磨砂底图的 data URL；生成失败时为 THUMB_FAILED，预览组件据此直接显示清晰原图。
import { getActiveUserScope } from "@/lib/user-scope";

type UploadPreview = { file: Blob; scope: string; url: string; thumb: string };
type FinishedPreview = { url: string; scope: string; storageKey: string; references: number };

export const UPLOAD_THUMB_FAILED = "failed";

const previews = new Map<string, UploadPreview>();
const finishedPreviews = new Map<string, FinishedPreview>();
const listeners = new Set<() => void>();
const thumbQueue = new Map<string, UploadPreview>();
const THUMB_CONCURRENCY = 3;
let activeThumbs = 0;
// 磨砂底图的长边像素：放大显示后自然模糊，不需要对原图做 CSS filter（缩放画布时逐帧重栅格化很贵）。
const THUMB_LONG_EDGE = 28;

function notify() {
    listeners.forEach((listener) => listener());
}

export function registerUploadPreview(nodeId: string, file: Blob) {
    const scope = getActiveUserScope();
    const current = previews.get(nodeId);
    if (current?.file === file && current.scope === scope) return current.url;
    releaseUploadPreview(nodeId);
    const preview: UploadPreview = { file, scope, url: URL.createObjectURL(file), thumb: "" };
    previews.set(nodeId, preview);
    if (file.type.startsWith("image/")) {
        thumbQueue.set(nodeId, preview);
        pumpImageThumbs();
    }
    return preview.url;
}

function pumpImageThumbs() {
    for (const [nodeId, preview] of thumbQueue) {
        if (activeThumbs >= THUMB_CONCURRENCY) return;
        thumbQueue.delete(nodeId);
        activeThumbs += 1;
        void createImageThumb(preview.file)
            .then((thumb) => {
                if (previews.get(nodeId) !== preview) return;
                preview.thumb = thumb || UPLOAD_THUMB_FAILED;
                notify();
            })
            .finally(() => {
                activeThumbs -= 1;
                pumpImageThumbs();
            });
    }
}

/** 视频首帧可用后由预览组件补交磨砂底图。 */
export function setUploadPreviewThumb(nodeId: string, source: CanvasImageSource, width: number, height: number) {
    const preview = previews.get(nodeId);
    if (!preview || preview.thumb) return;
    preview.thumb = drawThumb(source, width, height) || UPLOAD_THUMB_FAILED;
    notify();
}

export function uploadPreviewUrl(nodeId: string) {
    const preview = previews.get(nodeId);
    return preview?.scope === getActiveUserScope() ? preview.url : "";
}

export function uploadPreviewThumb(nodeId: string) {
    const preview = previews.get(nodeId);
    return preview?.scope === getActiveUserScope() ? preview.thumb : "";
}

export function subscribeUploadPreviews(listener: () => void) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function releaseUploadPreview(nodeId: string) {
    thumbQueue.delete(nodeId);
    const preview = previews.get(nodeId);
    if (!preview) return;
    previews.delete(nodeId);
    URL.revokeObjectURL(preview.url);
}

// 正式节点挂载时接手原图，等自己的图片解码后再释放。没有挂载的节点只短暂保留 URL。
export function finishImageUploadPreview(nodeId: string, storageKey: string) {
    const preview = previews.get(nodeId);
    if (!preview) return;
    previews.delete(nodeId);
    thumbQueue.delete(nodeId);
    const finished: FinishedPreview = { url: preview.url, scope: preview.scope, storageKey, references: 1 };
    finishedPreviews.set(nodeId, finished);
    window.setTimeout(() => {
        if (finishedPreviews.get(nodeId) === finished) finishedPreviews.delete(nodeId);
        if (--finished.references === 0) URL.revokeObjectURL(finished.url);
    }, 1500);
}

function finishedUploadPreview(nodeId: string, storageKey?: string) {
    const preview = finishedPreviews.get(nodeId);
    return preview && preview.storageKey === storageKey && preview.scope === getActiveUserScope() ? preview : undefined;
}

export function hasFinishedUploadPreview(nodeId: string, storageKey?: string) {
    return Boolean(finishedUploadPreview(nodeId, storageKey));
}

export function acquireFinishedUploadPreview(nodeId: string, storageKey?: string) {
    const preview = finishedUploadPreview(nodeId, storageKey);
    if (!preview) return;
    preview.references += 1;
    let released = false;
    return {
        url: preview.url,
        release: () => {
            if (released) return;
            released = true;
            if (--preview.references === 0) URL.revokeObjectURL(preview.url);
        },
    };
}

async function createImageThumb(file: Blob) {
    if (typeof createImageBitmap !== "function") return "";
    let bitmap: ImageBitmap | undefined;
    try {
        // 带缩放参数时浏览器可在解码阶段直接降采样；不支持该参数时退回全尺寸解码。
        bitmap = await createImageBitmap(file, { resizeWidth: THUMB_LONG_EDGE * 2, resizeQuality: "low" }).catch(() => createImageBitmap(file));
        return drawThumb(bitmap, bitmap.width, bitmap.height);
    } catch {
        return "";
    } finally {
        bitmap?.close();
    }
}

function drawThumb(source: CanvasImageSource, width: number, height: number) {
    if (!width || !height || typeof document === "undefined") return "";
    const scale = THUMB_LONG_EDGE / Math.max(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    if (!context) return "";
    try {
        // 在极小画布上模糊几乎没有成本，放大后得到柔和的磨砂效果。
        context.filter = "blur(1px) saturate(0.85)";
        context.drawImage(source, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL("image/png");
    } catch {
        return "";
    }
}
