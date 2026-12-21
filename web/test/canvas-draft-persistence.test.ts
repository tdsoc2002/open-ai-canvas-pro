import { afterEach, beforeEach, expect, test } from "bun:test";
import localforage from "localforage";
import { readCanvasViewportPreference } from "@/lib/canvas/canvas-viewport-preference";
import { createCanvasStateWriter } from "@/lib/canvas/canvas-editor-state";
import { setActiveUserScope } from "@/lib/user-scope";
import { prepareCanvasMediaDelivery } from "@/pages/canvas/canvas-generation-delivery";
import { apiClient } from "@/services/api/request";
import { createGenerationTask } from "@/services/api/task-center";
import { buildCanvasOperations, deleteCanvasProjectsWithRemoteSync, loadCanvasProjectForEditing, prepareCanvasForCloudAction, resetRemoteUserDataSync, saveRemoteUserDataNow, syncRemoteUserData } from "@/services/user-data-sync";
import { canvasDraftNavigationState, flushCanvasStorePersistence, useCanvasStore, withCanvasStorePersistenceSuppressed } from "@/stores/canvas/use-canvas-store";
import { flushAssetStorePersistence, useAssetStore } from "@/stores/use-asset-store";
import { useSyncProgressStore } from "@/stores/use-sync-progress-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const originalWindow = globalThis.window;
const originalAdapter = apiClient.defaults.adapter;
const originalGet = localforage.getItem;
const originalSet = localforage.setItem;
const originalRemove = localforage.removeItem;
const disk = new Map<string, unknown>();
const local = new Map<string, string>();
let writes = 0;
let requests: string[] = [];
let sequence = 0;
let scope: string;
const node = (id: string, metadata: CanvasNodeData["metadata"] = {}): CanvasNodeData => ({ id, type: CanvasNodeType.Text, title: `${id}.txt`, position: { x: 0, y: 0 }, width: 200, height: 100, metadata });

beforeEach(async () => {
    resetRemoteUserDataSync();
    disk.clear();
    local.clear();
    requests = [];
    scope = `canvas-draft-test-${++sequence}`;
    Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: {
            setTimeout: () => 1,
            clearTimeout: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => true,
            localStorage: {
                getItem: (key: string) => local.get(key) ?? null,
                setItem: (key: string, value: string) => local.set(key, value),
                removeItem: (key: string) => local.delete(key),
                key: (index: number) => [...local.keys()][index] ?? null,
                get length() {
                    return local.size;
                },
            },
        },
    });
    localforage.getItem = (async (key: string) => disk.get(key) ?? null) as typeof localforage.getItem;
    localforage.setItem = (async (key: string, value: unknown) => {
        writes += 1;
        disk.set(key, value);
        return value;
    }) as typeof localforage.setItem;
    localforage.removeItem = async (key: string) => {
        disk.delete(key);
    };
    setActiveUserScope(scope);
    withCanvasStorePersistenceSuppressed(() => useCanvasStore.setState({ projects: [], drafts: {} }));
    useAssetStore.setState({ assets: [] });
    await useCanvasStore.persist.rehydrate();
    await flushCanvasStorePersistence();
    await flushAssetStorePersistence();
    writes = 0;
    apiClient.defaults.adapter = async (config) => {
        requests.push(`${config.method} ${config.url}`);
        if (config.url !== "/user-data/snapshot") throw new Error(`Unexpected request: ${config.url}`);
        return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data: { projects: [], assets: [] }, msg: "ok" } };
    };
});

afterEach(async () => {
    await flushCanvasStorePersistence();
    await flushAssetStorePersistence();
    resetRemoteUserDataSync();
    apiClient.defaults.adapter = originalAdapter;
    localforage.getItem = originalGet;
    localforage.setItem = originalSet;
    localforage.removeItem = originalRemove;
    Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
});

test("opening, panning, zooming and empty assistant sessions never write a draft", async () => {
    const store = useCanvasStore.getState();
    const id = store.createDraftProject("Untitled");
    expect((await loadCanvasProjectForEditing(id))?.id).toBe(id);
    expect(store.saveViewport(id, { x: 100, y: -50, k: 2 })).toBe(false);
    expect(readCanvasViewportPreference(id)).toBeUndefined();
    store.updateProject(id, { backgroundMode: "dots", chatSessions: [{ id: "chat", title: "Chat", messages: [], createdAt: "2026-01-01", updatedAt: "2026-01-01" }] });
    await flushCanvasStorePersistence();
    expect(useCanvasStore.getState().projects).toHaveLength(0);
    expect(writes).toBe(0);
    expect(requests).toEqual([]);
    expect([...local.keys()].some((key) => key.includes("canvas_store_journal"))).toBe(false);
});

