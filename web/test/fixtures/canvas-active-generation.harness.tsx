import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import type { CanvasNodeData } from "@/types/canvas";
import type { GenerationTask } from "@/services/api/task-center";

const dom = new Window({ url: "http://localhost/canvas/board" });
Reflect.deleteProperty(dom.Element.prototype, "animate");
dom.matchMedia = (() => Object.assign(new dom.EventTarget(), { matches: true })) as typeof dom.matchMedia;
for (const name of ["document", "navigator", "localStorage", "HTMLElement", "SVGElement", "Element", "Node", "MutationObserver", "ResizeObserver", "Event", "CustomEvent"] as const) {
    Object.defineProperty(globalThis, name, { value: dom[name], configurable: true, writable: true });
}
Object.assign(globalThis, {
    window: dom,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
});

const { act, useMemo, useRef, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { App } = await import("antd");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { CanvasActiveTaskPanel } = await import("@/components/canvas/canvas-active-task-panel");
const { LoadingContent } = await import("@/components/canvas/canvas-node-status-content");
const { useCanvasActiveTasks } = await import("@/pages/canvas/use-canvas-active-tasks");
const { useCanvasGeneration } = await import("@/pages/canvas/use-canvas-generation");
const { createCanvasStateWriter } = await import("@/lib/canvas/canvas-editor-state");
const { canvasThemes } = await import("@/lib/canvas-theme");
const { CanvasNodeType } = await import("@/types/canvas");
const { apiClient } = await import("@/services/api/request");
const userDataSync = await import("@/services/user-data-sync");

const originalAdapter = apiClient.defaults.adapter;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: InstanceType<typeof QueryClient>;

beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    apiClient.defaults.adapter = originalAdapter;
});
afterAll(() => dom.happyDOM.abort());

const time = "2026-12-15T00:00:00Z";
const queuedTask = (id: string): GenerationTask => ({ id, projectId: "board", type: "canvas_image", prompt: id, status: "queued", attempts: 1, createdAt: time, updatedAt: time });

async function waitForText(read: () => string | null | undefined, value: string) {
    const deadline = Date.now() + 1500;
    while (!read()?.includes(value) && Date.now() < deadline) await act(async () => Bun.sleep(10));
    expect(read()).toContain(value);
}

test("浮层显示 7 个进行中和 5 行，已展示任务结束后降为 6 个并补位", async () => {
    const tasks = Array.from({ length: 7 }, (_, i) => {
        const id = `Task ${i + 1}`;
        return { ...queuedTask(id), stage: id };
    });
    const first = tasks[0];
    const finished = Promise.withResolvers<void>();
    let firstTaskReads = 0;
    apiClient.defaults.adapter = async (request) => {
        const url = decodeURIComponent(request.url!);
        if (url === `/tasks/${first.id}` && ++firstTaskReads > 1) await finished.promise;
        const active = tasks.filter((task) => task.status === "queued" || task.status === "running");
        const data = url === "/tasks/active-summary" ? { total: active.length, tasks: active.slice(0, 5) } : tasks.find((task) => `/tasks/${task.id}` === url);
        expect(data).toBeDefined();
        return { config: request, status: 200, statusText: "OK", headers: {}, data: { code: 0, data } };
    };
    function Panel() {
        return <CanvasActiveTaskPanel {...useCanvasActiveTasks("board", true)} />;
    }
    const header = () => host.querySelector('[aria-controls="canvas-active-task-list"]');
    const list = () => host.querySelector("#canvas-active-task-list");
    try {
        await act(async () =>
            root.render(
                <QueryClientProvider client={client}>
                    <Panel />
                </QueryClientProvider>,
            ),
        );
        await waitForText(() => header()?.textContent, "7 个进行中");
        await act(async () => header()?.dispatchEvent(new Event("click", { bubbles: true })));
        expect(list()?.querySelectorAll("article")).toHaveLength(5);
        expect(list()?.textContent).not.toContain("Task 6");

        first.status = "succeeded";
        finished.resolve();
        await waitForText(() => header()?.textContent, "6 个进行中");
        expect(list()?.querySelectorAll("article")).toHaveLength(5);
        expect(list()?.textContent).toContain("Task 6");
        expect(list()?.textContent).not.toContain("Task 1");
    } finally {
        finished.resolve();
    }
});

