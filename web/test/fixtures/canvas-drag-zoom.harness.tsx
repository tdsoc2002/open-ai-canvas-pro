import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { CanvasNodeData, ViewportTransform } from "@/types/canvas";

const dom = new Window({ url: "http://localhost/canvas/test" });
let frameId = 0;
const frames = new Map<number, FrameRequestCallback>();
Object.assign(globalThis, {
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    Element: dom.Element,
    HTMLElement: dom.HTMLElement,
    Node: dom.Node,
    Event: dom.Event,
    CustomEvent: dom.CustomEvent,
    MouseEvent: dom.MouseEvent,
    CSS: dom.CSS,
    ResizeObserver: dom.ResizeObserver,
    MutationObserver: dom.MutationObserver,
    requestAnimationFrame: (callback: FrameRequestCallback) => {
        frames.set(++frameId, callback);
        return frameId;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    IS_REACT_ACT_ENVIRONMENT: true,
});
const { act, useLayoutEffect, useRef, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { CanvasViewport } = await import("@/components/canvas/canvas-viewport");
const { useCanvasSelectionController } = await import("@/pages/canvas/use-canvas-selection-controller");
const { subscribeCanvasNodeDragPreview, observeCanvasGestureActive, setCanvasGestureActive, applyCanvasLiveViewport, applyCanvasNodeDragPreview, applyCanvasNodeSelectionPreview } = await import("@/lib/canvas/canvas-live-viewport");
const { MOUNT_BATCH_SIZE, useCanvasProgressiveNodeMount } = await import("@/pages/canvas/use-canvas-progressive-node-mount");
const { CanvasGestureRenderWindow } = await import("@/pages/canvas/canvas-gesture-render-window");
const { observeCanvasOverlayBounds } = await import("@/lib/canvas/canvas-overlay-layout");
const { buildCanvasSpatialIndex, canvasNodeBounds } = await import("@/lib/canvas/canvas-spatial-index");
const { CanvasNodeType } = await import("@/types/canvas");
const noop = () => {};
// happy-dom 的 WheelEvent 未初始化 MouseEvent 坐标，显式补齐浏览器会提供的字段。
function wheelAt(point: { x: number; y: number }, deltaY: number) {
    const event = new dom.WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY });
    Object.defineProperties(event, { clientX: { value: point.x }, clientY: { value: point.y }, ctrlKey: { value: true } });
    return event;
}

test("面板和工具栏共用一次测量，在相同提交中切换订阅不强制读取布局", async () => {
    const host = document.createElement("div");
    let reads = 0;
    let released = 0;
    let notify!: () => void;
    host.getBoundingClientRect = () => {
        reads++;
        return new dom.DOMRect(0, 0, 1440, 900) as DOMRect;
    };
    class Observer {
        constructor(measure: () => void) {
            notify = measure;
        }
        observe() {}
        disconnect() {
            released++;
        }
    }
    const previous = globalThis.ResizeObserver;
    Object.assign(globalThis, { ResizeObserver: Observer });
    const widths: number[] = [];
    const subscribe = () => observeCanvasOverlayBounds(host, ({ right }) => widths.push(right));
    try {
        const panel = subscribe();
        const toolbar = subscribe();
        expect(reads).toBe(0);
        notify();
        panel();
        toolbar();
        const next = subscribe();
        await Promise.resolve();
        expect(widths).toEqual([1428, 1428, 1428]);
        expect(reads).toBe(1);
        expect(released).toBe(0);
        next();
        await Promise.resolve();
        expect(released).toBe(1);
    } finally {
        globalThis.ResizeObserver = previous;
    }
});