test("view changes are scoped preferences and never update the canvas snapshot or journal", async () => {
    const store = useCanvasStore.getState();
    const initial = { x: 5, y: 10, k: 0.75 };
    const id = store.importProject({ nodes: [node("text")], viewport: initial });
    await flushCanvasStorePersistence();
    const before = useCanvasStore.getState().projects;
    const previousWrites = writes;
    const viewport = { x: -555, y: 180, k: 1.25 };
    expect(store.saveViewport(id, viewport)).toBe(true);
    expect(readCanvasViewportPreference(id)).toEqual(viewport);
    expect(readCanvasViewportPreference("another-canvas")).toBeUndefined();
    expect(store.openProject(id)?.viewport).toEqual(initial);
    expect(useCanvasStore.getState().projects).toBe(before);
    expect([...local.keys()].some((key) => key.includes("canvas_store_journal"))).toBe(false);
    await flushCanvasStorePersistence();
    expect(writes).toBe(previousWrites);
    expect(requests).toEqual([]);

    setActiveUserScope(`${scope}:team:other`);
    expect(readCanvasViewportPreference(id)).toBeUndefined();
    setActiveUserScope(scope);
    expect(readCanvasViewportPreference(id)).toEqual(viewport);
    store.deleteProjects([id]);
    expect(store.saveViewport(id, viewport)).toBe(false);
    expect(readCanvasViewportPreference(id)).toBeUndefined();
});

test("大文本直存只显示待保存，后续快速恢复记录排除未改动的反序列化画布", async () => {
    const store = useCanvasStore.getState();
    const status = (id: string) => useSyncProgressStore.getState().syncingProjects[id];
    const large = store.importProject({ nodes: [node("large", { content: "a".repeat(2 * 1024 * 1024) })] });
    expect(status(large)).toMatchObject({ localPhase: "pending", pendingWrites: 1 });
    expect(status(large)?.localError).toBeUndefined();
    await flushCanvasStorePersistence();
    const first = store.createProject("first");
    const second = store.createProject("second");
    await flushCanvasStorePersistence();
    expect(status(large)?.localPhase).toBe("saved");
    store.renameProject(first, "A");
    store.renameProject(second, "B");
    const raw = [...local.entries()].find(([key]) => key.includes("canvas_store_journal"))?.[1];
    expect(raw).toBeDefined();
    const journal = JSON.parse(raw!);
    expect(journal.baseProjects.map((project: { title: string }) => project.title)).toEqual(["second", "first"]);
    expect(journal.projects.map((project: { title: string }) => project.title)).toEqual(["B", "A"]);
    expect(status(large)?.localPhase).toBe("saved");
    expect(status(first)?.localPhase).toBe("pending");
    store.deleteProjects([second]);
    const deletion = JSON.parse([...local.entries()].find(([key]) => key.includes("canvas_store_journal"))![1]);
    expect(deletion.baseProjects.map((project: { id: string }) => project.id)).toEqual([second, first]);
    expect(deletion.projects.map((project: { id: string }) => project.id)).toEqual([first]);
    await flushCanvasStorePersistence();
    expect(status(first)?.localPhase).toBe("saved");
    expect(status(second)).toBeUndefined();
    const transient = store.createProject("temporary");
    store.deleteProjects([transient]);
    await flushCanvasStorePersistence();
    expect(status(transient)).toBeUndefined();
});

test("云端回执仅补齐 remoteContentHash 时不夹带未修改的大画布，但版本和正文变化仍记录", async () => {
    const store = useCanvasStore.getState();
    const large = store.importProject({ nodes: [node("large", { content: "x".repeat(2 * 1024 * 1024) })] });
    const empty = store.createProject("empty");
    const other = store.createProject("other");
    await flushCanvasStorePersistence();
    withCanvasStorePersistenceSuppressed(() => {
        useCanvasStore.setState(({ projects }) => ({ projects: structuredClone(projects).map((project) => ({ ...project, remoteContentHash: "ack-" + project.id })) }));
    });
    store.renameProject(empty, "renamed");
    const journal = () => [...local.entries()].find(([key]) => key.includes("canvas_store_journal"))?.[1];
    const raw = journal();
    expect(raw).toBeDefined();
    expect(raw!.length).toBeLessThan(10_000);
    expect(JSON.parse(raw!).baseProjects.map((p: { id: string }) => p.id)).toEqual([empty]);
    expect(JSON.parse(raw!).projects.map((p: { id: string }) => p.id)).toEqual([empty]);
    expect(useSyncProgressStore.getState().syncingProjects[large]?.localPhase).toBe("saved");
    useCanvasStore.setState(({ projects }) => ({ projects: projects.map((project) => (project.id === other ? { ...project, revision: 5 } : project)) }));
    expect(JSON.parse(journal()!).projects).toContainEqual(expect.objectContaining({ id: other, revision: 5 }));
    await flushCanvasStorePersistence();
    useCanvasStore.setState(({ projects }) => ({ projects: projects.map((project) => (project.id === large ? { ...project, nodes: [node("large", { content: "new" })] } : project)) }));
    expect(useSyncProgressStore.getState().syncingProjects[large]?.localPhase).toBe("pending");
    await flushCanvasStorePersistence();
    expect(useCanvasStore.getState().projects.find((project) => project.id === large)?.nodes[0]?.metadata?.content).toBe("new");
});

