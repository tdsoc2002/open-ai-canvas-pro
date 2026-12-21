import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";
import type { CanvasUploadRecoveryResult, CanvasUploadRecoveryTarget } from "@/services/api/resources";
import type { VideoPlaybackRequest } from "@/components/video-player";

const dom = new Window({ url: "http://localhost/" });
for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    localStorage: dom.localStorage,
    sessionStorage: dom.sessionStorage,
    HTMLElement: dom.HTMLElement,
    SVGElement: dom.SVGElement,
    Element: dom.Element,
    Node: dom.Node,
    Event: dom.Event,
    CustomEvent: dom.CustomEvent,
    ShadowRoot: dom.ShadowRoot,
    MutationObserver: dom.MutationObserver,
    ResizeObserver: dom.ResizeObserver,
    IntersectionObserver: dom.IntersectionObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
})) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class {
        src = "";
        naturalWidth = 800;
        naturalHeight = 600;
        async decode() {}
    },
});
const createElement = document.createElement.bind(document);
document.createElement = ((name: string, options?: ElementCreationOptions) => {
    const element = createElement(name, options);
    if (name === "video") {
        Object.defineProperties(element, { videoWidth: { value: 800 }, videoHeight: { value: 600 } });
        queueMicrotask(() => element.dispatchEvent(new dom.Event("loadedmetadata")));
    }
    return element;
}) as typeof document.createElement;
const React = await import("react");
const { act } = React;
const { createRoot } = await import("react-dom/client");
const antd = await import("antd");
const imageStorage = await import("@/services/image-storage");
const fileStorage = await import("@/services/file-storage");
const resources = await import("@/services/api/resources");
const { ApiError } = await import("@/services/api/request");
const { scopedStorageKey, setActiveUserScope } = await import("@/lib/user-scope");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { CanvasNodeType } = await import("@/types/canvas");
const { canvasUploadStorageKey } = await import("@/lib/canvas/canvas-file-upload");
const { canvasNodeToAsset } = await import("@/lib/canvas/canvas-node-asset");
const silent = () => {};
const persisted: CanvasNodeData[] = [];
const pending = new Map<string, { resolve: (value: any) => void; reject: (reason: unknown) => void }>();
let deferUploads = false;
let uploadRecoveryReady = false;
let recoveredUploads: CanvasUploadRecoveryResult[] = [];
let recoveryUnavailable = false;
const recoveryRequests: CanvasUploadRecoveryTarget[][] = [];
const recoveryAssetReads: string[][] = [];
let failure: Error | undefined;
const upload = async (input: File) => {
    if (deferUploads) return new Promise<any>((resolve, reject) => pending.set(input.name, { resolve, reject }));
    if (failure) throw failure;
    return uploaded(input.name);
};
function uploaded(name: string) {
    return { url: `/api/resources/${encodeURIComponent(name)}/file`, storageKey: `resource:${name}`, width: 800, height: 600, bytes: 20, mimeType: "image/png" };
}
const warn = mock((_message: string) => {});
mock.module("antd", () => ({ ...antd, App: { ...antd.App, useApp: () => ({ message: { info: silent, error: silent, warning: warn, success: silent } }) } }));
mock.module("@/components/canvas/canvas-asset-tray", () => ({ CANVAS_IMAGE_ASSET_DND_TYPE: "canvas-asset" }));
const readLocalBlob = async (key: string) => (key.endsWith(":lost") ? null : new Blob(["saved"]));
mock.module("@/services/image-storage", () => ({ ...imageStorage, uploadImage: upload, getImageBlob: readLocalBlob }));
mock.module("@/services/file-storage", () => ({ ...fileStorage, uploadMediaFile: upload, getMediaBlob: readLocalBlob }));
mock.module("@/services/api/resources", () => ({
    ...resources,
    recoverCanvasUploads: async (_: string, targets: CanvasUploadRecoveryTarget[]) => {
        recoveryRequests.push(targets);
        if (recoveryUnavailable) throw new ApiError("暂不可用", { status: 503 });
        return recoveredUploads.filter((item) => targets.some((target) => target.nodeId === item.nodeId));
    },
    uploadResourceFile: async (file: File) => {
        await upload(file);
        return { id: file.name };
    },
}));
const confirmed: CanvasNodeData[] = [];
let bindingGate: (() => Promise<void>) | undefined;
const sync = await import("@/services/user-data-sync");
const projectAssets = await import("@/services/project-asset-sync");
mock.module("@/services/user-data-sync", () => ({
    ...sync,
    loadAssetsForUse: async (ids: Iterable<string>, options?: { refresh?: boolean }) => {
        if (options?.refresh) recoveryAssetReads.push([...ids]);
    },
    hasRemoteUserDataSyncSession: () => uploadRecoveryReady,
    subscribeRemoteUserDataReady: (listener: () => unknown) => {
        if (uploadRecoveryReady) void Promise.resolve().then(listener);
        return silent;
    },
    saveCanvasNodeBindings: async (id: string, nodes: CanvasNodeData[], targets: CanvasNodeData[]) => {
        if (bindingGate) await bindingGate();
        if (id === "canvas") confirmed.push(...targets.filter((target) => nodes.some((node) => node.id === target.id && node.metadata?.assetId === target.metadata?.assetId)));
    },
}));
mock.module("@/services/project-asset-sync", () => ({
    ...projectAssets,
    ensureCanvasNodeAsset: async ({ node }: { node: CanvasNodeData }) => {
        persisted.push(node);
        const registered = node.metadata?.assetId;
        return { assetId: registered && recoveryAssetReads.some((ids) => ids.includes(registered)) ? registered : `asset:${node.id}`, syncPending: false };
    },
}));
const { useCanvasUpload } = await import("@/pages/canvas/use-canvas-upload");
const { useCanvasNodeOperations } = await import("@/pages/canvas/use-canvas-node-operations");
const { uploadPreviewUrl } = await import("@/services/canvas-upload-preview");
const { useCanvasSelectionController } = await import("@/pages/canvas/use-canvas-selection-controller");
const { CanvasNode } = await import("@/components/canvas/canvas-node");
const { assetPickerItemsToInsertPayloads } = await import("@/components/canvas/asset-picker-modal");
const { buildVideoRemakeDraft } = await import("@/lib/canvas/canvas-video-remake");
const { defaultConfig } = await import("@/stores/use-config-store");
let api: ReturnType<typeof useCanvasUpload>;
const nodesRef = { current: [] as CanvasNodeData[] };
const selectedNodeIdsRef = { current: new Set<string>() };
let dialogNodeId: string | null = null;
const setNodes = (action: React.SetStateAction<CanvasNodeData[]>) => {
    nodesRef.current = typeof action === "function" ? action(nodesRef.current) : action;
};
function Harness() {
    api = useCanvasUpload({
        canvasId: "canvas",
        uploadRecoveryReady,
        nodes: nodesRef.current,
        nodesRef,
        selectedNodeIdsRef,
        getCanvasCenter: () => ({ x: 0, y: 0 }),
        screenToCanvas: () => ({ x: 0, y: 0 }),
        setNodes,
        setSelectedNodeIds: (value) => {
            selectedNodeIdsRef.current = typeof value === "function" ? value(selectedNodeIdsRef.current) : value;
        },
        setSelectedConnectionId: silent,
        setContextMenu: silent,
        setDialogNodeId: (value) => {
            dialogNodeId = typeof value === "function" ? value(dialogNodeId) : value;
        },
    });
    return null;
}
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot> | undefined;
beforeEach(async () => {
    setActiveUserScope("upload-behavior-test");
    nodesRef.current = [];
    selectedNodeIdsRef.current = new Set();
    dialogNodeId = null;
    persisted.length = 0;
    confirmed.length = 0;
    bindingGate = undefined;
    recoveryRequests.length = 0;
    recoveryAssetReads.length = 0;
    recoveredUploads = [];
    recoveryUnavailable = false;
    uploadRecoveryReady = false;
    pending.clear();
    deferUploads = false;
    failure = undefined;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () =>
        root!.render(
            <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
                <Harness />
            </QueryClientProvider>,
        ),
    );
});
afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    container.remove();
});
afterAll(() => {
    mock.restore();
    dom.happyDOM.abort();
});
const options = { quiet: { nodeId: "upload" } };

