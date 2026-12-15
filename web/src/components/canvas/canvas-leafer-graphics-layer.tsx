import { useLayoutEffect, useRef, type RefObject } from "react";
import { Group, Leafer, Path, Rect, RenderEvent } from "leafer-ui";

import { canvasConnectionPath } from "@/components/canvas/canvas-connections";
import { CanvasConnectionDrafts } from "./canvas-connection-drafts";
import { useCanvasNodeResizeMotion } from "./canvas-node-resize-motion";
import type { CanvasNodeResizeMotion } from "@/lib/canvas/canvas-node-resize-motion";
import type { CanvasBatchConnectionPreview } from "@/lib/canvas/canvas-batch-connection";
import { agentConnectionEntranceDelay, prefersReducedMotion } from "@/lib/canvas/agent-canvas-entrance";
import { batchCellAnchor, type BatchScroll } from "@/lib/canvas/canvas-batch-references";
import { observeCanvasGestureActive, subscribeCanvasGraphicsViewportPreview, subscribeCanvasNodeDragPreview, subscribeCanvasSelectionPreview, type CanvasNodeDragPreview } from "@/lib/canvas/canvas-live-viewport";
import { calculateCanvasPreviewTransform, sameCanvasViewport, shouldRebaseCanvasRaster } from "@/lib/canvas/canvas-leafer-viewport";
import { offsetSelectedNodeBounds } from "@/lib/canvas/canvas-selection";
import { CANVAS_CONNECTION_STROKE_WIDTH, type CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasDisplayConnection, CanvasNodeData, ConnectionHandle, Position, SelectionBox, ViewportTransform } from "@/types/canvas";

type NodeBounds = { left: number; top: number; width: number; height: number; count: number } | null;

type CanvasLeaferGraphicsLayerProps = {
    containerRef: RefObject<HTMLDivElement | null>;
    viewport: ViewportTransform;
    theme: CanvasTheme;
    displayConnections: CanvasDisplayConnection[];
    scriptScrollTopById: Record<string, number>;
    batchScrollById?: Record<string, BatchScroll>;
    connectingParams: ConnectionHandle | null;
    batchConnectionPreview: CanvasBatchConnectionPreview | null;
    mouseWorld: Position;
    nodeById: Map<string, CanvasNodeData>;
    selectionBox: SelectionBox | null;
    selectedNodeBounds: NodeBounds;
};

type LeaferScene = {
    leafer: Leafer;
    world: Group;
    host: HTMLDivElement;
    targetViewport: ViewportTransform;
    rasterViewport: ViewportTransform;
};

type UnderlayScene = LeaferScene & {
    resizeMotion: CanvasNodeResizeMotion | null;
    connections: Group;
    connectionEntries: Map<string, ConnectionSceneEntry>;
    connectionIdsByNodeId: Map<string, Set<string>>;
    dragPreview: CanvasNodeDragPreview | null;
    dragPreviewConnectionIds: Set<string>;
};

type ConnectionSceneEntry = {
    resizeMotion: CanvasNodeResizeMotion | null;
    path: Path;
    connection: CanvasDisplayConnection["connection"];
    from: CanvasNodeData;
    to: CanvasNodeData;
    signature: string;
};

type OverlayScene = LeaferScene & {
    selection: Rect;
    selectionBounds: Rect;
    guides: Path;
    dragPreview: CanvasNodeDragPreview | null;
};