test("真实快速恢复写入异常只报告到改动画布，完整保存成功后清除", async () => {
    const store = useCanvasStore.getState();
    const other = store.createProject("other");
    const id = store.createProject("before");
    await flushCanvasStorePersistence();
    window.localStorage.setItem = () => {
        throw new DOMException("Storage full", "QuotaExceededError");
    };
    store.renameProject(id, "after");
    const status = (projectId: string) => useSyncProgressStore.getState().syncingProjects[projectId];
    expect(status(other)?.localPhase).toBe("saved");
    expect(status(id)?.localPhase).toBe("error");
    expect(status(id)?.localError).toContain("快速恢复记录写入失败");
    await flushCanvasStorePersistence();
    expect(status(id)?.localPhase).toBe("saved");
    expect(status(id)?.localError).toBeUndefined();
});

test("超限直存真正失败时保留待写内容和错误，重试落盘后可恢复", async () => {
    const store = useCanvasStore.getState();
    const other = store.createProject("unchanged");
    await flushCanvasStorePersistence();
    const setItem = localforage.setItem;
    const content = "大".repeat(160_000);
    const id = store.importProject({ nodes: [node("wide", { content })] });
    const status = (projectId: string) => useSyncProgressStore.getState().syncingProjects[projectId];
    expect(status(id)?.localPhase).toBe("pending");
    expect([...local.keys()].some((key) => key.includes("canvas_store_journal"))).toBe(false);
    localforage.setItem = async () => {
        throw new DOMException("IndexedDB quota", "QuotaExceededError");
    };
    try {
        await expect(flushCanvasStorePersistence()).rejects.toThrow("IndexedDB quota");
        expect(status(id)).toMatchObject({ localPhase: "error", localError: "IndexedDB quota", pendingWrites: 1 });
        expect(status(other)?.localPhase).toBe("saved");
    } finally {
        localforage.setItem = setItem;
    }
    await flushCanvasStorePersistence();
    expect(status(id)).toMatchObject({ localPhase: "saved", pendingWrites: 0 });
    await useCanvasStore.persist.rehydrate();
    expect(store.openProject(id)?.nodes[0]?.metadata?.content).toBe(content);
});

test("切换账号后才返回的本地保存错误不污染新会话", async () => {
    const projectId = useCanvasStore.getState().createProject("旧账号");
    const setItem = localforage.setItem;
    localforage.setItem = async () => {
        setActiveUserScope(scope + "-other");
        useSyncProgressStore.getState().clearAll();
        throw new Error("previous write failed");
    };
    try {
        await expect(flushCanvasStorePersistence()).rejects.toThrow("previous write failed");
        expect(useSyncProgressStore.getState().syncingProjects[projectId]).toBeUndefined();
    } finally {
        localforage.setItem = setItem;
        setActiveUserScope(scope);
    }
});

test("failed, cancelled and still-pending uploads do not materialize an empty canvas", async () => {
    const store = useCanvasStore.getState();
    const id = store.createDraftProject();
    store.updateProject(id, { nodes: [node("pending", { fileUpload: "uploading" })] });
    store.updateProject(id, { nodes: [node("pending", { fileUpload: "error" })] });
    store.updateProject(id, { nodes: [] });
    await flushCanvasStorePersistence();
    expect(store.getDraftProject(id)?.nodes).toHaveLength(0);
    expect(useCanvasStore.getState().projects).toHaveLength(0);
    expect(writes).toBe(0);
    await deleteCanvasProjectsWithRemoteSync([id]);
    expect(store.openProject(id)).toBeNull();
    expect(requests).toEqual([]);
});