test("不支持的文件按当前语言显示文件名或数量，并且不进入队列", async () => {
    const { i18n } = await import("@/i18n");
    const previous = i18n.language;
    await i18n.changeLanguage("en-US");
    try {
        const file = new File(["unsupported"], "outside.dat", { type: "application/octet-stream" });
        await act(async () => api.enqueueUploadFiles([file]));
        expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("outside.dat"));
        await act(async () => api.enqueueUploadFiles([file, file]));
        expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("Skipped 2 unsupported files"));
        expect(api.uploadQueue).toHaveLength(0);
    } finally {
        await i18n.changeLanguage(previous);
    }
});

test("画布删除失败占位后仅重试剩余文件，撤销不会自动重传旧文件", async () => {
    const render = () => act(async () => root!.render(<Harness />));
    await render();
    failure = new Error("上传失败");
    const files = ["removed.md", "retry.md"].map((name) => new File([name], name, { type: "text/markdown" }));
    await act(async () => api.enqueueUploadFiles(files));
    expect(api.uploadQueue.map((item) => item.status)).toEqual(["error", "error"]);
    const [removed, retained] = nodesRef.current;
    setNodes([retained]);
    await render();
    expect(api.uploadQueue.map((item) => item.nodeId)).toEqual([retained.id]);
    failure = undefined;
    deferUploads = true;
    await act(async () => api.retryUploadQueue());
    expect([...pending.keys()]).toEqual(["retry.md"]);
    await act(async () => pending.get("retry.md")!.resolve(uploaded("retry.md")));
    expect(api.uploadQueue.map((item) => item.status)).toEqual(["done"]);
    setNodes([removed, ...nodesRef.current]);
    await render();
    expect(nodesRef.current[0].metadata?.fileUpload).toBe("error");
    await act(async () => api.retryUploadQueue());
    expect([...pending.keys()]).toEqual(["retry.md"]);
});

test("删除最后一个超限占位和从弹窗移除都清空队列，已替换的失败节点不能重传", async () => {
    const render = () => act(async () => root!.render(<Harness />));
    await render();
    const file = new File([new Uint8Array(4 * 1024 * 1024 + 1)], "oversized.txt", { type: "text/plain" });
    await act(async () => api.enqueueUploadFiles([file]));
    expect(api.uploadQueue[0]?.status).toBe("error");
    setNodes([]);
    await render();
    expect(api.uploadQueue).toHaveLength(0);
    await act(async () => api.enqueueUploadFiles([file]));
    await act(async () => api.removeUploadQueueItem(api.uploadQueue[0].id));
    expect(nodesRef.current).toHaveLength(0);
    expect(api.uploadQueue).toHaveLength(0);
    await act(async () => api.enqueueUploadFiles([file]));
    const replacement = { ...nodesRef.current[0], metadata: { fileUpload: "error" as const, fileUploadId: "replacement" } };
    setNodes([replacement]);
    await act(async () => api.retryUploadQueue());
    expect(api.uploadQueue).toHaveLength(0);
    expect(nodesRef.current[0]).toBe(replacement);
});

test("文件上传完成即可释放槽位，收到画布绑定回执后才清除待同步标记", async () => {
    let confirm!: () => void;
    const gate = new Promise<void>((resolve) => {
        confirm = resolve;
    });
    bindingGate = () => gate;
    await act(async () => {
        await api.createFileNode(new File(["image"], "photo.png", { type: "image/png" }), { x: 0, y: 0 }, undefined, options);
    });
    expect(nodesRef.current[0]?.metadata?.fileUploadBindingPending).toBe(true);
    expect(confirmed).toHaveLength(0);
    await act(async () => confirm());
    expect(confirmed).toHaveLength(1);
    expect(nodesRef.current[0]?.metadata?.fileUploadBindingPending).toBeUndefined();
    expect(nodesRef.current[0]?.metadata?.fileUploadId).toBeUndefined();
});