export function CanvasLeaferGraphicsLayer(props: CanvasLeaferGraphicsLayerProps) {
    const resizeMotion = useCanvasNodeResizeMotion();
    const underlayHostRef = useRef<HTMLDivElement>(null);
    const overlayHostRef = useRef<HTMLDivElement>(null);
    const underlayRef = useRef<UnderlayScene | null>(null);
    const overlayRef = useRef<OverlayScene | null>(null);
    const viewportRef = useRef(props.viewport);
    const containerSizeRef = useRef({ width: 1, height: 1 });
    const propsRef = useRef(props);
    propsRef.current = props;

    useLayoutEffect(() => {
        const underlayHost = underlayHostRef.current;
        const overlayHost = overlayHostRef.current;
        // 子组件 layout effect 可能早于父层 ref 对外可见，host 的直接父元素才是此刻最可靠的画布容器。
        const container = (props.containerRef.current || underlayHost?.parentElement) as HTMLDivElement | null;
        if (!underlayHost || !overlayHost || !container) return;

        const underlay = createUnderlayScene(underlayHost, resizeMotion);
        const overlay = createOverlayScene(overlayHost);
        containerSizeRef.current = { width: Math.max(1, container.clientWidth), height: Math.max(1, container.clientHeight) };
        underlayRef.current = underlay;
        overlayRef.current = overlay;
        const stopUnderlay = trackSceneRaster(underlay, viewportRef);
        const stopOverlay = trackSceneRaster(overlay, viewportRef);

        const resize = () => {
            const rect = container.getBoundingClientRect();
            containerSizeRef.current = { width: Math.max(1, rect.width), height: Math.max(1, rect.height) };
            const size = { ...containerSizeRef.current, pixelRatio: canvasPixelRatio() };
            underlay.leafer.resize(size);
            overlay.leafer.resize(size);
            syncGuidePath(overlay, overlay.targetViewport, size.width, size.height);
        };
        const resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(container);
        window.addEventListener("resize", resize);
        const unsubscribe = subscribeCanvasGraphicsViewportPreview(container, (next) => {
            viewportRef.current = next;
            syncViewport(next, container.dataset.canvasViewportInteracting === "true", containerSizeRef.current, underlay, overlay, propsRef.current);
        });
        // 缩放后又回到原位时，React 可能复用已提交的视口对象。
        const stopGesture = observeCanvasGestureActive(container.ownerDocument, (active) => {
            if (!active) syncViewport(viewportRef.current, false, containerSizeRef.current, underlay, overlay, propsRef.current);
        });
        const unsubscribeSelection = subscribeCanvasSelectionPreview(container, (selection) => {
            syncSelection(overlay.selection, selection, propsRef.current.theme);
        });
        const unsubscribeNodeDrag = subscribeCanvasNodeDragPreview(container, (preview) => {
            applyConnectionDragPreview(underlay, propsRef.current, preview);
            const previous = overlay.dragPreview?.guides;
            overlay.dragPreview = preview;
            if (previous?.vertical !== preview?.guides?.vertical || previous?.horizontal !== preview?.guides?.horizontal) {
                if (!previous && preview?.guides) syncOverlayViewport(overlay, viewportRef.current, containerSizeRef.current, propsRef.current);
                else syncGuidePath(overlay, overlay.targetViewport, containerSizeRef.current.width, containerSizeRef.current.height);
            }
            syncLiveSelectionBounds(overlay, propsRef.current, overlay.targetViewport.k);
        });
        const unsubscribeResize = resizeMotion?.subscribe((nodeId) => {
            // 只刷新这个节点的相邻连线，不重建整张图的连接索引。
            for (const connectionId of underlay.connectionIdsByNodeId.get(nodeId) || []) {
                const entry = underlay.connectionEntries.get(connectionId);
                if (entry) syncConnectionPath(entry, propsRef.current, underlay.dragPreview);
            }
        });
        resize();

        return () => {
            unsubscribe();
            stopGesture();
            stopUnderlay();
            stopOverlay();
            unsubscribeSelection();
            unsubscribeNodeDrag();
            unsubscribeResize?.();
            resizeObserver.disconnect();
            window.removeEventListener("resize", resize);
            underlay.leafer.destroy(true);
            overlay.leafer.destroy(true);
            underlayRef.current = null;
            overlayRef.current = null;
        };
    }, [props.containerRef, resizeMotion]);

    useLayoutEffect(() => {
        const underlay = underlayRef.current;
        if (!underlay) return;
        const wasEmpty = !underlay.connectionEntries.size;
        rebuildConnections(underlay, props);
        if (wasEmpty && underlay.connectionEntries.size) setWorldViewport(underlay, viewportRef.current);
    }, [props.displayConnections, props.scriptScrollTopById, props.batchScrollById, props.theme]);

    useLayoutEffect(() => {
        const overlay = overlayRef.current;
        if (!overlay) return;
        overlay.selection.visible = Boolean(props.selectionBox);
        if (props.selectionBox) syncSelection(overlay.selection, props.selectionBox, props.theme);
        overlay.selectionBounds.visible = Boolean(props.selectedNodeBounds && !props.selectionBox);
        if (props.selectionBox || props.selectedNodeBounds || overlay.dragPreview?.guides) syncOverlayViewport(overlay, viewportRef.current, containerSizeRef.current, props);
    }, [props.selectedNodeBounds, props.selectionBox, props.theme]);

    useLayoutEffect(() => {
        const underlay = underlayRef.current;
        const overlay = overlayRef.current;
        if (!underlay || !overlay) return;
        viewportRef.current = props.viewport;
        syncViewport(props.viewport, false, containerSizeRef.current, underlay, overlay, props);
    }, [props.containerRef, props.viewport]);

    return (
        <>
            <div ref={underlayHostRef} data-canvas-leafer-underlay className="pointer-events-none absolute inset-0 z-0 overflow-hidden" aria-hidden />
            <div ref={overlayHostRef} data-canvas-leafer-overlay className="pointer-events-none absolute inset-0 z-[var(--z-canvas-overlay)] overflow-hidden" aria-hidden />
            <CanvasConnectionDrafts {...props} />
        </>
    );
}

