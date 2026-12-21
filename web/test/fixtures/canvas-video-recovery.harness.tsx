import { afterAll, beforeEach, afterEach, expect, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import type { CanvasNodeData } from "@/types/canvas";

const dom = new Window({ url: "http://localhost/canvas/board" });
// happy-dom 取消原生动画会抛出未捕获的 AbortError，使用 Motion 自带的无 WAAPI 路径。
Reflect.deleteProperty(dom.Element.prototype, "animate");
for (const name of [
    "document",
    "navigator",
    "localStorage",
    "HTMLElement",
    "HTMLInputElement",
    "SVGElement",
    "Element",
    "ShadowRoot",
    "Node",
    "NodeFilter",
    "MutationObserver",
    "ResizeObserver",
    "Event",
    "CustomEvent",
    "MouseEvent",
    "Document",
    "DocumentFragment",
] as const) {
    Object.defineProperty(globalThis, name, { value: dom[name], configurable: true, writable: true });
}
Object.assign(globalThis, {
    window: dom,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
});

const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { App } = await import("antd");
const { MemoryRouter } = await import("react-router");
const { default: TasksPage } = await import("@/pages/tasks");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { CanvasSyncStatus } = await import("@/pages/canvas/canvas-sync-status");
const { useSyncProgressStore } = await import("@/stores/use-sync-progress-store");
const { CanvasWorkspacePanel } = await import("@/components/canvas/canvas-workspace-panel");
const { canvasWorkspaceTasksKey } = await import("@/pages/canvas/use-canvas-workspace-tasks");
const { useCanvasUpload } = await import("@/pages/canvas/use-canvas-upload");
const { observeGenerationTaskStatus } = await import("@/services/generation-completion-tracker");
const { apiClient } = await import("@/services/api/request");
const { useUserStore } = await import("@/stores/use-user-store");
const { setActiveUserScope } = await import("@/lib/user-scope");

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const originalAdapter = apiClient.defaults.adapter;
beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
});
afterEach(async () => {
    await act(async () => {
        root.unmount();
    });
    container.remove();
    apiClient.defaults.adapter = originalAdapter;
});
afterAll(() => dom.happyDOM.abort());

test("批量保存只在云端版本停滞时提示超时，继续确认新版本后恢复同步状态", async () => {
    const set = useSyncProgressStore.getState().setProjectProgress;
    const timer = spyOn(window, "setTimeout");
    const delays = () => timer.mock.calls.filter((args) => args[1] === 15_000);
    try {
        set("bulk-test", { phase: "saving", cloudRevision: 7 });
        await act(async () => root.render(<CanvasSyncStatus projectId="bulk-test" />));
        const expire = delays()[0]![0] as () => void;
        await act(async () => expire());
        expect(container.innerHTML).toContain("canvas-sync-status-trigger--warning");
        await act(async () => set("bulk-test", { completed: 9 }));
        expect(delays()).toHaveLength(1);
        expect(container.innerHTML).toContain("canvas-sync-status-trigger--warning");
        await act(async () => set("bulk-test", { cloudRevision: 8 }));
        expect(delays()).toHaveLength(2);
        expect(container.innerHTML).toContain("canvas-sync-status-spinner");
        expect(container.innerHTML).not.toContain("canvas-sync-status-trigger--warning");
    } finally {
        timer.mockRestore();
        await act(async () => set("bulk-test", null));
    }
});

test("同步错误显示原因，本机落盘不能掩盖云端失败，保存完成才清除提示", async () => {
    const setProgress = useSyncProgressStore.getState().setProjectProgress;
    try {
        setProgress("status-test", { phase: "pending", errorKind: "resources", message: "本地媒体不存在，请重新添加" });
        await act(async () => {
            root.render(<CanvasSyncStatus projectId="status-test" />);
        });
        await act(async () => {
            setProgress("status-test", { localPhase: "saved" });
        });
        const markup = container.innerHTML;
        expect(markup).toContain('role="status"');
        expect(markup).toContain("本地媒体不存在");
        expect(markup).toContain("canvas-sync-status-trigger--warning");
        expect(markup).not.toContain("canvas-sync-status-spinner");
        expect(markup).not.toContain("<button");
        expect(markup).not.toContain("采用云端");
        expect(markup).not.toContain("另存");
        expect(markup).not.toContain("导出");
        await act(async () => {
            setProgress("status-test", { phase: "done", errorKind: undefined, localPhase: "error", localError: "磁盘空间不足" });
        });
        expect(container.innerHTML).toContain("磁盘空间不足");
        await act(async () => {
            setProgress("status-test", { localPhase: "saved", localError: undefined });
        });
        expect(container.innerHTML).toContain("canvas-sync-status-trigger--done");
    } finally {
        await act(async () => {
            setProgress("status-test", null);
        });
    }
});