test.each(["success", "failure"])("本地暂存文件的重试不能覆盖同一节点上正在替换的新文件 (%s)", async (outcome) => {
    const render = () => act(async () => root!.render(<Harness />));
    await render();
    deferUploads = true;
    const old = new File(["old"], "old.md", { type: "text/markdown" });
    const replacement = new File(["new"], "new.md", { type: "text/markdown" });
    await act(async () => api.enqueueUploadFiles([old]));
    const node = nodesRef.current[0];
    const storageKey = canvasUploadStorageKey("canvas", node.id, node.type, node.metadata!.fileUploadId!);
    await act(async () => pending.get(old.name)!.resolve({ ...uploaded(old.name), storageKey, remoteUploadError: "offline" }));
    expect(api.uploadQueue[0]?.localOnly).toBe(true);
    pending.delete(old.name);

    let replacing!: Promise<string | null>;
    await act(async () => {
        replacing = api.createFileNode(replacement, node.position, node.id, options);
    });
    await render();
    await act(async () => api.retryUploadQueue());
    expect([...pending.keys()]).toEqual([replacement.name]);
    await act(async () => {
        if (outcome === "success") pending.get(replacement.name)!.resolve(uploaded(replacement.name));
        else pending.get(replacement.name)!.reject(new Error("replace failed"));
        await replacing;
    });
    await render();
    if (outcome === "success") {
        expect(api.uploadQueue).toHaveLength(0);
        expect(nodesRef.current[0].metadata?.content).toBe("new");
    } else {
        expect(api.uploadQueue[0]?.localOnly).toBe(true);
        await act(async () => api.retryUploadQueue());
        expect(nodesRef.current[0].metadata?.fileUploadId).toBe(node.metadata?.fileUploadId);
        await act(async () => pending.get(old.name)!.resolve(uploaded(old.name)));
        expect(nodesRef.current[0].metadata?.content).toBe("old");
        expect(api.uploadQueue[0]?.status).toBe("done");
        expect(api.uploadQueue[0]?.localOnly).toBeFalsy();
    }
});

test("同一节点改用新文件后清除旧文件的待绑定队列", async () => {
    const render = () => act(async () => root!.render(<Harness />));
    await render();
    let confirm!: () => void;
    const gate = new Promise<void>((resolve) => {
        confirm = resolve;
    });
    bindingGate = () => gate;
    await act(async () => api.enqueueUploadFiles([new File(["old"], "old.md", { type: "text/markdown" })]));
    expect(api.uploadQueue[0]?.syncPending).toBe(true);
    const old = nodesRef.current[0];
    setNodes([{ ...old, metadata: { storageKey: "resource:replacement", fileUploadId: "replacement", fileUploadBindingPending: true } }]);
    await render();
    await act(async () => confirm());
    expect(api.uploadQueue).toHaveLength(0);
    expect(nodesRef.current[0].metadata?.fileUploadBindingPending).toBe(true);
});

test("画布补绑持续失败时按退避间隔停止自动重试，保持待同步状态", async () => {
    nodesRef.current = [
        {
            id: "binding",
            type: CanvasNodeType.Image,
            title: "photo",
            position: { x: 0, y: 0 },
            width: 200,
            height: 100,
            metadata: { fileUploadId: "upload", fileUploadBindingPending: true, storageKey: "resource:photo" },
        },
    ];
    uploadRecoveryReady = true;
    let attempts = 0;
    bindingGate = async () => {
        attempts++;
        throw new Error("未确认绑定");
    };
    const timers: Array<{ handler: () => void; delay: number }> = [];
    const original = window.setTimeout.bind(window);
    const timer = spyOn(window, "setTimeout").mockImplementation(((handler: () => void, delay: number) => {
        if (delay < 1000 || !delay) return original(handler, delay);
        timers.push({ handler, delay });
        return -timers.length;
    }) as typeof window.setTimeout);
    try {
        await act(async () => root!.render(<Harness />));
        for (const delay of [1500, 3000, 6000, 12000, 24000]) {
            const next = timers.shift();
            expect(next?.delay).toBe(delay);
            await act(async () => next!.handler());
        }
        expect(attempts).toBe(6);
        expect(timers).toHaveLength(0);
        expect(confirmed).toHaveLength(0);
        expect(nodesRef.current[0].metadata?.fileUploadBindingPending).toBe(true);
    } finally {
        timer.mockRestore();
    }
});