test("browser-history refresh intent recreates only the same in-memory draft ID", async () => {
    const store = useCanvasStore.getState();
    const id = store.createDraftProject("剧本.v2.md");
    const intent = canvasDraftNavigationState(id)!;
    withCanvasStorePersistenceSuppressed(() => useCanvasStore.setState({ drafts: {} }));
    await useCanvasStore.persist.rehydrate();
    expect(useCanvasStore.getState().projects).toHaveLength(0);
    expect(store.createDraftProject(intent.canvasDraft.title, intent.canvasDraft.id)).toBe(id);
    expect(store.openProject(id)?.title).toBe("剧本.v2.md");
    expect(writes).toBe(0);
});

test("draft keeps its folder through navigation and sends it only on first save", () => {
    const store = useCanvasStore.getState();
    const id = store.createDraftProject("分镜", undefined, "folder");
    const { canvasDraft } = canvasDraftNavigationState(id)!;
    expect(canvasDraft.initialFolderId).toBe("folder");
    expect(useCanvasStore.getState().projects).toHaveLength(0);
    store.materializeDraft(id);
    const project = store.openProject(id)!;
    expect(buildCanvasOperations(undefined, project)[0]).toMatchObject({ type: "create_canvas", id, folderId: "folder" });
    expect(buildCanvasOperations(project, { ...project, title: "分镜一" })).toEqual([{ type: "set_field", field: "title", value: "分镜一", beforeValue: "分镜" }]);
});

test("concurrent successful operations and first-save retries share one ID and survive rehydrate", async () => {
    const store = useCanvasStore.getState();
    const id = store.createDraftProject("创作");
    await Promise.all(
        ["one", "two"].map(async (key) => {
            await Promise.resolve();
            store.updateProject(id, { nodes: [...store.openProject(id)!.nodes, node(key, { content: key })] });
            store.materializeDraft(id);
        }),
    );
    await flushCanvasStorePersistence();
    expect(store.getDraftProject(id)).toBeNull();
    expect(useCanvasStore.getState().projects.map((project) => project.id)).toEqual([id]);
    expect(buildCanvasOperations(undefined, store.openProject(id)!)[0]).toMatchObject({ type: "create_canvas", id });
    withCanvasStorePersistenceSuppressed(() => useCanvasStore.setState({ projects: [], drafts: {} }));
    await useCanvasStore.persist.rehydrate();
    expect(store.openProject(id)?.nodes.map((item) => item.id)).toEqual(["one", "two"]);
    store.updateProject(id, { nodes: [] });
    await flushCanvasStorePersistence();
    await useCanvasStore.persist.rehydrate();
    expect(store.openProject(id)).not.toBeNull();
    expect(store.openProject(id)?.nodes).toHaveLength(0);
});

test("explicit save retains an empty canvas and a rejected cloud submission retains the same local ID", async () => {
    const store = useCanvasStore.getState();
    const id = store.createDraftProject();
    store.materializeDraft(id);
    store.materializeDraft(id);
    await flushCanvasStorePersistence();
    expect(useCanvasStore.getState().projects.map((project) => project.id)).toEqual([id]);
    const submitted = store.createDraftProject("Agent submission");
    await expect(prepareCanvasForCloudAction(submitted)).rejects.toThrow();
    expect(store.getDraftProject(submitted)).toBeNull();
    expect(store.openProject(submitted)?.id).toBe(submitted);
    await expect(prepareCanvasForCloudAction(submitted)).rejects.toThrow();
    expect(useCanvasStore.getState().projects.filter((project) => project.id === submitted)).toHaveLength(1);
});

test("remote synchronization excludes untouched drafts across repeated syncs", async () => {
    await syncRemoteUserData(scope);
    const store = useCanvasStore.getState();
    const id = store.createDraftProject();
    await syncRemoteUserData(scope);
    expect(store.getDraftProject(id)).not.toBeNull();
    expect(requests.every((request) => request === "get /user-data/snapshot")).toBe(true);
});

