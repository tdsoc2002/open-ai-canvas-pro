import { CanvasNodeType, type CanvasNodeData, type Position, type ViewportTransform } from "@/types/canvas";
import { resourceIdFromStorageKey } from "@/lib/resource-storage-key";
import { intersectsCanvasBounds } from "./canvas-node-visibility";
import { canvasNodeBounds, type CanvasSpatialBounds } from "./canvas-spatial-index";
import { CANVAS_MAX_SCALE } from "./canvas-viewport";

export type CanvasNodeRenderLOD = "shell" | "preview" | "full";

const FIRST_PAINT_COUNT = 24;
const FULL_MEDIA_COUNT = 48;
const FULL_CONTROLS_EDGE = 768;
const THUMBNAIL_EDGE = 512;
const VIDEO_POSTER_EDGE = 400;

export function canvasImageVariant(lod: CanvasNodeRenderLOD, focused: boolean, layered: boolean) {
    return focused || (lod === "full" && layered) ? "original" : "thumbnail";
}

/** 图片原件和视频高清封面共用一个焦点，不在滚轮热路径读取 DOM 布局。 */
export function canvasZoomMediaTarget(nodes: readonly CanvasNodeData[], viewport: ViewportTransform, size: { width: number; height: number }, pointer: Position | null, selected?: CanvasNodeData) {
    const canFocus = (node?: CanvasNodeData): node is CanvasNodeData => {
        const meta = node?.metadata;
        if (node?.type === CanvasNodeType.Image) return Boolean(meta?.storageKey || meta?.content);
        return node?.type === CanvasNodeType.Video && !meta?.fileUpload && meta?.status !== "loading" && meta?.status !== "error" && Boolean(resourceIdFromStorageKey(meta?.storageKey));
    };
    const hitAt = (point: Position) => {
        const x = (point.x - viewport.x) / viewport.k;
        const y = (point.y - viewport.y) / viewport.k;
        const contains = (node: CanvasNodeData) => x >= node.position.x && y >= node.position.y && x < node.position.x + node.width && y < node.position.y + node.height;
        if (selected && contains(selected)) return selected;
        for (let index = nodes.length - 1; index >= 0; index -= 1) {
            if (contains(nodes[index])) return nodes[index];
        }
        return undefined;
    };
    if (pointer) {
        const hit = hitAt(pointer);
        if (canFocus(hit)) return hit;
    }

    // 落点在空白处、平移或恢复视口时，仍要为正在看的大图加载原件。
    const visibleArea = (node: CanvasNodeData) => {
        const left = viewport.x + node.position.x * viewport.k;
        const top = viewport.y + node.position.y * viewport.k;
        const width = Math.min(size.width, left + node.width * viewport.k) - Math.max(0, left);
        const height = Math.min(size.height, top + node.height * viewport.k) - Math.max(0, top);
        return width > 0 && height > 0 ? width * height : 0;
    };
    if (canFocus(selected) && visibleArea(selected)) return selected;
    const center = hitAt({ x: size.width / 2, y: size.height / 2 });
    if (canFocus(center)) return center;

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
    return largest;
}

export function canvasFocusNeedsOriginal(node: CanvasNodeData, scale: number, pixelRatio: number, retaining: boolean) {
    // 降级留出 20% 余量，避免临界点反复解码。
    const pixels = Math.max(node.width, node.height) * scale * pixelRatio;
    const edge = node.type === CanvasNodeType.Video ? VIDEO_POSTER_EDGE : THUMBNAIL_EDGE;
    return scale >= CANVAS_MAX_SCALE || pixels > edge * (retaining ? 0.8 : 1);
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

function canPreviewMedia(node: CanvasNodeData, scale: number) {
    if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video) return false;
    const meta = node.metadata;
    if (!meta || (!meta.content && !meta.storageKey) || meta.fileUpload || meta.status === "loading" || meta.status === "error") return false;
    if (meta.isBatchRoot || meta.imageLayer || meta.imageLayerGroup || meta.previsSceneId || meta.workflowKind) return false;
    return Math.max(node.width, node.height) * scale <= FULL_CONTROLS_EDGE;
}

export function planCanvasNodeMount(nodes: CanvasNodeData[], bounds: { view: CanvasSpatialBounds; enter: CanvasSpatialBounds }, scale: number, overview: boolean, activeNodeId: string | null) {
    const { view, enter } = bounds;
    const centerX = (view.left + view.right) / 2;
    const centerY = (view.top + view.bottom) / 2;
    const order = nodes.map((node) => {
        const rect = canvasNodeBounds(node);
        const inView = intersectsCanvasBounds(rect, view);
        const inEntry = inView || intersectsCanvasBounds(rect, enter);
        const dx = Math.max(0, rect.left - centerX, centerX - rect.right);
        const dy = Math.max(0, rect.top - centerY, centerY - rect.bottom);
        return { node, inView, inEntry, distance: dx * dx + dy * dy };
    });
    // 只排序挂载队列，绘制顺序仍由节点的层叠顺序决定。
    order.sort((a, b) => Number(b.inView) - Number(a.inView) || Number(b.inEntry) - Number(a.inEntry) || a.distance - b.distance);
    const immediateRenderNodeIds = new Set<string>();
    const renderNodeOrder: string[] = [];
    const nodeRenderLODById = new Map<string, CanvasNodeRenderLOD>();
    let fullMediaCount = 0;
    for (const { node, inView, inEntry } of order) {
        const active = node.id === activeNodeId;
        if (active || (inView && immediateRenderNodeIds.size < FIRST_PAINT_COUNT)) immediateRenderNodeIds.add(node.id);
        else renderNodeOrder.push(node.id);
        let lod = resolveCanvasNodeLOD(overview, inView, inEntry, active);
        // 密集媒体只限制完整控件的数量。预览继续显示同一张图片或视频封面，悬停、播放与编辑在节点内立即升级。
        if (lod === "full" && !active && canPreviewMedia(node, scale)) {
            if (++fullMediaCount > FULL_MEDIA_COUNT) lod = "preview";
        }
        nodeRenderLODById.set(node.id, lod);
    }
    return { immediateRenderNodeIds, renderNodeOrder, nodeRenderLODById };
}
