import { translate } from "@/i18n";
import { fitImageNodeSize, fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { audioUploadTitleFromFileName } from "@/lib/audio-upload-title";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { CanvasNodeType, type CanvasNodeData, type Position } from "@/types/canvas";
import { getActiveUserScope } from "@/lib/user-scope";

export const CANVAS_UPLOAD_ACCEPT = "image/*,video/*,audio/*,.mp3,.wav,text/plain,text/markdown,.txt,.md,.markdown";

// 恢复接口按相同的幂等标识查服务器已落盘的资源，本机降级重传也沿用它。
export function canvasUploadStorageKey(canvasId: string, nodeId: string, type: CanvasNodeData["type"], uploadId: string) {
    return `${type === CanvasNodeType.Text ? "file" : type}:canvas-upload:${canvasId}:${nodeId}:${uploadId}`;
}

const activeCanvasUploads = new Map<string, { uploadId?: string; previousUploadId?: string; isCurrent: () => boolean }>();

function activeUploadKey(canvasId: string, nodeId: string) {
    return `${getActiveUserScope()}\0${canvasId}\0${nodeId}`;
}

export function isCanvasUploadActive(canvasId: string, nodeId: string, uploadId?: string) {
    const active = activeCanvasUploads.get(activeUploadKey(canvasId, nodeId));
    return active?.uploadId === uploadId && !!active?.isCurrent();
}

export function trackCanvasUpload(canvasId: string, nodeId: string, uploadId: string | undefined, isCurrent: () => boolean, previousUploadId?: string) {
    const key = activeUploadKey(canvasId, nodeId);
    const upload = { uploadId, previousUploadId, isCurrent };
    activeCanvasUploads.set(key, upload);
    return () => {
        if (activeCanvasUploads.get(key) === upload) activeCanvasUploads.delete(key);
    };
}

export function retainActiveCanvasUploads(canvasId: string, restored: CanvasNodeData[], editor: CanvasNodeData[]) {
    if (!activeCanvasUploads.size) return restored;
    const current = new Map(editor.map((node) => [node.id, node]));
    return restored.map((node) => {
        const active = activeCanvasUploads.get(activeUploadKey(canvasId, node.id));
        const live = current.get(node.id);
        const restoredId = node.metadata?.fileUploadId;
        return live && active?.isCurrent() && live.metadata?.fileUploadId === active.uploadId && (!restoredId || restoredId === active.uploadId || restoredId === active.previousUploadId) ? live : node;
    });
}
export function isTextUploadFile(file: Pick<File, "name" | "type">) {
    return /\.(txt|md|markdown)$/i.test(file.name) || file.type === "text/plain" || file.type === "text/markdown";
}
export function uploadNodeType(file: Pick<File, "name" | "type">) {
    if (file.type.startsWith("image/")) return CanvasNodeType.Image;
    if (file.type.startsWith("video/")) return CanvasNodeType.Video;
    if (file.type.startsWith("audio/") || /\.(mp3|wav)$/i.test(file.name)) return CanvasNodeType.Audio;
    if (isTextUploadFile(file)) return CanvasNodeType.Text;
    return null;
}
export function uploadPercent(loaded: number, total: number): number | undefined {
    if (!Number.isFinite(loaded) || !Number.isFinite(total) || total <= 0) return undefined;
    return Math.round(Math.min(1, Math.max(0, loaded / total)) * 100);
}
export function uploadVeilOpacity(percent = 0) {
    return 1 - (Math.min(100, Math.max(0, percent)) / 100) * 0.9;
}

/**
 * 清晰原图从 0% 到 100% 逐渐盖过磨砂底图。
 * 只调整不透明度而不是 CSS 模糊：模糊滤镜在缩放画布时会逐帧重新栅格化整张原图，拖慢整个画布。
 */
export function uploadPreviewClarity(percent?: number) {
    const progress = Math.min(100, Math.max(0, percent ?? 0)) / 100;
    // 前段变化慢、后段变快，避免小文件一开始就“跳”到清晰。
    return Math.round(progress * progress * 1000) / 1000;
}

export function createQueuedFileUploadPlaceholder(id: string, file: File, position: Position) {
    const type = uploadNodeType(file);
    if (!type) throw new Error(translate("canvasPage.upload.selectSupportedFiles"));
    const { width, height } = NODE_DEFAULT_SIZE[type];
    return {
        width,
        height,
        id,
        type,
        title: type === CanvasNodeType.Audio ? audioUploadTitleFromFileName(file.name) : file.name,
        position: { x: position.x - width / 2, y: position.y - height / 2 },
        metadata: { fileUpload: "queued", originalFileName: file.name, bytes: file.size, mimeType: file.type },
    } satisfies CanvasNodeData;
}

export async function createFileUploadPlaceholder(id: string, file: File, position: Position): Promise<CanvasNodeData> {
    const queued = createQueuedFileUploadPlaceholder(id, file, position);
    if (queued.type === CanvasNodeType.Image) return createImageUploadPlaceholder(id, file, position, await readUploadImageSize(file));
    const { width, height } = queued.type === CanvasNodeType.Video ? fitNodeSize(...(await readUploadVideoSize(file))) : queued;
    return { ...queued, width, height, position: { x: position.x - width / 2, y: position.y - height / 2 }, metadata: { ...queued.metadata, fileUpload: "uploading" } };
}

async function readUploadVideoSize(file: File): Promise<[number, number]> {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    try {
        return await new Promise((resolve, reject) => {
            const timer = window.setTimeout(() => reject(new Error(translate("canvasPage.upload.videoTimeout"))), 15000);
            video.onloadedmetadata = () => {
                window.clearTimeout(timer);
                if (video.videoWidth && video.videoHeight) resolve([video.videoWidth, video.videoHeight]);
                else reject(new Error(translate("canvasPage.upload.videoDimensions")));
            };
            video.onerror = () => {
                window.clearTimeout(timer);
                reject(new Error(translate("canvasPage.upload.videoUnreadable")));
            };
            video.preload = "metadata";
            video.src = url;
        });
    } finally {
        video.onloadedmetadata = null;
        video.onerror = null;
        video.removeAttribute("src");
        video.load();
        URL.revokeObjectURL(url);
    }
}

// 开始上传时需要实际解码尺寸，读取失败应交给上传节点显示。
export async function readUploadImageSize(file: File): Promise<{ width: number; height: number }> {
    const url = URL.createObjectURL(file);
    const image = new Image();
    try {
        image.src = url;
        try {
            await image.decode();
        } catch {
            throw new Error(translate("canvasPage.upload.imageDamaged"));
        }
        if (!image.naturalWidth || !image.naturalHeight) throw new Error(translate("canvasPage.upload.imageDimensions"));
        return { width: image.naturalWidth, height: image.naturalHeight };
    } finally {
        URL.revokeObjectURL(url);
    }
}

export function createImageUploadPlaceholder(id: string, file: Pick<File, "name" | "size" | "type">, position: Position, naturalSize: { width: number; height: number }): CanvasNodeData {
    const size = fitImageNodeSize(naturalSize.width, naturalSize.height);
    return {
        id,
        type: CanvasNodeType.Image,
        title: file.name,
        position: { x: position.x - size.width / 2, y: position.y - size.height / 2 },
        ...size,
        metadata: { fileUpload: "uploading", originalFileName: file.name, naturalWidth: naturalSize.width, naturalHeight: naturalSize.height, bytes: file.size, mimeType: file.type },
    };
}

export function interruptFileUpload(node: CanvasNodeData): CanvasNodeData {
    if (node.metadata?.fileUpload !== "uploading" && node.metadata?.fileUpload !== "queued") return node;
    return { ...node, metadata: { ...node.metadata, fileUpload: "error", fileUploadErrorCode: "interrupted", fileUploadProgress: undefined, errorDetails: translate("canvasPage.upload.interrupted") } };
}