test.each([
    ["full", MOUNT_BATCH_SIZE],
    ["preview", MOUNT_BATCH_SIZE * 3],
] as const)("%s 分批挂载等待前一批提交，慢帧减量，手势暂停，卸载取消后续帧", async (level, batchSize) => {
    const order = Array.from({ length: batchSize * 4 }, (_, index) => String(index));
    const levels = new Map(order.map((id) => [id, level] as const));
    const submitted: string[] = [];
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    let pending: Map<string, () => void>;
    function Harness() {
        const queue = useCanvasProgressiveNodeMount(order, false, levels);
        useLayoutEffect(() => {
            pending = queue;
            for (const id of order) queue.set(id, () => submitted.push(id));
            return () => queue.clear();
        }, [queue]);
        return null;
    }
    const tick = (now: number) => {
        const callbacks = [...frames.values()];
        frames.clear();
        callbacks.forEach((run) => run(now));
    };
    try {
        await act(async () => root.render(<Harness />));
        tick(100);
        expect(submitted).toEqual(order.slice(0, batchSize));
        tick(116);
        expect(submitted).toHaveLength(batchSize);
        submitted.forEach((id) => pending.delete(id));
        tick(140);
        const count = batchSize + Math.floor(batchSize / 2);
        expect(submitted).toEqual(order.slice(0, count));
        submitted.forEach((id) => pending.delete(id));
        setCanvasGestureActive(host, "canvasViewportInteracting", true);
        tick(156);
        expect(submitted).toHaveLength(count);
        setCanvasGestureActive(host, "canvasViewportInteracting", false);
        tick(210);
        expect(submitted.length).toBeGreaterThan(count);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
    expect(frames.size).toBe(0);
});

test("占位节点被实际内容替换后拖拽和框选继续命中新元素", () => {
    const host = document.createElement("div");
    const shell = document.createElement("div");
    shell.dataset.nodeId = "node";
    host.append(shell);
    document.body.append(host);
    const nodeIds = new Set(["node"]);
    const selection = { includeNodeIds: nodeIds, removeNodeIds: new Set<string>() };
    try {
        applyCanvasNodeDragPreview(host, { x: 0, y: 0, nodeIds });
        applyCanvasNodeSelectionPreview(host, selection);
        const node = document.createElement("div");
        node.dataset.nodeId = "node";
        shell.replaceWith(node);
        applyCanvasNodeDragPreview(host, { x: 12, y: -24, nodeIds });
        applyCanvasNodeSelectionPreview(host, selection);
        expect(node.style.translate).toBe("12px -24px");
        expect(node.dataset.canvasSelectionPreview).toBe("include");
        applyCanvasNodeDragPreview(host, null);
        applyCanvasNodeSelectionPreview(host, null);
        expect(node.style.translate).toBe("");
        expect(node.dataset.canvasSelectionPreview).toBeUndefined();
    } finally {
        host.remove();
    }
});

test("跨吸附线时只刷新绘制预览，松手提交最后的位置并清理手势", async () => {
    const nodes: CanvasNodeData[] = [100, 400].map((left) => ({ id: `node-${left}`, type: CanvasNodeType.Text, title: "镜头", position: { x: left, y: 100 }, width: 100, height: 80, metadata: {} }));
    let commits = 0;
    let written: CanvasNodeData[] | undefined;
    const guides: Array<number | undefined> = [];
    const activity: boolean[] = [];
    function Harness() {
        const containerRef = useRef<HTMLDivElement>(null);
        const controller = useCanvasSelectionController({
            containerRef,
            nodesRef: useRef(nodes),
            viewportRef: useRef({ x: 0, y: 0, k: 1 }),
            selectedNodeIdsRef: useRef(new Set<string>()),
            historyPausedRef: useRef(false),
            screenToCanvas: (x, y) => ({ x, y }),
            setNodes: (update) => {
                written = typeof update === "function" ? update(nodes) : update;
            },
            setSelectedNodeIds: noop,
            setSelectedConnectionId: noop,
            cancelPendingConnectionCreate: noop,
            onCanvasSelectionStart: noop,
            onNodeInteractionStart: noop,
            onNodeClick: noop,
            onDeselect: noop,
        });
        useLayoutEffect(() => {
            commits++;
        });
        useLayoutEffect(() => subscribeCanvasNodeDragPreview(containerRef.current!, (preview) => guides.push(preview?.guides?.vertical)), []);
        return (
            <div ref={containerRef} data-canvas-viewport>
                <div data-node-id="node-100" onMouseDown={(event) => controller.handleNodeMouseDown(event, "node-100")} />
            </div>
        );
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const stop = observeCanvasGestureActive(document, (active) => activity.push(active));
    try {
        await act(async () => root.render(<Harness />));
        const node = host.querySelector<HTMLElement>("[data-node-id]")!;
        await act(async () => node.dispatchEvent(new dom.MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 140, clientY: 140 })));
        const afterDown = commits;
        for (const clientX of [338, 441, 467, 443]) {
            await act(async () => {
                window.dispatchEvent(new dom.MouseEvent("mousemove", { clientX, clientY: 177 }));
                const pending = [...frames.values()];
                frames.clear();
                pending.forEach((callback) => callback(performance.now()));
            });
        }
        expect(guides.slice(-4)).toEqual([undefined, 400, undefined, 400]);
        expect(commits).toBe(afterDown);
        await act(async () => window.dispatchEvent(new dom.MouseEvent("mouseup", { clientX: 443, clientY: 177 })));
        expect(written?.[0].position).toEqual({ x: 400, y: 137 });
        expect(node.style.translate).toBe("");
        expect(activity).toEqual([false, true, false]);
    } finally {
        stop();
        await act(async () => root.unmount());
        host.remove();
    }
});

