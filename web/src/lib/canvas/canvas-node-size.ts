import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { CanvasNodeType, isBuiltinCanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export const MEDIA_NODE_MIN_SIZE = { width: 320, height: 180 } as const;
export const VIDEO_NODE_MAX_SIZE = { width: 560, height: 420 } as const;
export const IMAGE_NODE_MAX_SIZE = { width: 560, height: 360 } as const;

/** 图片预览以最大边界为准；最短边不能反过来撑大竖图或长图。 */
export function fitImageNodeSize(width: number, height: number, maxWidth: number = IMAGE_NODE_MAX_SIZE.width, maxHeight: number = IMAGE_NODE_MAX_SIZE.height) {
    const w = Number.isFinite(width) && width > 0 ? width : NODE_DEFAULT_SIZE[CanvasNodeType.Image].width;
    const h = Number.isFinite(height) && height > 0 ? height : NODE_DEFAULT_SIZE[CanvasNodeType.Image].height;
    const limit = Math.min(maxWidth / w, maxHeight / h);
    const scale = Math.min(limit, Math.max(Math.min(1, limit), 320 / Math.max(w, h)));
    return { width: w * scale, height: h * scale };
}

/** 异步产物回填只更新媒体；用户在等待期间确定的显示尺寸仍然有效。 */
export function preserveImageNodeSize(node: CanvasNodeData | null | undefined, suggested: { width: number; height: number }) {
    return node && (node.metadata?.manualSize || node.metadata?.locked || node.metadata?.freeResize) ? { width: node.width, height: node.height } : suggested;
}

/** 素材使用有界预览框，极宽文字/极窄装饰不能把整组撑大；文件比例由 object-contain 保留。 */
export function fitImageMaterialNodeSize(width: number, height: number) {
    const fitted = fitNodeSize(width, height, IMAGE_NODE_MAX_SIZE.width, IMAGE_NODE_MAX_SIZE.height, 0, 0);
    return { width: Math.max(MEDIA_NODE_MIN_SIZE.width, fitted.width), height: Math.max(MEDIA_NODE_MIN_SIZE.height, fitted.height) };
}

export function fitNodeSize(width: number, height: number, maxWidth: number = VIDEO_NODE_MAX_SIZE.width, maxHeight: number = VIDEO_NODE_MAX_SIZE.height, minWidth: number = MEDIA_NODE_MIN_SIZE.width, minHeight: number = MEDIA_NODE_MIN_SIZE.height) {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    // 媒体节点既要保留原始比例，也要给生成状态、操作按钮留下稳定的可读空间；竖屏媒体翻转长短边下限，避免被横屏最小宽度反向撑大。
    const preferredScale = Math.min(1, maxWidth / w, maxHeight / h);
    const isPortrait = h > w && minWidth > minHeight;
    const effectiveMinWidth = isPortrait ? minHeight : minWidth;
    const effectiveMinHeight = isPortrait ? minWidth : minHeight;
    const minimumScale = Math.max(effectiveMinWidth / w, effectiveMinHeight / h);
    const scale = Math.max(preferredScale, minimumScale);
    return { width: w * scale, height: h * scale };
}

export function nodeSizeFromRatio(size: string, baseWidth: number, baseHeight: number, image = false) {
    const raw = String(size || "").trim();
    const lower = raw.toLowerCase();
    if (!raw || lower === "auto" || lower === "adaptive") return null;
    let width = 0;
    let height = 0;
    const match = raw.match(/^(\d+(?:\.\d+)?)(?:x|:)(\d+(?:\.\d+)?)/i);
    if (match) {
        width = Number(match[1]);
        height = Number(match[2]);
    } else if (raw.includes("竖") || raw.includes("portrait") || raw.includes("9:16")) {
        width = 9;
        height = 16;
    } else if (raw.includes("横") || raw.includes("landscape") || raw.includes("16:9")) {
        width = 16;
        height = 9;
    } else if (raw.includes("(1:1)") || raw.includes("1:1") || raw.includes("square")) {
        width = 1;
        height = 1;
    } else if (raw.includes("3:4")) {
        width = 3;
        height = 4;
    } else if (raw.includes("4:3")) {
        width = 4;
        height = 3;
    } else if (raw.includes("2:3")) {
        width = 2;
        height = 3;
    } else if (raw.includes("3:2")) {
        width = 3;
        height = 2;
    }
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
    const ratio = width / Math.max(1, height);
    if (!image && (ratio < 0.25 || ratio > 4)) return { width: baseWidth, height: baseHeight };
    const candidateSize = ratio >= baseWidth / baseHeight ? { width: baseWidth, height: baseWidth / ratio } : { width: baseHeight * ratio, height: baseHeight };
    return image ? fitImageNodeSize(candidateSize.width, candidateSize.height, baseWidth, baseHeight) : fitNodeSize(candidateSize.width, candidateSize.height, baseWidth, baseHeight);
}

export function imageNodeSizeFromRatio(size: string, baseWidth: number = IMAGE_NODE_MAX_SIZE.width, baseHeight: number = IMAGE_NODE_MAX_SIZE.height) {
    return nodeSizeFromRatio(size, baseWidth, baseHeight, true);
}

export function videoNodeSizeFromDimensions(sourceWidth?: number, sourceHeight?: number) {
    if (!sourceWidth || !sourceHeight || !Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) || sourceWidth <= 1 || sourceHeight <= 1) return null;
    const upscale = Math.max(1, VIDEO_NODE_MAX_SIZE.width / sourceWidth, VIDEO_NODE_MAX_SIZE.height / sourceHeight);
    return fitNodeSize(sourceWidth * upscale, sourceHeight * upscale, VIDEO_NODE_MAX_SIZE.width, VIDEO_NODE_MAX_SIZE.height);
}

