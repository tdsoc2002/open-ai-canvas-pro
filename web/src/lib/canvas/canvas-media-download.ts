import { parseImageParameters } from "@/lib/image-parameters";
import { mediaDownloadExtension } from "@/lib/media-spec";
import { currentMediaVersion, requestedImagePixels } from "./canvas-media-versions";
import { loadRasterImage } from "@/lib/image-raster";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { getResourceBlob } from "@/services/api/resources";
import { startBrowserDownload } from "@/services/browser-download";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeTypeId } from "@/types/canvas";

const FILE_NAME_PART_LIMIT = 80;

const CONTENT_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "mp4", "webm", "mov", "mkv", "ogv", "ogg", "mpeg", "mpg", "mp3", "m4a", "wav", "aac", "flac", "opus", "pcm"]);

/** 只有带媒体内容的图片、视频、音频节点可以下载；文本、背板等节点没有可交给浏览器的文件。 */
export function canDownloadCanvasNodeMedia(node: CanvasNodeData) {
    const supported = node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio;
    return supported && Boolean(node.metadata?.content?.trim() || node.metadata?.storageKey?.trim());
}

/** 拆层合成图在合成完成前没有可下载的结果。 */
export function isCanvasMediaCompositePending(node: CanvasNodeData) {
    const status = node.metadata?.imageLayerGroup?.compositeStatus;
    return Boolean(status && status !== "ready");
}

export function buildCanvasMediaDownloadFileName(canvasTitle: string, node: CanvasNodeData, now = new Date()) {
    const canvasName = safeFileNamePart(canvasTitle, "未命名画布");
    const nodeName = safeFileNamePart(node.title, defaultNodeName(node.type));
    return `${canvasName}_${nodeName}_${formatDownloadDate(now)}.${canvasMediaFileExtension(node)}`;
}

export function canvasMediaFileExtension(node: CanvasNodeData) {
    return mediaDownloadExtension(node.metadata?.mimeType) || extensionFromContent(node.metadata?.content) || defaultExtension(node.type);
}