function createScene(host: HTMLDivElement): LeaferScene {
    const leafer = new Leafer({ view: host, width: 1, height: 1, pixelRatio: canvasPixelRatio(), fill: "transparent", hittable: false, smooth: true });
    const world = new Group({ hittable: false });
    leafer.add(world);
    const viewport = { x: 0, y: 0, k: 1 };
    return { leafer, world, host, targetViewport: viewport, rasterViewport: viewport };
}

function createUnderlayScene(host: HTMLDivElement, resizeMotion: CanvasNodeResizeMotion | null): UnderlayScene {
    const scene = createScene(host);
    const connections = new Group({ hittable: false });
    scene.world.add(connections);
    return { ...scene, resizeMotion, connections, connectionEntries: new Map(), connectionIdsByNodeId: new Map(), dragPreview: null, dragPreviewConnectionIds: new Set() };
}

function createOverlayScene(host: HTMLDivElement): OverlayScene {
    const scene = createScene(host);
    const selection = new Rect({ visible: false, hittable: false });
    const selectionBounds = new Rect({ visible: false, hittable: false, fill: "transparent" });
    const guides = new Path({ visible: false, hittable: false });
    scene.world.add(selection);
    scene.world.add(selectionBounds);
    scene.world.add(guides);
    return { ...scene, selection, selectionBounds, guides, dragPreview: null };
}

const AGENT_CONNECTION_FADE_MS = 360;