export function canvasVideoReferenceSize(node: CanvasNodeData | undefined) {
    if (!node || (!node.metadata?.content && !node.metadata?.storageKey)) return null;
    if (node.type === CanvasNodeType.Video) {
        return (
            videoNodeSizeFromDimensions(node.metadata.naturalWidth, node.metadata.naturalHeight) || videoNodeSizeFromDimensions(node.metadata.videoPreview?.width, node.metadata.videoPreview?.height) || videoNodeSizeFromDimensions(node.width, node.height)
        );
    }
    if (node.type === CanvasNodeType.Image) {
        return videoNodeSizeFromDimensions(node.metadata.naturalWidth, node.metadata.naturalHeight) || videoNodeSizeFromDimensions(node.width, node.height);
    }
    return null;
}

/** 视频节点比例与真实画面相差超过该比例时才重新适配；差得少的节点保持当前尺寸，避免重载时抖动。 */
const VIDEO_RATIO_TOLERANCE = 0.02;

/**
 * 让视频节点跟随真实画面比例。
 *
 * 占位框按生成参数或默认 16:9 创建；上游没回宽高、比例写成 adaptive 等情况下，
 * 竖屏视频会被塞进横向盒子。这里用量到的画面尺寸（或首帧尺寸）校正，
 * 手动拉过、自由比例或锁定的节点保持不动。只看比例：首帧可能是缩小后的图，
 * 先放大到最大预览框再适配，得到的节点尺寸与原视频一致。
 */
