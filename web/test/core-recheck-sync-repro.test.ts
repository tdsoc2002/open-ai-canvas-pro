import { afterEach, beforeEach, expect, test } from "bun:test";
import localforage from "localforage";
import { apiClient } from "../src/services/api/request";
import { setActiveUserScope } from "../src/lib/user-scope";
import { localForageStorageForScope } from "../src/lib/localforage-storage";
import { canvasContentHash } from "../src/lib/canvas/canvas-content";
import { initializeRemoteUserDataSession, loadCanvasProjectForEditing, resetRemoteUserDataSync, saveRemoteUserDataNow, syncRemoteUserData } from "../src/services/user-data-sync";
import { CANVAS_STORE_KEY, flushCanvasStorePersistence, useCanvasStore, type CanvasProject } from "../src/stores/canvas/use-canvas-store";
import { parseCanvasStorageDocument, serializeCanvasStorageDocument } from "../src/lib/canvas/canvas-storage-revision";
import { flushAssetStorePersistence, useAssetStore } from "../src/stores/use-asset-store";
import type { CanvasOperationsRequest } from "../src/services/api/user-data";
import { CanvasNodeType } from "../src/types/canvas";
import { applyCanvasImport } from "../src/pages/canvas/canvas-import-save";
import { CanvasSyncPendingError } from "../src/lib/canvas/sync-recovery";
import { ensureCanvasNodeAsset } from "../src/services/project-asset-sync";
import type { Asset } from "../src/stores/use-asset-store";
import type { AxiosAdapter } from "axios";

const originalWindow = globalThis.window;
const originalAdapter = apiClient.defaults.adapter;
const originalGet = localforage.getItem;
const originalSet = localforage.setItem;
const originalRemove = localforage.removeItem;
const disk = new Map<string, unknown>();
let remote: CanvasProject;
let mutations: CanvasOperationsRequest[];
let onWrite: (() => void) | undefined;
let scope: string;
let sequence = 0;

function node(id: string) {
    return {
        id,
        type: CanvasNodeType.Text,
        title: id,
        position: { x: 0, y: 0 },
        width: 100,
        height: 100,
    };
}

beforeEach(async () => {
    resetRemoteUserDataSync();
    disk.clear();
    mutations = [];
    onWrite = undefined;
    scope = `core-review-${++sequence}`;
    Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: {
            setTimeout: () => 1,
            clearTimeout: () => {},
            localStorage: {
                getItem: (key: string) => disk.get(key) ?? null,
                setItem: (key: string, value: string) => disk.set(key, value),
            },
            addEventListener: () => {},
            removeEventListener: () => {},
        },
    });
    localforage.getItem = (async (key: string) => disk.get(key) ?? null) as typeof localforage.getItem;
    localforage.setItem = (async (key: string, value: unknown) => {
        disk.set(key, value);
        return value;
    }) as typeof localforage.setItem;
    localforage.removeItem = async (key: string) => {
        disk.delete(key);
    };
    setActiveUserScope(scope);
    remote = {
        id: "canvas",
        revision: 1,
        title: "baseline",
        createdAt: "2026-10-15",
        updatedAt: "2026-10-15",
        nodes: [node("original")],
        connections: [],
        chatSessions: [],
        activeChatId: null,
        backgroundMode: "dots",
        showImageInfo: false,
        viewport: { x: 0, y: 0, k: 1 },
        previsScenes: [],
    };
    useCanvasStore.setState({ projects: [] });
    useAssetStore.setState({ assets: [] });
    apiClient.defaults.adapter = async (config) => {
        const url = String(config.url);
        let data: unknown;
        if (url === "/user-data/snapshot") data = { projects: [structuredClone(remote)], assets: [] };
        else if (url === "/canvas-projects/canvas" && config.method === "get") data = { project: structuredClone(remote) };
        else if (url === "/canvas-projects/canvas/operations" && config.method === "patch") {
            const body = JSON.parse(config.data) as CanvasOperationsRequest;
            mutations.push(body);
            for (const op of body.operations) {
                if (op.type === "set_field" && op.field === "title") {
                    expect(op.beforeValue).toBe(remote.title);
                    remote.title = String(op.value);
                } else if (op.type === "remove_node") {
                    expect(op.expected).toEqual(remote.nodes.find((item) => item.id === op.id));
                    remote.nodes = remote.nodes.filter((item) => item.id !== op.id);
                } else if (op.type === "create_node") {
                    expect(remote.nodes.some((item) => item.id === op.node.id)).toBe(false);
                    remote.nodes.push(structuredClone(op.node));
                } else throw new Error(`Unexpected review fixture operation: ${op.type}`);
            }
            remote.revision = (remote.revision || 0) + 1;
            const callback = onWrite;
            onWrite = undefined;
            callback?.();
            data = {
                project: { id: remote.id, revision: remote.revision },
                mutationId: body.mutationId,
            };
        } else throw new Error(`Unexpected review fixture request: ${config.method} ${url}`);
        return {
            config,
            status: 200,
            statusText: "",
            headers: {},
            data: { code: 0, data, msg: "ok" },
        };
    };
    await syncRemoteUserData(scope);
    mutations = [];
});