/** Agent 刚建的连线在两端节点入场后淡入；之后的路径同步会照常写回常规透明度。 */
function fadeInAgentConnection(path: Path, delay: number) {
    const target = typeof path.opacity === "number" ? path.opacity : 0.8;
    path.opacity = 0;
    const start = performance.now() + delay;
    const step = (time: number) => {
        if (!path.parent) return;
        const progress = Math.min(1, Math.max(0, (time - start) / AGENT_CONNECTION_FADE_MS));
        path.opacity = target * progress;
        if (progress < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
}

function rebuildConnections(scene: UnderlayScene, props: CanvasLeaferGraphicsLayerProps) {
    const nextIds = new Set(props.displayConnections.map(({ connection }) => connection.id));
    for (const [connectionId, entry] of scene.connectionEntries) {
        if (nextIds.has(connectionId)) continue;
        entry.path.remove();
        scene.connectionEntries.delete(connectionId);
    }

    scene.connectionIdsByNodeId.clear();
    const previewIds = scene.dragPreview ? scene.dragPreview.nodeIds : null;
    for (const { connection, from, to } of props.displayConnections) {
        const signature = connectionSceneSignature(connection, from, to, props);
        let entry = scene.connectionEntries.get(connection.id);
        let entranceDelay: number | null = null;
        if (!entry) {
            const path = new Path({ hittable: false });
            scene.connections.add(path);
            entry = { path, connection, from, to, resizeMotion: scene.resizeMotion, signature: "" };
            scene.connectionEntries.set(connection.id, entry);
            entranceDelay = agentConnectionEntranceDelay(connection.id);
        }
        entry.connection = connection;
        entry.from = from;
        entry.to = to;
        if (entry.signature !== signature || scene.dragPreview) {
            syncConnectionPath(entry, props, scene.dragPreview, previewIds);
            entry.signature = signature;
        }
        if (entranceDelay !== null && !prefersReducedMotion()) fadeInAgentConnection(entry.path, entranceDelay);
        for (const nodeId of [from.id, to.id]) {
            const connectionIds = scene.connectionIdsByNodeId.get(nodeId) || new Set<string>();
            connectionIds.add(connection.id);
            scene.connectionIdsByNodeId.set(nodeId, connectionIds);
        }
    }

    scene.dragPreviewConnectionIds = collectPreviewConnectionIds(scene, scene.dragPreview);
}

function connectionSceneSignature(connection: CanvasDisplayConnection["connection"], from: CanvasNodeData, to: CanvasNodeData, props: CanvasLeaferGraphicsLayerProps) {
    const fromCell = batchCellAnchor(from, connection.fromHandleId, props.batchScrollById?.[from.id]);
    const toCell = batchCellAnchor(to, connection.toHandleId, props.batchScrollById?.[to.id]);
    return [
        connection.id,
        connection.fromNodeId,
        connection.toNodeId,
        connection.fromHandleId || "",
        connection.toHandleId || "",
        from.id,
        from.position.x,
        from.position.y,
        from.width,
        from.height,
        to.id,
        to.position.x,
        to.position.y,
        to.width,
        to.height,
        props.scriptScrollTopById[from.id] || 0,
        props.scriptScrollTopById[to.id] || 0,
        fromCell?.x,
        fromCell?.y,
        toCell?.x,
        toCell?.y,
        props.theme.connection.stroke,
    ].join("|");
}

function syncConnectionPath(entry: ConnectionSceneEntry, props: CanvasLeaferGraphicsLayerProps, preview: CanvasNodeDragPreview | null, previewIds: ReadonlySet<string> | null = preview?.nodeIds || null) {
    const from = translatePreviewNode(entry.resizeMotion?.resolveNode(entry.from) || entry.from, previewIds, preview);
    const to = translatePreviewNode(entry.resizeMotion?.resolveNode(entry.to) || entry.to, previewIds, preview);
    entry.path.set({
        path: canvasConnectionPath(entry.connection, from, to, props.scriptScrollTopById[entry.from.id] || 0, props.scriptScrollTopById[entry.to.id] || 0, props.batchScrollById?.[entry.from.id], props.batchScrollById?.[entry.to.id]).pathD,
        stroke: props.theme.connection.stroke,
        strokeWidth: CANVAS_CONNECTION_STROKE_WIDTH,
        strokeScaleFixed: true,
        strokeCap: "round",
        opacity: 0.8,
        hittable: false,
    });
}

function translatePreviewNode(node: CanvasNodeData, previewIds: ReadonlySet<string> | null, preview: CanvasNodeDragPreview | null) {
    if (!preview || !previewIds?.has(node.id) || (preview.x === 0 && preview.y === 0)) return node;
    return { ...node, position: { x: node.position.x + preview.x, y: node.position.y + preview.y } };
}

function collectPreviewConnectionIds(scene: UnderlayScene, preview: CanvasNodeDragPreview | null) {
    const connectionIds = new Set<string>();
    if (!preview) return connectionIds;
    for (const nodeId of preview.nodeIds) {
        scene.connectionIdsByNodeId.get(nodeId)?.forEach((connectionId) => connectionIds.add(connectionId));
    }
    return connectionIds;
}

function applyConnectionDragPreview(scene: UnderlayScene, props: CanvasLeaferGraphicsLayerProps, preview: CanvasNodeDragPreview | null) {
    const affectedConnectionIds = new Set(scene.dragPreviewConnectionIds);
    const previewIds = preview?.nodeIds || null;
    collectPreviewConnectionIds(scene, preview).forEach((connectionId) => affectedConnectionIds.add(connectionId));
    scene.dragPreview = preview;
    scene.dragPreviewConnectionIds = collectPreviewConnectionIds(scene, preview);
    for (const connectionId of affectedConnectionIds) {
        const entry = scene.connectionEntries.get(connectionId);
        if (!entry) continue;
        syncConnectionPath(entry, props, preview, previewIds);
    }
}

function syncSelection(rect: Rect, selection: SelectionBox, theme: CanvasTheme) {
    rect.set({
        x: Math.min(selection.startWorldX, selection.currentWorldX),
        y: Math.min(selection.startWorldY, selection.currentWorldY),
        width: Math.abs(selection.currentWorldX - selection.startWorldX),
        height: Math.abs(selection.currentWorldY - selection.startWorldY),
        fill: theme.canvas.selectionFill,
        stroke: theme.node.label,
        opacity: selection.hitMode === "intersect" ? 0.82 : 0.68,
    });
}

function syncViewport(viewport: ViewportTransform, interacting: boolean, size: { width: number; height: number }, underlay: UnderlayScene, overlay: OverlayScene, props: CanvasLeaferGraphicsLayerProps) {
    if (underlay.connectionEntries.size) {
        if (!interacting || shouldRebaseCanvasRaster(viewport, underlay.targetViewport, size)) setWorldViewport(underlay, viewport);
        applyScenePreview(underlay, viewport);
    }
    if (props.selectionBox || props.selectedNodeBounds || overlay.dragPreview?.guides) {
        if (!sameCanvasViewport(viewport, overlay.targetViewport) && (!interacting || shouldRebaseCanvasRaster(viewport, overlay.targetViewport, size))) {
            syncOverlayViewport(overlay, viewport, size, props);
        }
        applyScenePreview(overlay, viewport);
    }
}

function setWorldViewport(scene: LeaferScene, viewport: ViewportTransform) {
    if (sameCanvasViewport(scene.targetViewport, viewport)) return;
    scene.targetViewport = viewport;
    const scale = Math.max(viewport.k, 0.05);
    scene.world.set({ x: viewport.x, y: viewport.y, scaleX: scale, scaleY: scale });
}

function syncOverlayViewport(overlay: OverlayScene, viewport: ViewportTransform, size: { width: number; height: number }, props: CanvasLeaferGraphicsLayerProps) {
    setWorldViewport(overlay, viewport);
    const scale = Math.max(viewport.k, 0.05);
    if (props.selectionBox) {
        overlay.selection.set({ strokeWidth: 1 / scale, cornerRadius: 2 / scale, dashPattern: [4 / scale, 4 / scale] });
    } else if (props.selectedNodeBounds) {
        syncLiveSelectionBounds(overlay, props, scale);
        overlay.selectionBounds.set({ strokeWidth: 1 / scale, cornerRadius: 2 / scale, dashPattern: [4 / scale, 4 / scale], opacity: 0.68 });
    }
    if (overlay.dragPreview?.guides) {
        overlay.guides.set({ stroke: props.theme.accent.primary, strokeWidth: 1 / scale, dashPattern: [5 / scale, 5 / scale], opacity: 0.72 });
        syncGuidePath(overlay, viewport, size.width, size.height);
    }
}

function trackSceneRaster(scene: UnderlayScene | OverlayScene, viewportRef: RefObject<ViewportTransform>) {
    // 两层各自异步出帧。只有实际画完，才能把 CSS 变换的基准从旧画面切到新画面。
    const onRender = () => {
        const visible = "connectionEntries" in scene ? scene.connectionEntries.size : scene.selection.visible || scene.selectionBounds.visible || scene.guides.visible;
        if (visible && scene.rasterViewport === scene.targetViewport) return;
        scene.rasterViewport = scene.targetViewport;
        applyScenePreview(scene, visible ? viewportRef.current : scene.targetViewport);
    };
    scene.leafer.on(RenderEvent.AFTER, onRender);
    return () => scene.leafer.off(RenderEvent.AFTER, onRender);
}

function applyScenePreview({ host, rasterViewport }: LeaferScene, viewport: ViewportTransform) {
    if (sameCanvasViewport(viewport, rasterViewport)) {
        if (!host.dataset.canvasLeaferPreview) return;
        host.style.transform = "";
        host.style.transformOrigin = "";
        host.style.willChange = "";
        delete host.dataset.canvasLeaferPreview;
        return;
    }
    if (!host.dataset.canvasLeaferPreview) {
        host.style.transformOrigin = "0 0";
        host.style.willChange = "transform";
        host.dataset.canvasLeaferPreview = "true";
    }
    const { ratio, x, y } = calculateCanvasPreviewTransform(viewport, rasterViewport);
    host.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${ratio})`;
}

function liveSelectedNodeBounds(bounds: NonNullable<NodeBounds>, preview: CanvasNodeDragPreview | null) {
    return offsetSelectedNodeBounds(bounds, preview);
}

function syncLiveSelectionBounds(scene: OverlayScene, props: CanvasLeaferGraphicsLayerProps, viewportScale: number) {
    const bounds = props.selectedNodeBounds;
    const selection = props.selectionBox;
    scene.selectionBounds.visible = Boolean(bounds && !selection);
    if (!bounds || selection) return;
    syncSelectionBounds(scene.selectionBounds, liveSelectedNodeBounds(bounds, scene.dragPreview), viewportScale);
    scene.selectionBounds.stroke = props.theme.node.label;
}

function syncSelectionBounds(rect: Rect, bounds: NonNullable<NodeBounds>, viewportScale: number) {
    const padding = 12 / Math.max(viewportScale, 0.05);
    rect.set({
        x: bounds.left - padding,
        y: bounds.top - padding,
        width: bounds.width + padding * 2,
        height: bounds.height + padding * 2,
    });
}

function syncGuidePath(overlay: OverlayScene, viewport: ViewportTransform, width: number, height: number) {
    const guides = overlay.dragPreview?.guides;
    if (guides?.vertical === undefined && guides?.horizontal === undefined) {
        overlay.guides.visible = false;
        return;
    }
    const scale = Math.max(viewport.k, 0.05);
    const left = -viewport.x / scale;
    const top = -viewport.y / scale;
    const right = left + width / scale;
    const bottom = top + height / scale;
    const commands: string[] = [];
    if (typeof guides.vertical === "number") commands.push(`M ${guides.vertical} ${top} L ${guides.vertical} ${bottom}`);
    if (typeof guides.horizontal === "number") commands.push(`M ${left} ${guides.horizontal} L ${right} ${guides.horizontal}`);
    overlay.guides.set({ visible: true, path: commands.join(" ") });
}

function canvasPixelRatio() {
    return Math.min(3, Math.max(1, window.devicePixelRatio || 1));
}