test("服务端已保存画布时，未收到原件回执的节点仍显示待确认并能手动恢复", async () => {
    const node: CanvasNodeData = { id: "pending", title: "文件", type: "image", position: { x: 0, y: 0 }, width: 80, height: 80, metadata: { fileUpload: "uploading", fileUploadId: "pending" } };
    let retries = 0;
    const progress = useSyncProgressStore.getState();
    progress.setProjectProgress("recovery-test", { phase: "done" });
    try {
        await act(async () => {
            root.render(<CanvasSyncStatus projectId="recovery-test" nodes={[node]} onRetryUploads={() => retries++} />);
        });
        expect(container.querySelector('[aria-label="已同步"]')).toBeNull();
        const button = container.querySelector("button")!;
        expect(button.textContent).toContain("1 个上传待确认");
        button.click();
        expect(retries).toBe(1);
        await act(async () => {
            root.render(<CanvasSyncStatus projectId="recovery-test" nodes={[]} />);
        });
        expect(container.querySelector('[aria-label="已同步"]')).not.toBeNull();
    } finally {
        await act(async () => {
            progress.setProjectProgress("recovery-test", null);
        });
    }
});

test("手动保存缺图画布时直接提示缺失的节点，不提示全量保存成功", async () => {
    const { useCanvasProjectLifecycle } = await import("@/pages/canvas/use-canvas-project-lifecycle");
    const { normalizeCanvasAppearance } = await import("@/lib/canvas/canvas-appearance");
    const sync = await import("@/services/user-data-sync");
    const { MissingLocalMediaError } = await import("@/services/user-data-sync-media");
    const projectId = "missing-image";
    const failure = new MissingLocalMediaError("image:private", ["片头参考图"]);
    const save = spyOn(sync, "saveRemoteUserDataNow").mockImplementation(async () => {
        useSyncProgressStore.getState().setProjectProgress(projectId, { phase: "pending", errorKind: "resources", message: failure.message });
        throw failure;
    });
    let saveCanvasProject!: ReturnType<typeof useCanvasProjectLifecycle>["saveCanvasProject"];
    function Editor() {
        const noop = () => {};
        const viewport = { x: 0, y: 0, k: 1 };
        const lifecycle = useCanvasProjectLifecycle({
            projectId,
            projectLoaded: true,
            nodes: [],
            connections: [],
            chatSessions: [],
            activeChatId: null,
            canvasAppearance: normalizeCanvasAppearance(undefined, "light"),
            backgroundMode: "dots",
            showImageInfo: false,
            nodesRef: { current: [] },
            connectionsRef: { current: [] },
            chatSessionsRef: { current: [] },
            activeChatIdRef: { current: null },
            viewport,
            viewportRef: { current: viewport },
            didInitialCenterRef: { current: false },
            historyPausedRef: { current: false },
            setNodes: noop,
            setConnections: noop,
            setChatSessions: noop,
            setActiveChatId: noop,
            setCanvasAppearance: noop,
            setBackgroundMode: noop,
            setShowImageInfo: noop,
            setViewport: noop,
            setProjectLoaded: noop,
            resetHistory: noop,
            acceptSyncedHistory: noop,
            cleanupAssetImages: noop,
            cleanupCanvasFiles: noop,
        });
        saveCanvasProject = lifecycle.saveCanvasProject;
        return null;
    }
    try {
        await act(async () => {
            root.render(
                <MemoryRouter>
                    <App>
                        <Editor />
                    </App>
                </MemoryRouter>,
            );
        });
        await act(async () => {
            expect(await saveCanvasProject({ requireRemote: false })).toBe(false);
        });
        expect(save).toHaveBeenCalledTimes(1);
        expect(document.body.textContent).toContain("片头参考图");
        expect(document.body.textContent).toContain("重新添加缺失的文件");
        expect(document.body.textContent).not.toContain("image:private");
        expect(document.body.textContent).not.toContain("已保存到云端");
    } finally {
        save.mockRestore();
        useSyncProgressStore.getState().setProjectProgress(projectId, null);
    }
});