test.each(["immediate", "temporary", "manual", "translated", "before-binding"])("重开画布补绑服务器已保存的文件，保留原位且无需重新上传 (%s)", async (mode) => {
    const uploadId = mode === "translated" ? undefined : "abcdefghijklmnopqrstu";
    const placeholder: CanvasNodeData = {
        id: "interrupted",
        title: "已移动的图片",
        type: CanvasNodeType.Image,
        position: { x: 700, y: 550 },
        width: 400,
        height: 300,
        metadata: { fileUpload: "uploading", fileUploadId: uploadId, fileUploadProgress: 100, originalFileName: "source.png", naturalWidth: 800, naturalHeight: 600 },
    };
    if (mode === "translated") placeholder.metadata = { ...placeholder.metadata, fileUpload: "error", fileUploadErrorCode: "interrupted", errorDetails: "Upload interrupted." };
    if (mode === "before-binding") placeholder.metadata = { ...placeholder.metadata, fileUpload: undefined, storageKey: "resource:stored-image", content: "/api/resources/stored-image/file", fileUploadBindingPending: true };
    nodesRef.current = [placeholder];
    recoveredUploads = [
        {
            nodeId: placeholder.id,
            state: "ready",
            assetId: mode === "before-binding" ? "already-registered" : undefined,
            resource: {
                id: "stored-image",
                userId: "upload-behavior-test",
                kind: "image",
                status: "ready",
                provider: "local",
                endpoint: "",
                bucket: "",
                objectKey: "",
                publicUrl: "",
                mimeType: "image/png",
                size: 50,
                width: 800,
                height: 600,
                createdAt: "",
                updatedAt: "",
            },
        },
    ];
    deferUploads = true;
    uploadRecoveryReady = true;
    recoveryUnavailable = mode === "temporary" || mode === "manual";
    const timers: Array<{ handler: () => void; delay: number }> = [];
    const original = window.setTimeout.bind(window);
    const timer = spyOn(window, "setTimeout").mockImplementation(((handler: () => void, delay: number) => {
        if (delay < 1000 || !delay) return original(handler, delay);
        timers.push({ handler, delay });
        return -timers.length;
    }) as typeof window.setTimeout);
    try {
        await act(async () => root!.render(<Harness />));
        if (mode === "temporary") {
            recoveryUnavailable = false;
            expect(timers[0]?.delay).toBe(1500);
            await act(async () => timers.shift()!.handler());
            expect(recoveryRequests).toHaveLength(2);
        }
        if (mode === "manual") {
            for (const delay of [1500, 3000, 6000, 12000, 24000]) {
                expect(timers[0]?.delay).toBe(delay);
                await act(async () => timers.shift()!.handler());
            }
            expect(recoveryRequests).toHaveLength(6);
            expect(timers).toHaveLength(0);
            expect(confirmed).toHaveLength(0);
            recoveryUnavailable = false;
            await act(async () => api.retryUploadRecovery());
            expect(recoveryRequests).toHaveLength(7);
        }
        expect(timers).toHaveLength(0);
    } finally {
        timer.mockRestore();
    }

    expect(recoveryRequests).toContainEqual([{ nodeId: placeholder.id, nodeType: CanvasNodeType.Image, uploadId }]);
    if (mode === "before-binding") {
        expect(recoveryAssetReads).toEqual([["already-registered"]]);
        expect(persisted[0]?.metadata?.assetId).toBe("already-registered");
    }
    expect([...pending.keys()]).toEqual([]);
    expect(nodesRef.current).toHaveLength(1);
    expect(nodesRef.current[0]).toMatchObject({
        id: placeholder.id,
        title: placeholder.title,
        position: placeholder.position,
        width: placeholder.width,
        height: placeholder.height,
        metadata: { storageKey: "resource:stored-image", status: "success", assetId: mode === "before-binding" ? "already-registered" : "asset:interrupted" },
    });
    expect(nodesRef.current[0].metadata?.fileUpload).toBeUndefined();
    expect(nodesRef.current[0].metadata?.fileUploadErrorCode).toBeUndefined();
    expect(nodesRef.current[0].metadata?.fileUploadId).toBeUndefined();
    expect(confirmed).toHaveLength(1);
});

test("系统剪贴板的多张图作为同一批粘贴，行列对齐", async () => {
    const files = Array.from({ length: 5 }, (_, index) => new File(["image"], `photo-${index}.png`, { type: "image/png" }));
    const event = { clipboardData: { files } } as unknown as ClipboardEvent;
    await act(async () => {
        expect(await api.pasteSystemClipboard({ x: 200, y: 300 }, event)).toBe(true);
    });

    expect(nodesRef.current.map((node) => node.title)).toEqual(files.map((file) => file.name));
    expect(nodesRef.current[0].position.x).toBe(nodesRef.current[3].position.x);
    expect(nodesRef.current[1].position.x).toBe(nodesRef.current[4].position.x);
    expect(nodesRef.current[0].position.y).toBe(nodesRef.current[2].position.y);
    expect(persisted).toHaveLength(files.length);
});

test("粘贴错列的独立媒体重排为同一网格，带连线的组保留相对坐标", async () => {
    let operations!: ReturnType<typeof useCanvasNodeOperations>;
    const connectionsRef = { current: [] as CanvasConnection[] };
    function ClipboardHarness() {
        operations = useCanvasNodeOperations({
            projectId: "canvas",
            defaultDrawingEngine: "excalidraw",
            nodesRef,
            connectionsRef,
            selectedNodeIdsRef,
            getCanvasCenter: () => ({ x: 0, y: 0 }),
            setNodes,
            setConnections: (value) => {
                connectionsRef.current = typeof value === "function" ? value(connectionsRef.current) : value;
            },
            setSelectedNodeIds: silent,
            setSelectedConnectionId: silent,
            setContextMenu: silent,
            setDialogNodeId: silent,
            onNodesDeleted: silent,
        });
        return null;
    }
    await act(async () => root!.render(<ClipboardHarness />));
    const sourceNodes: CanvasNodeData[] = Array.from({ length: 21 }, (_, index) => ({
        id: `source-${index}`,
        title: `图 ${index}`,
        type: CanvasNodeType.Image,
        position: { x: (index % 4) * 440 + (index < 12 ? 1800 : 0), y: Math.floor(index / 4) * 400 },
        width: index % 3 ? 320 : 400,
        height: index % 3 ? 180 : 240,
    }));
    setNodes(sourceNodes);
    const paste = (nodes: CanvasNodeData[], connections: CanvasConnection[]) => {
        connectionsRef.current = connections;
        operations.copyNodesToClipboard(new Set(nodes.map((node) => node.id)));
        connectionsRef.current = [];
        const { marker } = JSON.parse(sessionStorage.getItem(scopedStorageKey("open-ai-canvas:nodes-clipboard"))!);
        expect(operations.restoreCopiedNodesFromText(marker + "-stale")).toBe(false);
        setActiveUserScope("another-upload-user");
        expect(operations.restoreCopiedNodesFromText(marker)).toBe(false);
        expect(operations.pasteCopiedNodes()).toBe(false);
        setActiveUserScope("upload-behavior-test");
        expect(operations.restoreCopiedNodesFromText(marker)).toBe(true);
        expect(operations.pasteCopiedNodes()).toBe(true);
    };
    await act(async () => paste(sourceNodes, []));
    const pasted = nodesRef.current.slice(sourceNodes.length);
    expect(pasted).toHaveLength(21);
    expect(new Set(pasted.map((node) => node.position.y)).size).toBe(6);
    expect(new Set(pasted.map((node) => node.position.x)).size).toBe(4);
    expect(pasted[0].position.x).toBe(pasted[4].position.x);
    expect(pasted[1].position.x).toBe(pasted[5].position.x);
    expect(pasted[0].width).toBe(sourceNodes[0].width);
    expect(nodesRef.current.slice(0, sourceNodes.length)).toEqual(sourceNodes);

    const linked = [sourceNodes[0], sourceNodes[12]];
    await act(async () => paste(linked, [{ id: "source-link", fromNodeId: linked[0].id, toNodeId: linked[1].id }]));
    const [first, second] = nodesRef.current.slice(-2);
    expect(second.position.x - first.position.x).toBe(linked[1].position.x - linked[0].position.x);
    expect(second.position.y - first.position.y).toBe(linked[1].position.y - linked[0].position.y);
    expect(connectionsRef.current).toMatchObject([{ fromNodeId: first.id, toNodeId: second.id }]);
});