afterEach(async () => {
    await flushCanvasStorePersistence();
    await flushAssetStorePersistence();
    resetRemoteUserDataSync();
    apiClient.defaults.adapter = originalAdapter;
    localforage.getItem = originalGet;
    localforage.setItem = originalSet;
    localforage.removeItem = originalRemove;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else
        Object.defineProperty(globalThis, "window", {
            configurable: true,
            value: originalWindow,
        });
});

for (const switchAccount of [false, true]) {
    test(switchAccount ? "账号切换后停止旧项目的素材关联" : "关联项目只远端写当前账号的目标素材，不提交其他脏素材或画布", async () => {
        const target = `${scope}-target`;
        const projectId = `${scope}-project`;
        const textAsset = (id: string): Asset => ({ id, kind: "text", title: id, coverUrl: "", tags: [], category: "other", createdAt: "2026-10-15", updatedAt: "2026-10-15", data: { content: id } });
        useAssetStore.setState({ assets: [textAsset(target), textAsset(`${scope}-unrelated`)] });
        useCanvasStore.getState().renameProject("canvas", "keep local draft");
        const requests: string[] = [];
        apiClient.defaults.adapter = async (config) => {
            const request = `${config.method} ${config.url}`;
            requests.push(request);
            const response = (data: unknown, status = 200) => ({ config, status, statusText: "", headers: {}, data: { code: status === 200 ? 0 : status, data, msg: "fixture" } });
            if (request === "post /assets/batch") {
                expect(JSON.parse(config.data)).toEqual({ ids: [target] });
                if (switchAccount) setActiveUserScope("other-user");
                return response({ assets: [] });
            }
            if (request === `put /assets/${target}`) {
                expect(JSON.parse(config.data).asset).toMatchObject({ id: target, data: { content: target } });
                return response({});
            }
            if (request === `post /projects/${projectId}/assets`) {
                expect(JSON.parse(config.data).assetId).toBe(target);
                return response({ asset: { id: target, category: "other", status: "confirmed" } });
            }
            throw new Error(`Unexpected scoped sync request: ${request}`);
        };
        const link = ensureCanvasNodeAsset({
            canvasId: "canvas",
            domainProjectId: projectId,
            node: { ...node("text-node"), metadata: { assetId: target, content: target } },
            source: "canvas-manual",
        });
        if (switchAccount) {
            await expect(link).rejects.toThrow();
            expect(requests).toEqual(["post /assets/batch"]);
            return;
        }
        expect(await link).toMatchObject({ assetId: target, linkedToProject: true, syncPending: false });
        expect(requests).toEqual(["post /assets/batch", `put /assets/${target}`, `post /projects/${projectId}/assets`, `put /assets/${target}`]);
        expect(remote.title).toBe("baseline");
        expect(mutations).toHaveLength(0);
    });
}