export function fitVideoNodeToSource(node: CanvasNodeData, sourceWidth?: number, sourceHeight?: number): CanvasNodeData {
    if (node.type !== CanvasNodeType.Video) return node;
    const metadata = node.metadata;
    if (metadata?.manualSize || metadata?.freeResize || metadata?.locked) return node;
    if (!sourceWidth || !sourceHeight || sourceWidth <= 1 || sourceHeight <= 1 || node.width <= 0 || node.height <= 0) return node;
    const sourceRatio = sourceWidth / sourceHeight;
    const withinMaxBounds = node.width <= VIDEO_NODE_MAX_SIZE.width && node.height <= VIDEO_NODE_MAX_SIZE.height;
    if (withinMaxBounds && Math.abs(node.width / node.height - sourceRatio) / sourceRatio <= VIDEO_RATIO_TOLERANCE) return node;
    const size = videoNodeSizeFromDimensions(sourceWidth, sourceHeight);
    if (!size) return node;
    return {
        ...node,
        width: size.width,
        height: size.height,
        position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 },
    };
}

export function ensureMediaNodeMinimumSize(node: CanvasNodeData) {
    if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video) return node;
    const title = node.title === "New Generation" ? "图片" : node.title === "Video" ? "视频" : node.title;
    if (node.type === CanvasNodeType.Image) {
        const metadata = node.metadata;
        // 手动尺寸、自由拉伸及锁定布局必须跨保存和重载保持不变。
        if (metadata?.manualSize || metadata?.freeResize || metadata?.locked) return title === node.title ? node : { ...node, title };
        const natural = metadata?.naturalWidth && metadata.naturalHeight ? (metadata.imageLayerMaterial ? fitImageMaterialNodeSize(metadata.naturalWidth, metadata.naturalHeight) : fitImageNodeSize(metadata.naturalWidth, metadata.naturalHeight)) : null;
        const size = natural || (!metadata?.content && metadata?.size ? imageNodeSizeFromRatio(metadata.size) : null) || (node.width > 0 && node.height > 0 ? fitImageNodeSize(node.width, node.height) : NODE_DEFAULT_SIZE[CanvasNodeType.Image]);
        if (size.width === node.width && size.height === node.height && title === node.title) return node;
        return { ...node, title, width: size.width, height: size.height, position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 } };
    }
    // 已有内容的视频按记录过的真实画面（或首帧）比例校正，未激活播放的节点重载后也不会继续横着显示竖屏视频。
    const metadata = node.metadata;
    if (metadata?.manualSize || metadata?.freeResize || metadata?.locked) return title === node.title ? node : { ...node, title };
    const source = metadata?.naturalWidth && metadata.naturalHeight ? { width: metadata.naturalWidth, height: metadata.naturalHeight } : { width: metadata?.videoPreview?.width, height: metadata?.videoPreview?.height };
    const hasVideoMedia = Boolean(metadata?.content || metadata?.storageKey);
    const fittedVideo = hasVideoMedia ? fitVideoNodeToSource(node, source.width, source.height) : node;
    let width = fittedVideo.width;
    let height = fittedVideo.height;
    const emptyStage = isBuiltinCanvasNodeType(node.type) ? NODE_DEFAULT_SIZE[node.type] : undefined;

    // 如果未完成节点（生成中/失败/空节点）指定了目标比例（如 3:4, 9:16），按目标比例保持占位框尺寸，不能强制变成 16:9 横屏。
    const targetSize = !hasVideoMedia && metadata?.size ? nodeSizeFromRatio(metadata.size, VIDEO_NODE_MAX_SIZE.width, VIDEO_NODE_MAX_SIZE.height) : null;
    if (targetSize) {
        width = targetSize.width;
        height = targetSize.height;
    } else if (!hasVideoMedia && emptyStage !== undefined && (width <= 0 || height <= 0)) {
        width = emptyStage.width;
        height = emptyStage.height;
    }
    const clampedVideoSize = fitNodeSize(width, height, VIDEO_NODE_MAX_SIZE.width, VIDEO_NODE_MAX_SIZE.height);
    width = clampedVideoSize.width;
    height = clampedVideoSize.height;
    if (width === node.width && height === node.height && title === node.title) return node;
    return {
        ...node,
        title,
        position: {
            x: node.position.x + node.width / 2 - width / 2,
            y: node.position.y + node.height / 2 - height / 2,
        },
        width,
        height,
    };
}