test("复刻面板选择文件填入原槽位，拖入替换素材会得到独立节点，两次上传均保持草稿选中", async () => {
    const video: CanvasNodeData = { id: "video", title: "样片", type: CanvasNodeType.Video, position: { x: 0, y: 0 }, width: 320, height: 180, metadata: { content: "clip.mp4" } };
    const draft = buildVideoRemakeDraft(video.id, [video], [], defaultConfig);
    const slot = draft.nodes.find((node) => node.type === CanvasNodeType.Image)!;
    nodesRef.current = draft.nodes;
    selectedNodeIdsRef.current = new Set([draft.target.id]);
    dialogNodeId = draft.target.id;
    await act(async () => {
        api.handleUploadRequest(slot.id, undefined, { preserveSelection: true });
        await api.handleImageInputChange({ target: { files: [new File(["image"], "first.png", { type: "image/png" })], value: "" } } as unknown as React.ChangeEvent<HTMLInputElement>);
    });
    expect(nodesRef.current.find((node) => node.id === slot.id)?.metadata?.storageKey).toBe("resource:first.png");
    let replacementId: string | null = null;
    await act(async () => {
        replacementId = await api.createFileNode(new File(["image"], "second.png", { type: "image/png" }), slot.position, undefined, { preserveSelection: true });
    });
    expect(nodesRef.current.find((node) => node.id === replacementId)?.metadata?.storageKey).toBe("resource:second.png");
    expect(nodesRef.current.find((node) => node.id === slot.id)?.metadata?.storageKey).toBe("resource:first.png");
    expect(selectedNodeIdsRef.current).toEqual(new Set([draft.target.id]));
    expect(dialogNodeId).toBe(draft.target.id);
});

test("audio upload display names omit the extension while all media retain the entire filename in metadata", async () => {
    for (const [name, type, title] of [
        ["镜头参考_非常长的原始文件名_包含空格 与多个.版本.v12.PNG", "image/png", "镜头参考_非常长的原始文件名_包含空格 与多个.版本.v12.PNG"],
        ["镜头原片.v2.mp4", "video/mp4", "镜头原片.v2.mp4"],
        ["配音.final.wav", "audio/wav", "配音.final"],
        ["剧情梗概.v2.md", "text/markdown", "剧情梗概.v2.md"],
    ]) {
        let id: string | null = null;
        await act(async () => {
            id = await api.createFileNode(new File(["actual script text"], name, { type }), { x: 0, y: 0 }, undefined, { quiet: { nodeId: name } });
        });
        const result = nodesRef.current.find((node) => node.id === id)!;
        expect(result.title).toBe(title);
        expect(result.metadata?.originalFileName).toBe(name);
        expect(result.metadata?.fileUpload).toBeUndefined();
        const asset = canvasNodeToAsset(result, { canvasId: "canvas", source: "canvas-upload" })!;
        expect(asset.title).toBe(title);
        expect(asset.metadata?.originalFileName).toBe(name);
    }
});

test("concurrent uploads complete in either order without crossing names or identities", async () => {
    deferUploads = true;
    let first!: Promise<string | null>;
    let second!: Promise<string | null>;
    await act(async () => {
        first = api.createFileNode(new File(["one"], "one.md", { type: "text/markdown" }), { x: 0, y: 0 }, undefined, { quiet: { nodeId: "one" } });
        second = api.createFileNode(new File(["two"], "two.md", { type: "text/markdown" }), { x: 10, y: 0 }, undefined, { quiet: { nodeId: "two" } });
    });
    await act(async () => {
        pending.get("two.md")!.resolve(uploaded("two.md"));
        await second;
    });
    expect(nodesRef.current.find((node) => node.id === "one")?.metadata?.fileUpload).toBe("uploading");
    await act(async () => {
        pending.get("one.md")!.resolve(uploaded("one.md"));
        await first;
    });
    expect(nodesRef.current.map((node) => [node.id, node.title, node.metadata?.originalFileName])).toEqual([
        ["one", "one.md", "one.md"],
        ["two", "two.md", "two.md"],
    ]);
});

test("同批文件合并绑定，删除其中一个不会复活节点或丢失其他文件", async () => {
    let calls = 0;
    const binding = Promise.withResolvers<void>();
    bindingGate = async () => {
        calls++;
        binding.resolve();
    };
    await act(async () => {
        await api.handleUploadFiles(["one.md", "two.md", "three.md"].map((name) => new File([name], name, { type: "text/markdown" })));
    });
    expect(nodesRef.current).toHaveLength(3);
    expect(confirmed).toHaveLength(0);
    nodesRef.current = nodesRef.current.slice(1);
    await act(async () => {
        await binding.promise;
    });
    expect(calls).toBe(1);
    expect(confirmed.map((node) => node.id).sort()).toEqual(nodesRef.current.map((node) => node.id).sort());
    expect(nodesRef.current.every((node) => !node.metadata?.fileUploadBindingPending)).toBe(true);
});