function extensionFromContent(content?: string) {
    if (!content) return undefined;
    const dataMimeType = content.match(/^data:([^;,]+)/i)?.[1];
    const dataExtension = mediaDownloadExtension(dataMimeType);
    if (dataExtension) return dataExtension;
    const path = content.split(/[?#]/, 1)[0];
    const extension = path.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
    if (!extension || !CONTENT_EXTENSIONS.has(extension)) return undefined;
    if (extension === "jpeg") return "jpg";
    if (extension === "mpg") return "mpeg";
    return extension;
}

function safeFileNamePart(value: string, fallback: string) {
    const normalized = value
        .trim()
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
        .replace(/_+/g, "_")
        .replace(/\s+/g, " ")
        .replace(/^_+|_+$/g, "")
        .slice(0, FILE_NAME_PART_LIMIT)
        .replace(/[. ]+$/g, "");
    if (!normalized) return fallback;
    return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(normalized) ? `_${normalized}` : normalized;
}

function formatDownloadDate(date: Date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}${month}${day}`;
}

function defaultNodeName(type: CanvasNodeTypeId) {
    if (type === CanvasNodeType.Video) return "视频节点";
    if (type === CanvasNodeType.Audio) return "音频节点";
    return "图片节点";
}

function defaultExtension(type: CanvasNodeTypeId) {
    if (type === CanvasNodeType.Video) return "mp4";
    if (type === CanvasNodeType.Audio) return "mp3";
    return "png";
}

const CONVERTED_MIME = { jpeg: "image/jpeg", webp: "image/webp", png: "image/png" } as const;
const CONVERTED_EXTENSION = { jpeg: "jpg", webp: "webp", png: "png" } as const;

export type ImageDownloadFormat = keyof typeof CONVERTED_MIME;

/** 用户在图像设置里选定的输出格式。png 是生成原生格式无需转换；jpeg/webp 需要在下载时转码兑现。 */
export function preferredImageDownloadFormat(node: CanvasNodeData): ImageDownloadFormat | undefined {
    if (node.type !== CanvasNodeType.Image) return undefined;
    const parameters = parseImageParameters(node.metadata?.imageParameters);
    // 画布设置面板写驼峰 outputFormat；插件参数声明与直连协议用下划线 output_format，两者都认。
    const format = parameters.outputFormat ?? parameters.output_format;
    return format === "jpeg" || format === "webp" ? format : undefined;
}

export function withFileExtension(fileName: string, extension: string) {
    return `${fileName.replace(/\.[a-z0-9]+$/i, "")}.${extension}`;
}

type ImagePixels = readonly [number, number];

function canDownscale(width: number, height: number, [targetWidth, targetHeight]: ImagePixels) {
    return width > targetWidth && height > targetHeight && width * targetHeight === height * targetWidth;
}

/** 批次没有独立版本，封面只能使用同一批次、同一资源的当前主图任务。 */
export function imageDownloadTaskId(node: CanvasNodeData, nodes: readonly CanvasNodeData[]) {
    const meta = node.metadata;
    if (node.type !== CanvasNodeType.Image || !meta?.storageKey || meta.imageLayer || meta.imageLayerGroup || meta.layerExtraction) return;
    if (meta.isBatchRoot) {
        const primary = nodes.find((item) => item.id === meta.primaryImageId);
        if (primary?.type === CanvasNodeType.Image && primary.metadata?.batchRootId === node.id && primary.metadata.storageKey === meta.storageKey) return primary.metadata.taskId;
        return;
    }
    if (meta.batchRootId) return meta.taskId;
    const version = currentMediaVersion(node);
    if (version?.source === "generate" && !version.generation?.size) return version.generation?.taskId;
}

/** 仅对当前生成版本提供等比例缩小，不裁切、放大或改写原件。 */
export function requestedImageDownload(node: CanvasNodeData, size = requestedImagePixels(node)) {
    const { naturalWidth: width, naturalHeight: height } = node.metadata ?? {};
    if (!size || !width || !height || !canDownscale(width, height, size)) return;
    if (!["png", "jpg", "webp"].includes(canvasMediaFileExtension(node))) return;
    return { size, actual: `${width}×${height}`, requested: size.join("×") };
}

export async function downloadImageConvertedToFormat({ storageKey, url, fileName, format, size }: { storageKey?: string; url?: string; fileName: string; format: ImageDownloadFormat; size?: ImagePixels }) {
    const session = captureUserSession();
    let source = url?.trim() || "";
    let releaseSource: (() => void) | undefined;
    if (!source || (!source.startsWith("data:") && !source.startsWith("blob:"))) {
        if (!storageKey?.trim()) throw new Error("媒体资源不存在");
        const blob = await getResourceBlob(storageKey, "browser-process", { imageDownload: true, signal: session.signal });
        if (!blob) throw new Error("媒体资源不存在");
        source = URL.createObjectURL(blob);
        releaseSource = () => URL.revokeObjectURL(source);
    }
    try {
        const picture = await loadRasterImage(source);
        if (size && !canDownscale(picture.naturalWidth, picture.naturalHeight, size)) throw new Error("原图尺寸已变化，无法按请求尺寸等比缩小");
        const canvas = document.createElement("canvas");
        canvas.width = size?.[0] ?? picture.naturalWidth;
        canvas.height = size?.[1] ?? picture.naturalHeight;
        const painter = canvas.getContext("2d");
        if (painter === null) throw new Error("浏览器无法创建图片处理画布");
        // jpeg 没有透明通道，先铺白底，避免透明像素转码后变成黑底。
        if (format === "jpeg") {
            painter.fillStyle = "#ffffff";
            painter.fillRect(0, 0, canvas.width, canvas.height);
        }
        if (size) painter.imageSmoothingQuality = "high";
        painter.drawImage(picture, 0, 0, canvas.width, canvas.height);
        const converted = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, CONVERTED_MIME[format], 0.92));
        if (!converted || converted.type !== CONVERTED_MIME[format]) throw new Error("图片格式转换失败");
        assertCurrentUserSession(session);
        const objectUrl = URL.createObjectURL(converted);
        try {
            startBrowserDownload(objectUrl, withFileExtension(fileName, CONVERTED_EXTENSION[format]));
        } finally {
            setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
        }
    } finally {
        releaseSource?.();
    }
}