test("重开旧快照自动发现同节点新结果和未保存的新节点，按原资源逐个找回，普通历史能翻到第 31 条", async () => {
    setActiveUserScope("owner");
    useUserStore.setState({ user: { id: "owner" } as NonNullable<ReturnType<typeof useUserStore.getState>["user"]> });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    // 会话关闭前的空列表仍在缓存里，重开必须发现这段时间完成的任务。
    queryClient.setQueryData(canvasWorkspaceTasksKey("owner", "board", "media"), { pages: [{ tasks: [] }], pageParams: [undefined] });
    const requests: string[] = [];
    const task = (id: string) => ({
        id,
        type: "canvas_video" as const,
        status: "succeeded" as const,
        projectId: "board",
        previewKind: "video" as const,
        previewUrl: "/api/resources/" + id + "/file",
        archivedOutputs: [{ mediaType: "video" as const, outputIndex: 0, resourceId: id }],
        prompt: id,
        createdAt: "2026-01-01",
        updatedAt: "2026-01-01",
        completedAt: "2026-01-01",
        attempts: 1,
    });
    const linked = Array.from({ length: 100 }, (_, i) => task("linked-" + i));
    const results: import("@/services/api/task-center").GenerationTask[] = [
        { ...task("new-a"), clientContext: { nodeId: "old" } },
        { ...task("new-b"), clientContext: { nodeId: "missing-node" } },
    ];
    apiClient.defaults.adapter = async (config) => {
        const response = (data: unknown) => ({ config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data } });
        requests.push(config.method + " " + config.url);
        if (config.url === "/tasks") {
            expect(config.params).toMatchObject({ pagination: "cursor", projectId: "board" });
            if (!config.params.mediaResultsOnly) {
                expect(config.params.pageSize).toBe(30);
                if (!config.params.cursor) return response({ tasks: linked.slice(0, 30), nextCursor: "page2" });
                expect(config.params.cursor).toBe("page2");
                return response({ tasks: [task("record-31")] });
            }
            expect(config.params.pageSize).toBe(100);
            if (!config.params.cursor) return response({ tasks: linked, nextCursor: "older" });
            expect(config.params.cursor).toBe("older");
            return response({ tasks: [...results] });
        }
        const id = config.params.resourceId;
        const image = id === "photo";
        expect(config.url).toBe("/tasks/" + (image ? "new-c" : id) + "/output-asset");
        return response({
            asset: {
                id: "asset-" + id,
                kind: image ? "image" : "video",
                title: "Original",
                coverUrl: "",
                tags: [],
                createdAt: "2026-01-01",
                updatedAt: "2026-01-01",
                metadata: { librarySaved: false },
                data: image
                    ? { dataUrl: "/api/resources/photo/file", storageKey: "resource:photo", width: 2448, height: 3264, bytes: 7000000, mimeType: "image/png" }
                    : { url: "/api/resources/" + id + "/file", storageKey: "resource:" + id, width: 1280, height: 720, bytes: 1000, mimeType: "video/mp4" },
            },
        });
    };
    const existing = {
        id: "old",
        type: "video",
        title: "existing",
        width: 100,
        height: 100,
        position: { x: 0, y: 0 },
        metadata: { storageKey: "resource:linked-0", taskId: "old-task", mediaVersions: linked.slice(1).map(({ id }) => ({ media: { storageKey: "resource:" + id } })) },
    } as CanvasNodeData;
    let renderedNodes: CanvasNodeData[] = [];
    const { useCanvasStore } = await import("@/stores/canvas/use-canvas-store");
    const sync = await import("@/services/user-data-sync");
    const assets = await import("@/services/project-asset-sync");
    const verified = spyOn(assets, "assertGenerationAssetsNotDeleted").mockResolvedValue(undefined);
    const accept = spyOn(sync, "commitRemoteAssetChange").mockImplementation(async (write) => {
        await write();
    });
    let stored = [existing];
    const open = spyOn(useCanvasStore.getState(), "openProject").mockImplementation((id) => ({ id, nodes: stored }) as import("@/stores/canvas/use-canvas-store").CanvasProject);
    const update = spyOn(useCanvasStore.getState(), "updateProject").mockImplementation((_id, patch) => {
        if (patch.nodes) stored = patch.nodes;
    });
    const save = spyOn(sync, "saveRecoveredCanvasMedia").mockImplementation(async (id, taskId, kind, [binding]) => {
        expect(id).toBe("board");
        expect(taskId).toBeUndefined();
        expect(stored.find((node) => node.id === binding.nodeId)).toMatchObject({ type: kind, metadata: { assetId: binding.assetId, storageKey: "resource:" + binding.resourceId, status: "success" } });
        if (kind === "image") throw new Error("response lost");
    });
    const focused: string[] = [];
    const noop = () => {};
    const center = () => ({ x: 0, y: 0 });
    function Workspace() {
        const [open, setOpen] = useState(false);
        const [nodes, setNodes] = useState([existing]);
        renderedNodes = nodes;
        const { handleProjectAssetsInsert, handleRecoveredAssetInsert } = useCanvasUpload({
            canvasId: "board",
            nodes,
            nodesRef: { current: nodes },
            selectedNodeIdsRef: { current: new Set() },
            getCanvasCenter: center,
            screenToCanvas: center,
            setNodes,
            setSelectedNodeIds: noop,
            setSelectedConnectionId: noop,
            setContextMenu: noop,
            setDialogNodeId: noop,
        });
        return (
            <CanvasWorkspacePanel
                projectId="board"
                discoverMedia
                nodes={nodes}
                selectedNodeIds={new Set()}
                onClose={() => setOpen(false)}
                open={open}
                onOpen={() => setOpen(true)}
                onInsertAssets={handleProjectAssetsInsert}
                onRestoreAsset={handleRecoveredAssetInsert}
                onFocus={(id) => focused.push(id)}
                onAssets={noop}
                onCancelTask={noop}
            />
        );
    }
    const button = (label: string) => Array.from(container.querySelectorAll("button")).find((item) => item.title === label || item.textContent.includes(label));
    const click = async (label: string, twice = false) => {
        const deadline = Date.now() + 2000;
        while (!button(label) && Date.now() < deadline)
            await act(async () => {
                await Bun.sleep(10);
            });
        const target = button(label);
        expect(target, container.textContent).toBeDefined();
        await act(async () => {
            target!.click();
            if (twice) target!.click();
        });
    };
    try {
        await act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <App>
                        <Workspace />
                    </App>
                </QueryClientProvider>,
            );
        });
        await click("找回");
        expect(requests).toEqual(["get /tasks", "get /tasks"]);
        expect(renderedNodes).toEqual([existing]);
        expect(focused).toEqual([]);
        expect(container.textContent).toContain("new-a");
        expect(container.textContent).toContain("new-b");
        expect(container.textContent).not.toContain("linked-");
        await click("添加为新节点", true);
        expect(renderedNodes, document.body.textContent).toHaveLength(2);
        expect(focused).toEqual([renderedNodes[1]!.id]);
        await click("添加为新节点");
        expect(renderedNodes).toHaveLength(3);
        expect(focused).toEqual(renderedNodes.slice(1).map((node) => node.id));
        expect(renderedNodes[0]).toEqual(existing);
        for (const [index, id] of ["new-a", "new-b"].entries()) {
            expect(renderedNodes[index + 1]).toMatchObject({ type: "video", metadata: { assetId: "asset-" + id, storageKey: "resource:" + id, content: "/api/resources/" + id + "/file" } });
        }
        expect(button("添加为新节点")).toBeUndefined();
        expect(requests).toEqual(["get /tasks", "get /tasks", "get /tasks/new-a/output-asset", "get /tasks/new-b/output-asset"]);

        await click("打开历史");
        await click("加载更早的任务");
        const deadline = Date.now() + 2000;
        while (!container.textContent.includes("record-31") && Date.now() < deadline)
            await act(async () => {
                await Bun.sleep(10);
            });
        expect(container.textContent).toContain("record-31");
        expect(container.querySelectorAll('span[title*=":linked-"]')).toHaveLength(30);
        expect(button("加载更早的任务")).toBeUndefined();
        expect(button("找回")).toBeUndefined();
        const later: import("@/services/api/task-center").GenerationTask = {
            ...task("new-c"),
            type: "canvas_image",
            previewKind: "image",
            previewUrl: "/api/resources/linked-0/file",
            archivedOutputs: [
                { mediaType: "image", outputIndex: 0, resourceId: "linked-0" },
                { mediaType: "image", outputIndex: 2, resourceId: "photo" },
            ],
            clientContext: { nodeId: "not-saved" },
        };
        results.push(later);
        await act(async () => {
            observeGenerationTaskStatus({ ...later, status: "running" });
            observeGenerationTaskStatus(later);
        });
        await click("找回");
        expect(container.textContent).toContain("new-c");
        expect(container.textContent).not.toContain("new-a");
        expect(renderedNodes).toHaveLength(3);
        await click("#3 · 添加为新节点");
        expect(renderedNodes[3]).toMatchObject({ type: "image", metadata: { assetId: "asset-photo", storageKey: "resource:photo", naturalWidth: 2448, naturalHeight: 3264 } });
        expect(save).toHaveBeenCalledTimes(3);
        expect(verified).toHaveBeenCalledWith(["asset-photo"], "owner");
        expect(document.body.textContent).toContain("尚未确认云端保存");
    } finally {
        save.mockRestore();
        update.mockRestore();
        open.mockRestore();
        accept.mockRestore();
        verified.mockRestore();
        queryClient.clear();
    }
});