for (const entry of ["upload dialog", "direct batch upload"] as const) {
    test(`${entry} stops queued files on account change`, async () => {
        deferUploads = true;
        const files = ["one.md", "two.md", "three.md", "queued.md"].map((name) => new File([name], name, { type: "text/markdown" }));
        let batch: Promise<boolean> | undefined;
        await act(async () => {
            if (entry === "upload dialog") api.enqueueUploadFiles(files);
            else batch = api.handleUploadFiles(files);
        });
        expect(pending.size).toBe(3);
        await act(async () => {
            setActiveUserScope("another-upload-user");
            for (const [name, task] of pending) task.resolve(uploaded(name));
            await batch;
        });
        expect(pending.has("queued.md")).toBe(false);
        expect(persisted).toEqual([]);
    });

    test(`${entry} reserves all batch nodes before the first three transfers finish`, async () => {
        deferUploads = true;
        const names = ["one.md", "two.md", "three.md", "four.png", "cancel.md"];
        const files = names.map((name) => new File([name], name, { type: name.endsWith(".png") ? "image/png" : "text/markdown" }));
        let batchUpload: Promise<boolean> | undefined;
        await act(async () => {
            if (entry === "upload dialog") api.enqueueUploadFiles(files);
            else batchUpload = api.handleUploadFiles(files);
        });

        expect(nodesRef.current.map((node) => node.title)).toEqual(names);
        expect(new Set(nodesRef.current.map(({ position }) => `${position.x},${position.y}`)).size).toBe(names.length);
        expect(nodesRef.current.slice(3).map((node) => node.metadata?.fileUpload)).toEqual(["queued", "queued"]);
        expect([...pending.keys()]).toEqual(names.slice(0, 3));
        const queuedImage = nodesRef.current[3];
        const fourthId = queuedImage.id;
        const queuedGeometry = { width: 480, height: 360, position: queuedImage.position };
        expect(queuedImage).toMatchObject(queuedGeometry);
        const queuedPreview = uploadPreviewUrl(fourthId);
        expect(queuedPreview).toStartWith("blob:");
        const canceledId = nodesRef.current[4].id;

        await act(async () => {
            if (entry === "upload dialog") api.removeUploadQueueItem(api.uploadQueue.find((item) => item.nodeId === canceledId)!.id);
            else setNodes((nodes) => nodes.filter((node) => node.id !== canceledId));
            pending.get("one.md")!.resolve(uploaded("one.md"));
        });
        expect(pending.has("four.png")).toBe(true);
        expect(nodesRef.current.find((node) => node.id === fourthId)).toMatchObject({ ...queuedGeometry, metadata: { fileUpload: "uploading" } });
        expect(uploadPreviewUrl(fourthId)).toBe(queuedPreview);

        await act(async () => {
            for (const name of ["two.md", "three.md"]) pending.get(name)!.resolve(uploaded(name));
            pending.get("four.png")!.resolve({ ...uploaded("four.png"), width: 512, height: 383 });
            await batchUpload;
        });
        expect(pending.has("cancel.md")).toBe(false);
        expect(nodesRef.current.map((node) => node.title)).toEqual(names.slice(0, 4));
        expect(nodesRef.current[3].id).toBe(fourthId);
        expect(nodesRef.current[3]).toMatchObject({ ...queuedGeometry, metadata: { naturalWidth: 800, naturalHeight: 600 } });
        expect(nodesRef.current[3].metadata?.fileUpload).toBeUndefined();
        expect(selectedNodeIdsRef.current.size).toBe(0);
    });
}

test("removing the placeholder cancels insertion when the upload later completes", async () => {
    deferUploads = true;
    let task!: Promise<string | null>;
    await act(async () => {
        task = api.createFileNode(new File(["text"], "cancel.md", { type: "text/markdown" }), { x: 0, y: 0 }, undefined, options);
    });
    nodesRef.current = [];
    let id: string | null = "unexpected";
    await act(async () => {
        pending.get("cancel.md")!.resolve(uploaded("cancel.md"));
        id = await task;
    });
    expect(id).toBeNull();
    expect(nodesRef.current).toEqual([]);
    expect(persisted).toEqual([]);
});

test("leaving the canvas while uploading cannot add assets after unmount", async () => {
    deferUploads = true;
    let task!: Promise<string | null>;
    await act(async () => {
        task = api.createFileNode(new File(["text"], "leaving.md", { type: "text/markdown" }), { x: 0, y: 0 }, undefined, options);
    });
    await act(async () => root!.unmount());
    root = undefined;
    pending.get("leaving.md")!.resolve(uploaded("leaving.md"));
    expect(await task).toBeNull();
    expect(persisted).toEqual([]);
});

test("an explicit rename during upload wins while original filename metadata remains intact", async () => {
    deferUploads = true;
    for (const [name, type, title] of [
        ["original.md", "text/markdown", "original.md"],
        ["配音.final.wav", "audio/wav", "配音.final"],
    ]) {
        nodesRef.current = [];
        let task!: Promise<string | null>;
        await act(async () => {
            task = api.createFileNode(new File(["file"], name, { type }), { x: 0, y: 0 }, undefined, options);
        });
        expect(nodesRef.current[0]).toMatchObject({ title, metadata: { originalFileName: name, fileUpload: "uploading" } });
        nodesRef.current = nodesRef.current.map((node) => ({ ...node, title: "User title" }));
        await act(async () => {
            pending.get(name)!.resolve(uploaded(name));
            await task;
        });
        expect(nodesRef.current[0]).toMatchObject({ title: "User title", metadata: { originalFileName: name } });
    }
});

test("account switching prevents a pending upload from publishing into another scope", async () => {
    deferUploads = true;
    let task!: Promise<string | null>;
    await act(async () => {
        task = api.createFileNode(new File(["text"], "scope.md", { type: "text/markdown" }), { x: 0, y: 0 }, undefined, options);
    });
    setActiveUserScope("another-upload-user");
    pending.get("scope.md")!.resolve(uploaded("scope.md"));
    expect(await task).toBeNull();
    expect(persisted).toEqual([]);
});