for (const withCopy of [false, true]) {
    test(`reopening a pending third-party import${withCopy ? " with a copied node" : ""} uploads its cached assets before confirming canvas operations`, async () => {
        const assets = new Map<string, Asset>();
        const requests: string[] = [];
        const canvasAdapter = apiClient.defaults.adapter as AxiosAdapter;
        apiClient.defaults.adapter = async (config) => {
            const url = String(config.url);
            if (url.startsWith("/assets/")) {
                requests.push(`${config.method} ${url}`);
                const id = url.slice("/assets/".length);
                if (config.method === "put") assets.set(id, JSON.parse(config.data).asset);
                const asset = assets.get(id);
                return { config, status: asset ? 200 : 404, statusText: "", headers: {}, data: asset ? { code: 0, data: { asset } } : { code: 404, msg: "not found" } };
            }
            if (url.endsWith("/operations")) requests.push("canvas operations");
            return canvasAdapter(config);
        };
        let content: Pick<CanvasProject, "nodes" | "connections"> = { nodes: [...remote.nodes], connections: [] };
        const imported = {
            ...node("libtv-node"),
            type: CanvasNodeType.Image,
            metadata: { content: "https://libtv-res.liblib.art/fixture.png", importSource: { provider: "libtv" as const, projectUuid: "fixture", nodeKey: "fixture", batchId: "fixture" } },
        };
        expect(
            await applyCanvasImport([imported], [], {
                canvasId: "canvas",
                read: () => content,
                write: (next) => {
                    content = next;
                },
                persistLocal: async () => {
                    useCanvasStore.getState().updateProject("canvas", content);
                    await Promise.all([flushCanvasStorePersistence(), flushAssetStorePersistence()]);
                },
                syncRemote: async () => {
                    throw new CanvasSyncPendingError();
                },
            }),
        ).toBe("pending");
        const assetId = content.nodes[1].metadata?.assetId;
        expect(assetId).toBeTruthy();
        if (withCopy) {
            content = { ...content, nodes: [...content.nodes, { ...content.nodes[1], id: "copy" }] };
            useCanvasStore.getState().updateProject("canvas", content);
            await flushCanvasStorePersistence();
        }
        await initializeRemoteUserDataSession(scope);
        await loadCanvasProjectForEditing("canvas");
        await saveRemoteUserDataNow("canvas");
        expect(assets.has(assetId!)).toBe(true);
        expect(requests.indexOf(`put /assets/${assetId}`)).toBeLessThan(requests.indexOf("canvas operations"));
        expect(remote.nodes.map((item) => item.id)).toEqual(withCopy ? ["original", "libtv-node", "copy"] : ["original", "libtv-node"]);
    });
}

const pendingImage = {
    ...node("upscale"),
    type: CanvasNodeType.Image,
    updatedAt: "2026-10-15T08:00:00Z",
    metadata: { serverDelivery: true, taskClientOperationId: "op", taskId: "task", status: "loading" as const },
};
const deliveredImage = {
    ...pendingImage,
    position: { x: 640, y: 120 },
    updatedAt: "2026-10-15T08:01:00Z",
    metadata: {
        ...pendingImage.metadata,
        status: "success" as const,
        taskStatus: "succeeded" as const,
        storageKey: "resource:image",
        content: "/api/resources/image/file",
        assetId: "asset",
        generationEffectKeys: ["attach-node:task:upscale:0"],
    },
};

test("服务端交付后普通保存和拖动都保留图片，离线重读不退回旧占位", async () => {
    const { updateProject } = useCanvasStore.getState();
    updateProject("canvas", { nodes: [pendingImage] });
    await flushCanvasStorePersistence();
    updateProject("canvas", { nodes: [deliveredImage] });
    await flushCanvasStorePersistence();
    const moved = { ...deliveredImage, position: { x: 810, y: 320 } };
    updateProject("canvas", { nodes: [moved] });
    await flushCanvasStorePersistence();
    await useCanvasStore.persist.rehydrate();
    expect(useCanvasStore.getState().openProject("canvas")?.nodes).toEqual([moved]);
});

test("重开只恢复同次提交的旧占位，保留较新的拖动和新任务", async () => {
    const baseline = { ...remote, nodes: [deliveredImage] };
    const confirmed = { ...baseline, remoteContentHash: await canvasContentHash(baseline) };
    await localForageStorageForScope(scope).setItem("yingce:canvas-confirmed-baselines", JSON.stringify([confirmed]));
    const moved = { ...pendingImage, position: { x: 820, y: 60 }, updatedAt: "2026-10-15T08:02:00Z" };
    const retry = { ...pendingImage, metadata: { ...pendingImage.metadata, taskClientOperationId: "new-op", taskId: "new-task" } };
    for (const current of [moved, retry, pendingImage]) {
        useCanvasStore.setState({ projects: [{ ...remote, nodes: [current], title: "本地改名" }] });
        await initializeRemoteUserDataSession(scope);
        expect(useCanvasStore.getState().openProject("canvas")).toMatchObject({ title: "本地改名", nodes: [current === pendingImage ? deliveredImage : current] });
    }
});