test("任务中心加载更早记录后直接展示第 101 条，末页不再显示继续加载", async () => {
    setActiveUserScope("history-owner");
    useUserStore.setState((state) => ({
        user: { id: "history-owner", username: "owner", displayName: "Owner", role: "user", status: "active" },
        features: { ...state.features, shortDramaEnabled: false },
    }));
    const pages: string[] = [];
    apiClient.defaults.adapter = async (config) => {
        expect(config.url).toBe("/tasks");
        expect(config.params).toMatchObject({ pagination: "cursor", pageSize: 100 });
        const cursor = config.params.cursor;
        pages.push(cursor ?? "");
        const tasks = Array.from({ length: cursor ? 6 : 100 }, (_, index) => {
            const n = (cursor ? 101 : 1) + index;
            const time = new Date(Date.UTC(2026, 0, 1, 0, 0, -n)).toISOString();
            return { id: "result-" + n, prompt: "result-" + n, status: "succeeded", type: "canvas_video", createdAt: time, updatedAt: time, attempts: 1 };
        });
        return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data: { tasks, nextCursor: cursor ? undefined : "page2" } } };
    };
    await act(async () => {
        root.render(
            <MemoryRouter initialEntries={["/tasks"]}>
                <App>
                    <TasksPage />
                </App>
            </MemoryRouter>,
        );
    });
    const titles = () => Array.from(container.querySelectorAll<HTMLButtonElement>(".history-media-open"), (button) => button.title);
    expect(titles()).toHaveLength(20);
    expect(titles()[0]).toBe("result-1");
    const more = () => Array.from(container.querySelectorAll("button")).find((b) => b.textContent.includes("加载更早的任务"));
    await act(async () => {
        more()!.click();
    });
    expect(titles()).toEqual(["result-101", "result-102", "result-103", "result-104", "result-105", "result-106"]);
    expect(more()).toBeUndefined();
    expect(pages).toEqual(["", "page2"]);
});