test("替换丢失的本机媒体时保留云端和仍可读取的历史，失效文件不再阻止新版本保存", async () => {
    for (const type of [CanvasNodeType.Image, CanvasNodeType.Video]) {
        const file = type === CanvasNodeType.Image ? new File(["new"], "new.png", { type: "image/png" }) : new File(["new"], "new.mp4", { type: "video/mp4" });
        const versions = ["resource:cloud", type + ":saved"].map((storageKey, i) => ({
            id: "v" + i,
            number: i + 1,
            createdAt: "2026-01-01",
            source: "upload" as const,
            media: { storageKey },
        }));
        const original: CanvasNodeData = {
            id: "original",
            type,
            title: "缺失文件",
            position: { x: 0, y: 0 },
            width: 320,
            height: 180,
            metadata: { storageKey: type + ":lost", assetId: "missing", mediaVersions: versions },
        };
        nodesRef.current = [original];
        await act(async () => {
            expect(await api.replaceNodeMedia(original.id, file)).toBe(true);
        });
        const node = nodesRef.current[0]!;
        const history = node.metadata!.mediaVersions!;
        expect(history.slice(0, 2)).toEqual(versions);
        expect(history.map((item) => item.media.storageKey)).toEqual(["resource:cloud", type + ":saved", "resource:" + file.name]);
        expect(node.metadata!.currentMediaVersionId).toBe(history.at(-1)!.id);
        expect(persisted.at(-1)!.metadata!.mediaVersions).toEqual(history);
        expect(confirmed.at(-1)?.metadata?.storageKey).toBe("resource:" + file.name);
        expect(original.metadata!.storageKey).toBe(type + ":lost");
    }
});

test("failed replacement restores old media; successful replacement takes the new filename", async () => {
    nodesRef.current = [{ id: "original", title: "old.txt", type: CanvasNodeType.Text, position: { x: 0, y: 0 }, width: 200, height: 100, metadata: { content: "old", originalFileName: "old.txt" } }];
    failure = new Error("rejected");
    await act(async () => {
        await api.createFileNode(new File(["new"], "new.txt", { type: "text/plain" }), { x: 0, y: 0 }, "original", options);
    });
    expect(nodesRef.current[0]).toMatchObject({ title: "old.txt", metadata: { content: "old", originalFileName: "old.txt" } });
    failure = undefined;
    await act(async () => {
        await api.createFileNode(new File(["new"], "new.txt", { type: "text/plain" }), { x: 0, y: 0 }, "original", options);
    });
    expect(nodesRef.current[0]).toMatchObject({ title: "new.txt", metadata: { content: "new", originalFileName: "new.txt" } });
});

test("replacing audio updates filename-derived titles and preserves custom or untraceable titles", async () => {
    for (const [title, originalFileName, expected] of [
        ["旧配音.final.wav", "旧配音.final.wav", "新配音.take2"],
        ["旧配音.final", "旧配音.final.wav", "新配音.take2"],
        ["第一幕旁白", "旧配音.final.wav", "第一幕旁白"],
        ["用户特意命名.wav", "旧配音.final.wav", "用户特意命名.wav"],
        ["来源不详的旧标题", undefined, "来源不详的旧标题"],
    ] as const) {
        nodesRef.current = [{ id: "original", title, type: CanvasNodeType.Audio, position: { x: 0, y: 0 }, width: 200, height: 100, metadata: { originalFileName, content: "old-audio" } }];
        await act(async () => {
            await api.createFileNode(new File(["audio"], "新配音.take2.MP3", { type: "audio/mpeg" }), { x: 0, y: 0 }, "original", options);
        });
        expect(nodesRef.current[0]).toMatchObject({ title: expected, metadata: { originalFileName: "新配音.take2.MP3" } });
        expect(canvasNodeToAsset(nodesRef.current[0], { canvasId: "canvas", source: "canvas-upload" })?.title).toBe(expected);
    }
});

test("renaming an audio node during replacement wins over the uploaded filename", async () => {
    deferUploads = true;
    nodesRef.current = [{ id: "original", title: "旧配音", type: CanvasNodeType.Audio, position: { x: 0, y: 0 }, width: 200, height: 100, metadata: { originalFileName: "旧配音.wav", content: "old-audio" } }];
    let task!: Promise<string | null>;
    await act(async () => {
        task = api.createFileNode(new File(["audio"], "新配音.final.wav", { type: "audio/wav" }), { x: 0, y: 0 }, "original", options);
    });
    nodesRef.current = nodesRef.current.map((node) => ({ ...node, title: "用户修订的旁白" }));
    await act(async () => {
        pending.get("新配音.final.wav")!.resolve(uploaded("新配音.final.wav"));
        await task;
    });
    expect(nodesRef.current[0]).toMatchObject({ title: "用户修订的旁白", metadata: { originalFileName: "新配音.final.wav" } });
});

test("library import retains long titles for every media type and uploaded text filenames", async () => {
    const title = "素材原始名称_超出三十二字符不应截掉扩展名_包含多个.版本.final.png";
    const image = { kind: "image" as const, id: "image", title, coverUrl: "", tags: [], metadata: { originalFileName: title }, data: { dataUrl: "", storageKey: "resource:image", width: 800, height: 600 } };
    const payloads = [
        ...assetPickerItemsToInsertPayloads(["image"], [{ id: "image", title, asset: image as never }]),
        { kind: "text" as const, title: "script.v3.md", content: "正文不会成为标题", originalFileName: "script.v3.md" },
        { kind: "video" as const, title: "视频源片.v2.mp4", url: "video", width: 800, height: 600 },
        { kind: "audio" as const, title: "音频.wav", url: "audio" },
    ];
    await act(async () => {
        await api.handleAssetsInsert(payloads);
    });
    expect(nodesRef.current.map((node) => node.title)).toEqual(payloads.map((payload) => payload.title));
    expect(nodesRef.current[0].metadata?.originalFileName).toBe(title);
});