test("接单已提交但 HTTP 回执延迟，自动保存不重复写入生成状态，接单后只回读", async () => {
    await syncRemoteUserData(scope);
    const store = useCanvasStore.getState();
    const projectId = store.createProject("接单");
    const image = { ...node("image", { status: "idle" }), type: CanvasNodeType.Image };
    store.updateProject(projectId, { nodes: [image] });
    const started = Promise.withResolvers<void>();
    const receipt = Promise.withResolvers<void>();
    let remote = structuredClone(store.openProject(projectId)!);
    const calls: string[] = [];
    let submitted: { baseRevision: number; operations: unknown[] } | undefined;
    apiClient.defaults.adapter = async (config) => {
        let data: unknown;
        calls.push(config.method!);
        if (config.url === `/canvas-projects/${projectId}/operations` && config.method === "patch") {
            const body = JSON.parse(config.data);
            remote = { ...remote, revision: 1 };
            data = { project: { id: projectId, revision: 1 }, mutationId: body.mutationId };
        } else if (config.url === `/canvas-projects/${projectId}` && config.method === "get") {
            data = { project: remote };
        } else if (config.url === "/tasks" && config.method === "post") {
            const body = JSON.parse(config.data);
            submitted = body.canvas;
            const target = store.openProject(projectId)!.nodes[0]!;
            remote = { ...remote, revision: 2, nodes: [{ ...target, metadata: { ...target.metadata, taskId: "task" } }] };
            started.resolve();
            await receipt.promise;
            data = { id: "task", type: "canvas_image", status: "running", serverDelivery: true, clientOperationId: body.input.metadata.clientOperationId, projectId, canvasRevision: 2 };
        } else throw new Error(`Unexpected request: ${config.method} ${config.url}`);
        return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data, msg: "ok" } };
    };
    await prepareCanvasForCloudAction(projectId);
    calls.length = 0;
    const nodesRef = { current: [{ ...image, metadata: { status: "loading" } }] as CanvasNodeData[] };
    const editor = { projectId, nodesRef, setNodes: createCanvasStateWriter(nodesRef, () => {}), connectionsRef: { current: [] } };
    const [clientOperationId] = await prepareCanvasMediaDelivery(editor, [image.id]);
    const creating = createGenerationTask({ projectId, type: "canvas_image", prompt: "风景", input: { metadata: { nodeId: image.id, clientOperationId, serverDelivery: true } } });
    await Promise.race([started.promise, creating]);
    try {
        expect(submitted).toMatchObject({ baseRevision: 1, operations: [{ type: "patch_node", patch: { "metadata.status": "loading", "metadata.taskClientOperationId": clientOperationId } }] });
        await saveRemoteUserDataNow();
        expect(calls).toEqual(["post"]);
    } finally {
        receipt.resolve();
        await creating;
    }
    await saveRemoteUserDataNow();
    expect(calls).toEqual(["post", "get"]);
    expect(store.openProject(projectId)?.nodes[0].metadata?.taskId).toBe("task");
});

test("concurrent first cloud saves create exactly one canvas using the editor ID", async () => {
    await syncRemoteUserData(scope);
    const store = useCanvasStore.getState();
    const id = store.createDraftProject("Cloud draft");
    let creates = 0;
    let remote: ReturnType<typeof store.openProject>;
    apiClient.defaults.adapter = async (config) => {
        let data: unknown;
        if (config.url === `/canvas-projects/${id}/operations` && config.method === "patch") {
            const body = JSON.parse(config.data);
            expect(body.operations.filter((op: { type: string }) => op.type === "create_canvas")).toEqual([expect.objectContaining({ type: "create_canvas", id })]);
            creates += 1;
            remote = { ...structuredClone(store.openProject(id)!), revision: 1 };
            data = { project: { id, revision: 1 }, mutationId: body.mutationId };
        } else if (config.url === `/canvas-projects/${id}` && config.method === "get") {
            data = { project: remote };
        } else throw new Error(`Unexpected request: ${config.method} ${config.url}`);
        return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data, msg: "ok" } };
    };
    await Promise.all([prepareCanvasForCloudAction(id), prepareCanvasForCloudAction(id)]);
    expect(creates).toBe(1);
    expect(store.openProject(id)?.revision).toBe(1);
    expect(useCanvasStore.getState().projects.map((project) => project.id)).toEqual([id]);
});

test("a restored saved canvas takes precedence over stale draft navigation state", async () => {
    const store = useCanvasStore.getState();
    const id = store.createDraftProject("Draft title");
    const saved = { ...store.openProject(id)!, title: "Saved title", revision: 2, nodes: [node("saved")] };
    store.replaceProjects([saved]);
    expect(store.getDraftProject(id)).toBeNull();
    expect(store.createDraftProject("Stale navigation title", id)).toBe(id);
    store.materializeDraft(id);
    expect(store.openProject(id)?.title).toBe("Saved title");
    expect(store.openProject(id)?.nodes).toHaveLength(1);
    await flushCanvasStorePersistence();
    expect(useCanvasStore.getState().projects).toHaveLength(1);
});

test("account changes hide drafts belonging to the previous user", () => {
    const store = useCanvasStore.getState();
    const id = store.createDraftProject();
    setActiveUserScope("another-canvas-draft-user");
    expect(store.openProject(id)).toBeNull();
    store.materializeDraft(id);
    expect(useCanvasStore.getState().projects).toHaveLength(0);
    setActiveUserScope(scope);
});