test("打开画布后同步进来的超分节点从排队过渡到状态待确认、运行和成功", async () => {
    const task = { ...queuedTask("upscale-outside-panel"), serverDelivery: true, clientOperationId: "upscale-operation" };
    const pending: CanvasNodeData = {
        id: "upscale-node",
        type: CanvasNodeType.Image,
        title: "AI 超分",
        position: { x: 0, y: 0 },
        width: 320,
        height: 180,
        metadata: { status: "loading", taskId: task.id, taskStatus: "queued", serverDelivery: true, taskClientOperationId: task.clientOperationId },
    };
    const delivered: CanvasNodeData = { ...pending, metadata: { ...pending.metadata, status: "success", taskStatus: "succeeded", storageKey: "resource:upscaled" } };
    const failInitialRead = Promise.withResolvers<void>();
    const finishTask = Promise.withResolvers<void>();
    const deliverResult = Promise.withResolvers<void>();
    let reads = 0;
    const editor: { replaceNodes?: (nodes: CanvasNodeData[]) => void } = {};
    const refresh = spyOn(userDataSync, "refreshCanvasAfterAgent").mockImplementation(async () => {
        await deliverResult.promise;
        editor.replaceNodes!([delivered]);
        return undefined;
    });
    apiClient.defaults.adapter = async (request) => {
        expect(request.method).toBe("get");
        expect(request.url).toBe(`/tasks/${task.id}`);
        reads += 1;
        if (reads === 1) {
            await failInitialRead.promise;
            throw new Error("网络异常");
        }
        if (reads > 2) await finishTask.promise;
        return { config: request, status: 200, statusText: "OK", headers: {}, data: { code: 0, data: task } };
    };
    function Editor() {
        const [nodes, publish] = useState<CanvasNodeData[]>([]);
        const nodesRef = useRef(nodes);
        const setNodes = useMemo(() => createCanvasStateWriter(nodesRef, publish), [nodesRef]);
        useCanvasGeneration({ projectId: "board", projectLoaded: true, nodes, nodesRef, setNodes });
        editor.replaceNodes = setNodes;
        const node = nodes[0];
        if (!node) return null;
        return node.metadata?.status === "loading" ? <LoadingContent node={node} theme={canvasThemes.light} /> : <output>{node.metadata?.status}</output>;
    }
    try {
        await act(async () =>
            root.render(
                <QueryClientProvider client={client}>
                    <App>
                        <Editor />
                    </App>
                </QueryClientProvider>,
            ),
        );
        await act(async () => editor.replaceNodes!([pending]));
        expect(host.textContent).toContain("排队中");

        failInitialRead.resolve();
        await waitForText(() => host.textContent, "任务状态待确认");
        expect(host.textContent).not.toContain("排队中");

        task.status = "running";
        await act(async () => window.dispatchEvent(new Event("online")));
        await waitForText(() => host.textContent, "正在生成图片");
        expect(host.textContent).not.toContain("任务状态待确认");

        Object.assign(task, { status: "succeeded", canvasDelivery: { state: "confirmed", revision: 1 } });
        finishTask.resolve();
        await waitForText(() => host.textContent, "原件已保存，正在同步画布");
        deliverResult.resolve();
        await waitForText(() => host.querySelector("output")?.textContent, "success");
        expect(host.textContent).not.toContain("排队中");
        expect(refresh).toHaveBeenCalledWith("board", "sync");
    } finally {
        failInitialRead.resolve();
        finishTask.resolve();
        deliverResult.resolve();
        refresh.mockRestore();
    }
});