test("仅悬停已有视频的画面才请求播放，鼠标移出或焦点离开时请求暂停", async () => {
    const calls: boolean[] = [];
    const node: CanvasNodeData = {
        id: "video",
        type: CanvasNodeType.Video,
        title: "样片",
        position: { x: 0, y: 0 },
        width: 320,
        height: 180,
        metadata: { content: "/clip.mp4" },
    };
    await act(async () =>
        root!.render(
            <CanvasNode
                data={node}
                renderLOD="preview"
                scale={0.2}
                isSelected={false}
                isRelated={false}
                isFocusRelated={false}
                isConnectionTarget={false}
                showImageInfo={false}
                onMouseDown={silent}
                onHoverStart={silent}
                onHoverEnd={silent}
                onConnectStart={silent}
                onResize={silent}
                onContentChange={silent}
                onContextMenu={silent}
                onMediaHoverChange={(_, hovering) => calls.push(hovering)}
            />,
        ),
    );
    const cover = container.querySelector(".canvas-node-shell")!;
    const pointer = async (type: string, pointerType: string, buttons = 0) => act(async () => cover.dispatchEvent(new dom.PointerEvent(type, { bubbles: true, pointerType, buttons })));

    await pointer("pointerover", "touch");
    await pointer("pointerout", "touch");
    await pointer("pointerover", "mouse", 1);
    expect(calls).toEqual([]);
    await pointer("pointerover", "mouse");
    await pointer("pointerout", "mouse");
    await pointer("pointerover", "mouse");
    await pointer("pointerdown", "mouse", 1);
    const child = cover.firstElementChild!;
    await act(async () => cover.dispatchEvent(new dom.FocusEvent("focusout", { bubbles: true, relatedTarget: child })));
    expect(calls).toEqual([true, false, true]);
    await act(async () => cover.dispatchEvent(new dom.FocusEvent("focusout", { bubbles: true, relatedTarget: container })));
    expect(calls).toEqual([true, false, true, false]);
});

test("缩小画布后支持鼠标和键盘播放，拖动节点不播放，静音预览可用鼠标切到手动播放", async () => {
    const node: CanvasNodeData = {
        id: "video",
        type: CanvasNodeType.Video,
        title: "样片",
        position: { x: 0, y: 0 },
        width: 320,
        height: 180,
        metadata: { content: "/clip.mp4" },
    };
    const plays: string[] = [];
    function VideoCanvas({ mediaPlayback }: { mediaPlayback?: VideoPlaybackRequest }) {
        const [nodes, setNodes] = React.useState([node]);
        const nodeList = React.useRef(nodes);
        nodeList.current = nodes;
        const canvas = React.useRef<HTMLDivElement>(null);
        const viewport = React.useRef({ x: 0, y: 0, k: 0.2 });
        const selection = React.useRef(new Set<string>());
        const historyPaused = React.useRef(false);
        const controller = useCanvasSelectionController({
            containerRef: canvas,
            nodesRef: nodeList,
            viewportRef: viewport,
            selectedNodeIdsRef: selection,
            historyPausedRef: historyPaused,
            screenToCanvas: (x, y) => ({ x: x / 0.2, y: y / 0.2 }),
            setNodes,
            setSelectedNodeIds: silent,
            setSelectedConnectionId: silent,
            cancelPendingConnectionCreate: silent,
            onCanvasSelectionStart: silent,
            onNodeInteractionStart: silent,
            onNodeClick: silent,
            onDeselect: silent,
        });
        return (
            <div ref={canvas}>
                <CanvasNode
                    data={nodes[0]}
                    renderLOD="preview"
                    scale={0.2}
                    dragOffset={controller.dragPreview ?? undefined}
                    mediaPlayback={mediaPlayback}
                    isSelected={false}
                    isRelated={false}
                    isFocusRelated={false}
                    isConnectionTarget={false}
                    showImageInfo={false}
                    onMouseDown={controller.handleNodeMouseDown}
                    onHoverStart={silent}
                    onHoverEnd={silent}
                    onConnectStart={silent}
                    onResize={silent}
                    onContentChange={silent}
                    onContextMenu={silent}
                    onMediaPlayRequest={(id) => plays.push(id)}
                />
            </div>
        );
    }
    const render = (mediaPlayback?: VideoPlaybackRequest) => act(async () => root!.render(<VideoCanvas mediaPlayback={mediaPlayback} />));
    const selector = 'button[aria-label="播放 样片"]';
    await render();
    const button = container.querySelector<HTMLButtonElement>(selector)!;
    expect(button.textContent).toBe("");
    expect(container.querySelector("video")).toBeNull();
    const mouse = (target: EventTarget, type: string, clientX: number, shiftKey = false) => target.dispatchEvent(new dom.MouseEvent(type, { bubbles: true, clientX, clientY: 12, detail: 1, shiftKey }));
    await act(async () => {
        mouse(button, "mousedown", 8);
        mouse(window, "mousemove", 28);
        mouse(button, "mouseup", 28);
        mouse(button, "click", 28);
    });
    expect(plays).toEqual([]);
    expect(container.querySelector<HTMLElement>('[data-node-id="video"]')!.style.transform).toBe("translate(100px, 0px)");
    await act(async () => {
        mouse(button, "mousedown", 28, true);
        mouse(button, "mouseup", 28, true);
        mouse(button, "click", 28, true);
    });
    expect(plays).toEqual([]);
    await act(async () => mouse(button, "mousedown", 28));
    expect(plays).toEqual([]);
    await act(async () => {
        mouse(button, "mouseup", 28);
        mouse(button, "click", 28);
    });
    expect(plays).toEqual(["video"]);

    button.focus();
    expect(document.activeElement === button).toBe(true);
    await act(async () => button.dispatchEvent(new dom.MouseEvent("click", { bubbles: true, detail: 0 })));
    expect(plays).toEqual(["video", "video"]);
    expect(document.activeElement === button.parentElement).toBe(true);

    await render({ paused: false, muted: true });
    expect(container.querySelector(selector)).toBeNull();
    const playerSurface = container.querySelector(".canvas-node-shell")!.firstElementChild!;
    await act(async () => {
        mouse(playerSurface, "mousedown", 28);
        mouse(playerSurface, "mouseup", 28);
    });
    expect(plays).toEqual(["video", "video", "video"]);
});