test("云端确认落盘后重开，旧缓存不反向提交改名或已删除的节点", async () => {
    useCanvasStore.getState().renameProject("canvas", "已确认");
    await saveRemoteUserDataNow("canvas");
    await flushCanvasStorePersistence();
    await useCanvasStore.persist.rehydrate();
    const cached = useCanvasStore.getState().openProject("canvas")!;
    expect(cached.remoteContentHash).toBe(await canvasContentHash(cached));
    remote.title = "另一端的标题";
    remote.nodes = [node("remote")];
    remote.revision = cached.revision! + 1;
    mutations = [];
    await initializeRemoteUserDataSession(scope);
    const loaded = await loadCanvasProjectForEditing("canvas");
    await saveRemoteUserDataNow();
    expect(loaded?.title).toBe(remote.title);
    expect(loaded?.nodes.map((item) => item.id)).toEqual(["remote"]);
    expect(mutations).toEqual([]);
});

test("其他窗口增删节点和画布后，当前窗口连续两轮保存都只提交自己看到的变化", async () => {
    const storage = localForageStorageForScope(scope);
    const read = async () => parseCanvasStorageDocument(await storage.getItem(CANVAS_STORE_KEY));
    const document = await read();
    const peer = { ...remote, nodes: [node("other-editor")], revision: 2 };
    const other = { ...remote, id: "other-canvas" };
    document.state.projects = [peer, other];
    document.storageRevision++;
    document.tombstones.nodes.canvas = { original: document.storageRevision };
    await storage.setItem(CANVAS_STORE_KEY, serializeCanvasStorageDocument(document));
    for (const title of ["first", "second"]) {
        useCanvasStore.getState().renameProject("canvas", title);
        await flushCanvasStorePersistence();
        const stored = await read();
        expect(stored.state.projects.find((item) => item.id === other.id)).toEqual(other);
        const current = stored.state.projects.find((item) => item.id === "canvas")!;
        expect(current.title).toBe(title);
        expect(current.revision).toBe(2);
        expect(current.nodes.map((item) => item.id)).toEqual(["other-editor"]);
    }
});

test("reopening a dirty local draft preserves a node added remotely", async () => {
    useCanvasStore.getState().renameProject("canvas", "local edit");
    await flushCanvasStorePersistence();
    remote.nodes.push(node("other-editor"));
    remote.revision = 2;
    resetRemoteUserDataSync();
    await initializeRemoteUserDataSession(scope);
    await loadCanvasProjectForEditing("canvas");
    await saveRemoteUserDataNow("canvas");
    expect(mutations.flatMap((item) => item.operations).some((op) => op.type === "remove_node" && op.id === "other-editor")).toBe(false);
    expect(remote.nodes.map((item) => item.id)).toEqual(["original", "other-editor"]);
    expect(remote.title).toBe("local edit");
});

test("another local edit during save rebases over remote additions", async () => {
    useCanvasStore.getState().renameProject("canvas", "first local edit");
    onWrite = () => {
        remote.nodes.push(node("other-editor"));
        remote.revision = (remote.revision || 0) + 1;
        useCanvasStore.getState().renameProject("canvas", "second local edit");
    };
    await saveRemoteUserDataNow("canvas");
    expect(mutations).toHaveLength(2);
    expect(mutations[1].operations.some((op) => op.type === "remove_node" && op.id === "other-editor")).toBe(false);
    expect(remote.nodes.map((item) => item.id)).toEqual(["original", "other-editor"]);
    expect(remote.title).toBe("second local edit");
});

test("independent new nodes and an unfinished task survive reopening and save", async () => {
    const pending = {
        ...node("local-task"),
        type: CanvasNodeType.Video,
        metadata: {
            taskId: "original-task-id",
            taskStatus: "running" as const,
            prompt: "local prompt",
        },
    };
    useCanvasStore.getState().updateProject("canvas", { nodes: [...remote.nodes, pending] });
    await flushCanvasStorePersistence();
    remote.nodes.push({ ...node("remote-node"), position: { x: 600, y: 300 } });
    remote.revision = 2;
    resetRemoteUserDataSync();
    await initializeRemoteUserDataSession(scope);
    const reopened = await loadCanvasProjectForEditing("canvas");
    expect(reopened?.nodes.find((item) => item.id === pending.id)?.metadata?.taskId).toBe("original-task-id");
    await saveRemoteUserDataNow("canvas");
    expect(remote.nodes.map((item) => item.id).sort()).toEqual(["local-task", "original", "remote-node"]);
    expect(remote.nodes.find((item) => item.id === pending.id)?.metadata).toEqual(pending.metadata);
    expect(mutations.flatMap((item) => item.operations).some((op) => op.type === "remove_node")).toBe(false);
});