test.each([0.5, 1.2])("Ctrl+滚轮、多选拖拽和松手在初始缩放 %s 保持鼠标锚点", async (scale) => {
    let latestNodes: CanvasNodeData[] = [];
    let latestViewport: ViewportTransform = { x: 60, y: 40, k: scale };
    const original = [
        { x: 100, y: 160 },
        { x: 500, y: 600 },
    ];
    function Harness() {
        const containerRef = useRef<HTMLDivElement>(null);
        const [nodes, setNodes] = useState<CanvasNodeData[]>(original.map((position, i) => ({ id: `node-${i}`, type: CanvasNodeType.Text, title: `node-${i}`, position, width: 100, height: 80, metadata: {} })));
        latestNodes = nodes;
        const nodesRef = useRef(nodes);
        nodesRef.current = nodes;
        const [viewport, setViewport] = useState(latestViewport);
        const viewportRef = useRef(viewport);
        const selectedNodeIdsRef = useRef(new Set(["node-0", "node-1"]));
        const historyPausedRef = useRef(false);
        const controller = useCanvasSelectionController({
            containerRef,
            nodesRef,
            viewportRef,
            selectedNodeIdsRef,
            historyPausedRef,
            screenToCanvas: (x, y) => ({ x: (x - viewportRef.current.x) / viewportRef.current.k, y: (y - viewportRef.current.y) / viewportRef.current.k }),
            setNodes,
            setSelectedNodeIds: noop,
            setSelectedConnectionId: noop,
            cancelPendingConnectionCreate: noop,
            onCanvasSelectionStart: noop,
            onNodeInteractionStart: noop,
            onNodeClick: noop,
            onDeselect: noop,
        });
        const preview = (next: ViewportTransform) => {
            latestViewport = next;
            viewportRef.current = next;
        };
        return (
            <CanvasViewport
                containerRef={containerRef}
                viewport={viewport}
                onViewportPreviewChange={preview}
                onViewportChange={(next) => {
                    preview(next);
                    setViewport(next);
                }}
            >
                {nodes.map((node) => (
                    <div key={node.id} data-node-id={node.id} onMouseDown={(event) => controller.handleNodeMouseDown(event, node.id)}>
                        {node.title}
                    </div>
                ))}
            </CanvasViewport>
        );
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const flush = () => {
        const pending = [...frames.values()];
        frames.clear();
        pending.forEach((callback) => callback(performance.now()));
    };
    await act(async () => root.render(<Harness />));
    try {
        const node = host.querySelector<HTMLElement>('[data-node-id="node-0"]')!;
        const grab = { x: 20, y: 30 };
        let mouse = { x: 60 + 120 * scale, y: 40 + 190 * scale };
        await act(async () => node.dispatchEvent(new dom.MouseEvent("mousedown", { bubbles: true, button: 0, clientX: mouse.x, clientY: mouse.y })));
        expect(host.querySelector<HTMLElement>("[data-canvas-viewport]")?.dataset.canvasNodeDragging).toBe("true");
        mouse = { x: mouse.x + 110, y: mouse.y + 77 };
        await act(async () => {
            window.dispatchEvent(new dom.MouseEvent("mousemove", { clientX: mouse.x, clientY: mouse.y }));
            flush();
        });
        for (const deltaY of [-120, 120, -120]) {
            await act(async () => {
                const wheel = wheelAt(mouse, deltaY);
                node.dispatchEvent(wheel);
                expect(wheel.defaultPrevented).toBe(true);
                flush();
            });
            mouse = { x: mouse.x + 31, y: mouse.y + 19 };
            await act(async () => {
                window.dispatchEvent(new dom.MouseEvent("mousemove", { clientX: mouse.x, clientY: mouse.y }));
                flush();
            });
            const [dx, dy] = node.style.translate.split(" ").map(parseFloat);
            expect(node.style.translate, host.innerHTML).not.toBe("");
            expect(latestViewport.x + (original[0].x + dx + grab.x) * latestViewport.k).toBeCloseTo(mouse.x, 6);
            expect(latestViewport.y + (original[0].y + dy + grab.y) * latestViewport.k).toBeCloseTo(mouse.y, 6);
        }
        // 最后一次缩放后直接松手，不依赖补发 mousemove。
        await act(async () => {
            node.dispatchEvent(wheelAt(mouse, 120));
            flush();
        });
        await act(async () => window.dispatchEvent(new dom.MouseEvent("mouseup", { clientX: mouse.x, clientY: mouse.y })));
        expect(latestViewport.x + (latestNodes[0].position.x + grab.x) * latestViewport.k).toBeCloseTo(mouse.x, 6);
        expect(latestViewport.y + (latestNodes[0].position.y + grab.y) * latestViewport.k).toBeCloseTo(mouse.y, 6);
        expect(latestNodes[1].position.x - latestNodes[0].position.x).toBeCloseTo(400, 6);
        expect(latestNodes[1].position.y - latestNodes[0].position.y).toBeCloseTo(440, 6);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        frames.clear();
    }
});

test("平移中补入新视区，折返或结束后不累积预览节点", async () => {
    const nodes: CanvasNodeData[] = [1600, 1650, 3000].map((left) => ({ id: String(left), type: CanvasNodeType.Text, title: "镜头", position: { x: left, y: 60 }, width: 40, height: 30 }));
    const index = buildCanvasSpatialIndex(nodes.map((node) => ({ id: node.id, value: node, bounds: canvasNodeBounds(node) })));
    const connection = { connection: { id: "adjacent", fromNodeId: "1600", toNodeId: "1650" }, from: nodes[0], to: nodes[1] };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    let queryCount = 0;
    let pageCommits = 0;
    function Harness() {
        const containerRef = useRef<HTMLDivElement>(null);
        useLayoutEffect(() => {
            pageCommits++;
        });
        return (
            <CanvasGestureRenderWindow
                containerRef={containerRef}
                viewport={{ x: 0, y: 0, k: 1 }}
                size={{ width: 400, height: 200 }}
                connections={[]}
                filterConnections={(entries) => entries}
                query={(_view, bounds) => {
                    queryCount++;
                    const visible = index.query(bounds);
                    return { nodes: visible, connections: visible.includes(nodes[0]) ? [connection] : [] };
                }}
            >
                {(incoming, edges) => (
                    <div ref={containerRef} data-canvas-viewport>
                        {[...incoming.map((node) => node.id), ...edges.map((edge) => edge.connection.id)].join(",")}
                    </div>
                )}
            </CanvasGestureRenderWindow>
        );
    }
    try {
        await act(async () => root.render(<Harness />));
        const container = host.querySelector<HTMLDivElement>("[data-canvas-viewport]")!;
        const move = (x: number) => act(async () => applyCanvasLiveViewport(container, { x, y: 0, k: 1 }));
        await act(async () => setCanvasGestureActive(container, "canvasViewportInteracting", true));
        await move(-1400);
        expect(container.textContent).toBe("1600,1650,adjacent");
        await move(-1410);
        expect(queryCount).toBe(1);
        await move(-2800);
        expect(container.textContent).toBe("3000");
        await move(0);
        expect(container.textContent).toBe("");
        await move(-1400);
        await act(async () => setCanvasGestureActive(container, "canvasViewportInteracting", false));
        expect(container.textContent).toBe("");
        expect(pageCommits).toBe(1);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
