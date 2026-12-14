import { CanvasNodeType, type CanvasNodeData, type Position, type ViewportTransform } from "@/types/canvas";
import { resourceIdFromStorageKey } from "@/lib/resource-storage-key";
import { CANVAS_MAX_SCALE } from "./canvas-viewport";

export type CanvasNodeRenderLOD = "shell" | "preview" | "full";

const VIDEO_POSTER_EDGE = 400;

/** 只为焦点视频请求高清封面，不在滚轮热路径读取 DOM 布局。 */
export function canvasZoomVideoTarget(nodes: readonly CanvasNodeData[], viewport: ViewportTransform, size: { width: number; height: number }, pointer: Position | null, selected?: CanvasNodeData) {
    const canFocus = (node?: CanvasNodeData): node is CanvasNodeData => {
        const meta = node?.metadata;
        // 用户正在查看图片时，不能转而为旁边的视频请求高清首帧。
        if (node?.type === CanvasNodeType.Image) return Boolean(meta?.storageKey || meta?.content);
        return node?.type === CanvasNodeType.Video && !meta?.fileUpload && meta?.status !== "loading" && meta?.status !== "error" && Boolean(resourceIdFromStorageKey(meta?.storageKey));
    };
    const hitAt = (point: Position) => {
        const x = (point.x - viewport.x) / viewport.k;
        const y = (point.y - viewport.y) / viewport.k;
        const contains = (node: CanvasNodeData) => x >= node.position.x && y >= node.position.y && x < node.position.x + node.width && y < node.position.y + node.height;
        return selected && contains(selected) ? selected : nodes.findLast(contains);
    };
    if (pointer) {
        const hit = hitAt(pointer);
        if (canFocus(hit)) return hit.type === CanvasNodeType.Video ? hit : null;
    }

    // 落点在空白处、平移或恢复视口时，仍要为正在看的视频加载高清封面。
    const visibleArea = (node: CanvasNodeData) => {
        const left = viewport.x + node.position.x * viewport.k;
        const top = viewport.y + node.position.y * viewport.k;
        const width = Math.min(size.width, left + node.width * viewport.k) - Math.max(0, left);
        const height = Math.min(size.height, top + node.height * viewport.k) - Math.max(0, top);
        return width > 0 && height > 0 ? width * height : 0;
    };
    if (canFocus(selected) && visibleArea(selected)) return selected.type === CanvasNodeType.Video ? selected : null;
    const center = hitAt({ x: size.width / 2, y: size.height / 2 });
    if (canFocus(center)) return center.type === CanvasNodeType.Video ? center : null;

    let largest: CanvasNodeData | null = null;
    let largestArea = 0;
    for (const node of nodes) {
        if (!canFocus(node)) continue;
        const area = visibleArea(node);
        if (area > largestArea) {
            largest = node;
            largestArea = area;
        }
    }
    return largest?.type === CanvasNodeType.Video ? largest : null;
}

export function canvasVideoNeedsHDPoster(node: CanvasNodeData, scale: number, pixelRatio: number, retaining: boolean) {
    // 降级留出 20% 余量，避免临界点反复解码。
    const pixels = Math.max(node.width, node.height) * scale * pixelRatio;
    return scale >= CANVAS_MAX_SCALE || pixels > VIDEO_POSTER_EDGE * (retaining ? 0.8 : 1);
}

// Hysteresis prevents mounting/unmounting editors around the overview boundary.
export function canvasOverviewMode(scale: number, previous: boolean) {
    return previous ? scale < 0.27 : scale < 0.23;
}

export function resolveCanvasNodeLOD(overview: boolean, inView: boolean, inEntry: boolean, editing: boolean): CanvasNodeRenderLOD {
    if (editing) return "full";
    if (inView) return overview ? "preview" : "full";
    return inEntry ? "preview" : "shell";
}
