import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { canonicalize } from "json-canonicalize";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { ImageAsset } from "@/stores/use-asset-store";
import { createCanvasEditLeaseClient } from "../src/services/canvas-edit-leases";
import { unlinkedCanvasMedia } from "../src/lib/canvas/canvas-video-recovery";
import type { changeCanvasEditLease } from "../src/services/api/user-data";

// Isolate transport/storage without leaking module mocks into other test suites.
// Sync, resource conversion, content comparison and progress use production code.
const dir = mkdtempSync(join(tmpdir(), "canvas-sync-progress-"));
const root = new URL("../src/", import.meta.url);
const stubPath = join(dir, "dependencies.ts");
const paths: Record<string, string> = {
    "json-canonicalize": import.meta.resolve("json-canonicalize"),
    nanoid: import.meta.resolve("nanoid"),
    zustand: import.meta.resolve("zustand"),
    "@/services/api/resources": join(dir, "resources.ts"),
    "@/lib/account-storage-usage": fileURLToPath(new URL("lib/account-storage-usage.ts", root)),
    "@/lib/resource-storage-key": fileURLToPath(new URL("lib/resource-storage-key.ts", root)),
    "@/services/generation-artifact-sink": fileURLToPath(new URL("services/generation-artifact-sink.ts", root)),
    "@/lib/workspace-routes": fileURLToPath(new URL("lib/workspace-routes.ts", root)),
    "@/lib/canvas/sync-recovery": fileURLToPath(new URL("lib/canvas/sync-recovery.ts", root)),
    "@/lib/canvas/canvas-sync-rebase": join(dir, "rebase.ts"),
    "@/lib/canvas/canvas-persistent-nodes": fileURLToPath(new URL("lib/canvas/canvas-persistent-nodes.ts", root)),
    "@/services/generation-task-materializer": fileURLToPath(new URL("services/generation-task-materializer.ts", root)),
    "@/lib/canvas/canvas-text-merge": fileURLToPath(new URL("lib/canvas/canvas-text-merge.ts", root)),
    "@/lib/canvas/canvas-content": join(dir, "content.ts"),
    "@/lib/media-upload-queue": join(dir, "media-upload-queue.ts"),
    "@/stores/use-sync-progress-store": join(dir, "progress.ts"),
    "@/lib/canvas/canvas-task-mutation": fileURLToPath(new URL("../src/lib/canvas/canvas-task-mutation.ts", import.meta.url)),
    "./canvas-mutation-batches": fileURLToPath(new URL("services/canvas-mutation-batches.ts", root)),
    "@/lib/canvas/canvas-batch-input-signature": fileURLToPath(new URL("lib/canvas/canvas-batch-input-signature.ts", root)),
    "./user-data-sync-media": join(dir, "media.ts"),
    "./canvas-edit-leases": stubPath,
    "@/lib/canvas/agent-canvas-patch": fileURLToPath(new URL("lib/canvas/agent-canvas-patch.ts", root)),
};
function copySource(source: string, name: string) {
    const code = readFileSync(new URL(source, root), "utf8");
    const imports = code.replace(/"(@\/[^\"]+|\.\/request|\.\/user-data-sync-media|\.\/canvas-edit-leases|\.\/canvas-mutation-batches|json-canonicalize|zustand|nanoid)"/g, (_, specifier: string) => JSON.stringify(paths[specifier] ?? stubPath));
    writeFileSync(join(dir, name), `import { fixtureWindow as window } from ${JSON.stringify(stubPath)};\n` + imports);
}
writeFileSync(
    stubPath,
    `
import { createStore } from ${JSON.stringify(import.meta.resolve("zustand/vanilla"))};
export const fixture = { remote: undefined, remoteById: new Map(), writes: [], writesById: new Map(), reads: 0, readsById: new Map(), receipts: new Map(), errors: new Map(), assetReadErrors: new Map(), assetWriteErrors: new Map(), remoteAssetsById: new Map(), assetReads: [], assetWrites: [], postHook: undefined, afterPostHook: undefined, flushes: 0, beforeFlush: undefined, readHook: undefined, flushError: undefined, setError: undefined, saveHook: undefined, scope: "sync-test-user", manualTimers: false, timers: new Map(), nextTimer: 100000, data: new Map() };
export const fixtureWindow = {
    setTimeout: (callback, delay) => { if (!fixture.manualTimers) return setTimeout(callback, delay); const id = fixture.nextTimer++; fixture.timers.set(id, { callback, delay }); return id; },
    clearTimeout: id => { if (!fixture.timers.delete(id)) clearTimeout(id); },
    addEventListener: () => {},
};
const remoteFor = id => id === "canvas" ? fixture.remoteState?.project ?? fixture.remote : fixture.remoteById.get(id);
const setRemote = (id, project) => { if (id === "canvas") { fixture.remote = project; if (fixture.remoteState) fixture.remoteState.project = project; } fixture.remoteById.set(id, project); };
// These fixtures are persisted canvases; draft behavior is covered by canvas-draft-persistence.test.ts.
export const useCanvasStore = createStore((set, get) => ({
    projects: [],
    openProject: id => get().projects.find(project => project.id === id),
    getDraftProject: () => null,
    materializeDraft: () => {},
    updateProject: (id,patch)=>set({projects:get().projects.map(project=>project.id===id?{...project,...patch}:project)}),
}));
export const useAssetStore = createStore(() => ({ assets: [] }));
export const getActiveUserScope = () => fixture.scope;
export const captureUserSession = () => ({ scope: fixture.scope, userId: fixture.scope });
export const assertCurrentUserSession = session => {
    if (session.scope !== fixture.scope) throw new Error("同步会话已切换");
};
export const recordDiagnosticEvent = event => { fixture.diagnostic = event; };
export const localForageStorageForScope = () => ({ getItem: async key => fixture.data.get(key) ?? null, setItem: async (key, value) => { await fixture.saveHook?.(key, value); if (fixture.setError) throw fixture.setError; fixture.data.set(key, value); }, removeItem: async key => { fixture.data.delete(key); } });
export const withCanvasStorePersistenceLock = (_scope, operation) => operation();
export async function flushCanvasStorePersistence() { fixture.flushes++; const hook = fixture.beforeFlush; fixture.beforeFlush = undefined; hook?.(); if (fixture.flushError) throw fixture.flushError; }
export const flushAssetStorePersistence = async () => {};
export const getGenerationAssetDefaults = () => undefined;
export const consumeFreshAsset = asset => fixture.freshAssets?.delete(asset) ?? false;
export const appQueryClient = { invalidateQueries: async () => {} };
export { awaitingCanvasUploadAsset } from ${JSON.stringify(fileURLToPath(new URL("services/canvas-asset-repair.ts", root)))};
export const repairMissingCanvasAssets = () => ({ createdAssets: 0, updatedProjects: 0 });
export const rebindInconsistentCanvasAssets = () => ({ createdAssets: 0, updatedProjects: 0, reboundNodes: 0 });
export const canvasPromptAssetMentionIds = text => [...new Set([...String(text).matchAll(/@\\[asset:([^\\]]+)\\]/g)].map(match => match[1]).filter(id => id === id.trim()))];
export class ApiError extends Error { retryable = false; constructor(message, options = {}) { super(message); Object.assign(this, options); } }
export const apiBaseURL = "/api";
const unexpected = () => { throw new Error("unexpected dependency call"); };
export const http = { get: unexpected, post: unexpected, put: unexpected, patch: unexpected, delete: unexpected };
export async function applyRemoteCanvasOperations(id, request) {
    fixture.writes.push(structuredClone(request));
    const writes = fixture.writesById.get(id) ?? [];
    writes.push(structuredClone(request)); fixture.writesById.set(id, writes);
    await fixture.postHook?.(id, request, writes.length);
    const error = fixture.errors.get(id + ":" + writes.length);
    if (error) throw error;
    const key = id + ":" + request.mutationId;
    const { editProofs, ...payload } = request;
    const digest = JSON.stringify(payload);
    const receipts = fixture.remoteState?.receipts ?? fixture.receipts;
    const receipt = receipts.get(key);
    if (receipt) {
        if (receipt.digest !== digest) throw new ApiError("mutation ID reused", { status: 409, reason: "canvas_mutation_id_reused" });
        return structuredClone(receipt.response);
    }
    // Model server transaction/receipt boundaries, not the client fence helper.
    const before = remoteFor(id);
    let project = structuredClone(before);
    const conflict = () => { throw new ApiError("field conflict", { status: 409, reason: "canvas_field_conflict" }); };
    const equal = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const getPath = (node, path) => path.split(".").reduce((value, key) => value?.[key], node);
    const putPath = (node, path, value) => { const keys = path.split("."); const last = keys.pop(); let target = node; for (const key of keys) target = target[key] ??= {}; if (value === null) delete target[last]; else target[last] = value; };
    for (const operation of request.operations) {
        if (operation.type === "create_canvas") {
            if (project || operation.id !== id) conflict();
            project = { id, revision: 0, createdAt: "2026-01-01", nodes: [], connections: [], ...operation.patch };
        } else if (operation.type === "create_node") {
            if (!project || project.nodes.some(node => node.id === operation.node.id)) conflict();
            project.nodes.push(structuredClone(operation.node));
        } else if (operation.type === "remove_node") {
            const node = project.nodes.find(node => node.id === operation.id);
            if (!node || !equal(node, operation.expected)) conflict();
            project.nodes = project.nodes.filter(node => node.id !== operation.id);
        } else if (operation.type === "create_connection") {
            if (![operation.connection.fromNodeId, operation.connection.toNodeId].every(id => project.nodes.some(node => node.id === id))) conflict();
            project.connections.push(structuredClone(operation.connection));
        } else if (operation.type === "set_field") {
            if (!equal(project[operation.field], operation.beforeValue)) conflict();
            project[operation.field] = operation.value;
        } else if (operation.type === "patch_node") {
            const node = project.nodes.find(node => node.id === operation.id);
            if (!node) conflict();
            const mergeTime = Object.hasOwn(operation.patch, "metadata.taskUpdatedAt") && !Object.hasOwn(operation.patch, "metadata.taskId") && !Object.hasOwn(operation.patch, "metadata") && typeof operation.before?.["metadata.taskId"] === "string" && operation.before["metadata.taskId"] === node.metadata?.taskId;
            for (const [path, before] of Object.entries(operation.before ?? {})) {
                if (path === "metadata.taskUpdatedAt" && mergeTime) continue;
                if (!equal(getPath(node, path), before) && !(mergeTime && path !== "metadata.taskId" && Object.hasOwn(operation.patch, path) && equal(getPath(node, path), operation.patch[path]))) conflict();
            }
            for (const [path, value] of Object.entries(operation.patch)) {
                if (mergeTime && path === "metadata.taskUpdatedAt" && Date.parse(node.metadata?.taskUpdatedAt) > Date.parse(value)) continue;
                putPath(node, path, value);
            }
        } else throw new Error("unexpected operation");
    }
    fixture.checkLeases?.(before, project, request);
    fixture.validateCanvasAssets?.(project);
    project.revision++;
    const response = { project };
    setRemote(id, project);
    receipts.set(key, { digest, response: structuredClone(response) });
    await fixture.afterPostHook?.(id, request, writes.length);
    return response;
}
export async function getRemoteCanvasProject(id) { fixture.reads++; fixture.readsById.set(id, (fixture.readsById.get(id) ?? 0) + 1); const hook = fixture.readHook; fixture.readHook = undefined; await hook?.(id); return { project: structuredClone(remoteFor(id)) }; }
export async function getCanvasSyncStatus(id) { await fixture.readHook?.(id); return { revision: remoteFor(id).revision, leases: [] }; }
export async function getRemoteAsset(id) { fixture.assetReads.push(id); if (fixture.assetReadErrors.has(id)) throw fixture.assetReadErrors.get(id); return { asset: structuredClone(fixture.remoteAssetsById.get(id)) }; }
export async function upsertRemoteAsset(asset) { fixture.assetWrites.push(structuredClone(asset)); if (fixture.beforeAssetWrite) await fixture.beforeAssetWrite(asset); if (fixture.assetWriteErrors.has(asset.id)) throw fixture.assetWriteErrors.get(asset.id); fixture.remoteAssetsById.set(asset.id, structuredClone(asset)); }
export const assetForRemoteSync = asset => asset;
export const getRemoteAssetsByIds = async ids => {
    (fixture.assetBatches ??= []).push([...ids]);
    fixture.beforeAssetBatch?.(ids);
    if (fixture.assetBatchError) throw fixture.assetBatchError;
    return { assets: ids.map(id => fixture.remoteAssetsById.get(id)).filter(Boolean) };
};
export const parseAssetRecordList = records => records;
export const changeTeamAssetStatus = unexpected, deleteRemoteAssets = unexpected, deleteRemoteCanvasProject = unexpected, getRemoteUserDataSnapshot = unexpected, listRemoteAssetsPage = unexpected;
export const getImageBlob = async key => fixture.missingBlobs?.has(key) ? null : unexpected(), getMediaBlob = getImageBlob, rebaseAssetSnapshot = unexpected, canvasNodeToAsset = unexpected;
const defaultLeases = { reset() {}, session: () => "test-session", versions: () => ({}), proofs: async () => { if (fixture.proofError) throw fixture.proofError; return []; }, acknowledged() {}, invalidate() {}, async yield() {} };
export let canvasEditLeases = defaultLeases;
export const setLeaseClient = client => { canvasEditLeases = client ?? defaultLeases; };
export const useCanvasHistoryStore = {};
`,
);
copySource("services/api/media-transfer.ts", "media-transfer.ts");
copySource("services/api/resources.ts", "resources.ts");
copySource("lib/media-upload-queue.ts", "media-upload-queue.ts");
copySource("services/user-data-sync-media.ts", "media.ts");
copySource("lib/canvas/canvas-content.ts", "content.ts");
copySource("lib/canvas/canvas-sync-rebase.ts", "rebase.ts");
copySource("stores/use-sync-progress-store.ts", "progress.ts");
copySource("services/user-data-sync.ts", "sync.ts");
const sync: typeof import("@/services/user-data-sync") = await import(join(dir, "sync.ts"));
const uploadQueue: typeof import("@/lib/media-upload-queue") = await import(join(dir, "media-upload-queue.ts"));
const { useSyncProgressStore }: typeof import("@/stores/use-sync-progress-store") = await import(join(dir, "progress.ts"));
const { fixture, useCanvasStore, useAssetStore, ApiError, setLeaseClient } = await import(stubPath);
const { canvasContentHash } = await import(join(dir, "content.ts"));
sync.installRemoteUserDataAutoSync();
// Independent module state/storage/session, sharing only the server fixture.
const peerDir = join(dir, "peer");
mkdirSync(peerDir);
for (const name of ["dependencies.ts", "media-transfer.ts", "resources.ts", "media-upload-queue.ts", "media.ts", "content.ts", "rebase.ts", "progress.ts", "sync.ts"])
    writeFileSync(join(peerDir, name), readFileSync(join(dir, name), "utf8").replaceAll(dir, peerDir));
const peerSync: typeof sync = await import(join(peerDir, "sync.ts"));
const peer = await import(join(peerDir, "dependencies.ts"));
const peerProgress: typeof import("@/stores/use-sync-progress-store") = await import(join(peerDir, "progress.ts"));
peerSync.installRemoteUserDataAutoSync();

const base = (): CanvasProject => ({
    id: "canvas",
    revision: 7,
    title: "Canvas",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    nodes: [{ id: "image", type: "image", title: "Image", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { storageKey: "resource:image", assetId: "asset", content: "/api/resources/image/file" } }] as CanvasProject["nodes"],
    connections: [],
    chatSessions: [],
    activeChatId: null,
    backgroundMode: "dots",
    showImageInfo: false,
    viewport: { x: 0, y: 0, k: 1 },
    previsScenes: [],
});
function withCdnUrl(project = base()): CanvasProject {
    return { ...project, nodes: project.nodes.map((node) => ({ ...node, metadata: { ...node.metadata, content: "https://cdn.example.com/image.png" } })) };
}
function live(): CanvasProject {
    return useCanvasStore.getState().openProject("canvas");
}
function edit(patch: Partial<CanvasProject>) {
    useCanvasStore.setState({ projects: [{ ...live(), ...patch }] });
}
const journalKey = "yingce:canvas-mutation-journal";
const journal = () => JSON.parse(fixture.data.get(journalKey) ?? "[]");

async function twoDevices() {
    sync.resetRemoteUserDataSync();
    peerSync.resetRemoteUserDataSync();
    const project = base();
    delete project.nodes[0]!.metadata!.assetId;
    project.nodes[0]!.metadata!.prompt = "场景：";
    project.remoteContentHash = await canvasContentHash(project);
    let now = 0;
    const server = { project, receipts: new Map(), lease: undefined as { sessionId: string; token: string; expires: number } | undefined, sequence: 0 };
    const change = (async (_id, proof, action) => {
        if (server.lease && server.lease.expires <= now) server.lease = undefined;
        const matches = server.lease?.sessionId === proof.sessionId && server.lease.token === proof.token;
        const LeaseError = proof.sessionId.startsWith("device-b") ? peer.ApiError : ApiError;
        if ((server.lease && !matches) || (action !== "acquire" && !matches)) throw new LeaseError("another device owns the lease", { status: 409, reason: "canvas_edit_lease_conflict" });
        if (action === "release") {
            server.lease = undefined;
            return { serverTime: new Date(now).toISOString() };
        }
        server.lease ??= { sessionId: proof.sessionId, token: `token-${++server.sequence}`, expires: now + 30000 };
        server.lease.expires = now + 30000;
        return { serverTime: new Date(now).toISOString(), token: server.lease.token, lease: { nodeId: "image", sessionId: proof.sessionId, expiresAt: new Date(now + 30000).toISOString() } };
    }) as typeof changeCanvasEditLease;
    const clients = ["device-a", "device-b"].map((device) => {
        let session = 0;
        return createCanvasEditLeaseClient({ now: () => now, scope: () => "sync-test-user", sessionId: () => `${device}-${++session}`, change });
    });
    const checkLeases = (before: CanvasProject, after: CanvasProject, request: { editProofs?: { nodeId: string; sessionId: string; token: string }[] }) => {
        const beforePrompt = before.nodes[0]?.metadata?.prompt,
            afterPrompt = after.nodes[0]?.metadata?.prompt;
        if (beforePrompt === afterPrompt) return;
        if (!server.lease || !request.editProofs?.some((proof) => proof.nodeId === "image" && proof.sessionId === server.lease?.sessionId && proof.token === server.lease.token))
            throw new ApiError("invalid proof", { status: 409, reason: "canvas_edit_lease_conflict" });
    };
    setLeaseClient(clients[0]);
    peer.setLeaseClient(clients[1]);
    for (const device of [fixture, peer.fixture]) {
        device.data.clear();
        device.remoteState = server;
        device.checkLeases = checkLeases;
        device.manualTimers = true;
        device.timers.clear();
        device.proofError = undefined;
        device.writes = [];
        device.writesById.clear();
        device.errors.clear();
        device.afterPostHook = device.postHook = device.setError = device.saveHook = undefined;
        device.flushError = device.beforeFlush = undefined;
        device.scope = "sync-test-user";
    }
    useCanvasStore.setState({ projects: [structuredClone(project)] });
    peer.useCanvasStore.setState({ projects: [structuredClone(project)] });
    await sync.initializeRemoteUserDataSession("sync-test-user");
    await peerSync.initializeRemoteUserDataSession("sync-test-user");
    const type = (index: number, suffix: string) => {
        const store = index === 0 ? useCanvasStore : peer.useCanvasStore;
        expect(clients[index]!.input("canvas", "image")).toBe(true);
        store.setState((state: { projects: CanvasProject[] }) => ({ projects: state.projects.map((item) => ({ ...item, nodes: item.nodes.map((node) => ({ ...node, metadata: { ...node.metadata, prompt: node.metadata?.prompt + suffix } })) })) }));
    };
    return {
        server,
        clients,
        type,
        time: (value: number) => {
            now = value;
        },
    };
}

test("保存暂停时另一会话能发现旧绑定和缺失节点的新视频，保存确认后不再提示重复找回", async () => {
    await twoDevices();
    const image = live().nodes[0]!;
    const video = (id: string, taskId: string) => ({ ...image, type: "video" as const, id, metadata: { taskId, storageKey: "resource:" + taskId } });
    const unchanged = video("c", "old-c");
    edit({ nodes: [image, video("a", "old-a"), unchanged] });
    await sync.saveRemoteUserDataNow("canvas");
    const results = ["new-a", "new-b", "old-c"].map((id) => ({
        id,
        projectId: "canvas",
        type: "canvas_video",
        status: "succeeded" as const,
        previewKind: "video" as const,
        previewUrl: "/api/resources/" + id + "/file",
        archivedOutputs: [{ outputIndex: 0, mediaType: "video" as const, resourceId: id }],
        prompt: id,
        attempts: 1,
        createdAt: "2026-01-01",
        updatedAt: "2026-01-01",
    }));
    const entered = deferred();
    const release = deferred();
    fixture.saveHook = async (key: string) => {
        if (key !== journalKey) return;
        entered.resolve();
        await release.promise;
    };
    edit({ nodes: [image, video("a", "new-a"), unchanged, video("b", "new-b")] });
    const saving = sync.saveRemoteUserDataNow("canvas");
    try {
        await entered.promise;
        const stale = await peerSync.loadCanvasProjectForEditing("canvas");
        expect(stale!.nodes.map((node) => node.id)).toEqual(["image", "a", "c"]);
        expect(stale!.nodes[1]!.metadata!.taskId).toBe("old-a");
        expect([...unlinkedCanvasMedia("canvas", stale!.nodes, results).keys()]).toEqual(["new-a", "new-b"]);
    } finally {
        release.resolve();
        await saving;
    }
    const fresh = await peerSync.loadCanvasProjectForEditing("canvas");
    expect(fresh!.nodes.slice(1).map((node) => node.metadata!.taskId)).toEqual(["new-a", "old-c", "new-b"]);
    expect(unlinkedCanvasMedia("canvas", fresh!.nodes, results).size).toBe(0);
    expect(peer.fixture.writes).toHaveLength(0);
});

test("两端在两秒轮询前同时输入：拒绝端保持可编辑，定时自动交接并收敛，不出现错误状态或新画布", async () => {
    const { server, clients, type } = await twoDevices();
    type(0, "甲");
    type(1, "乙");
    await expect(peerSync.saveRemoteUserDataNow("canvas")).rejects.toThrow("another device owns the lease");
    expect(peerProgress.useSyncProgressStore.getState().syncingProjects.canvas.errorKind).toBeUndefined();
    clients[1]!.status("canvas", { revision: 7, serverTime: new Date(0).toISOString(), leases: [{ nodeId: "image", sessionId: "device-a", expiresAt: new Date(30000).toISOString() }] });
    expect(clients[1]!.state("canvas", "image").blocked).toBe(false);
    type(1, "丙");
    await sync.saveRemoteUserDataNow("canvas");
    expect(server.lease).toBeUndefined();
    const retry = [...peer.fixture.timers.values()].find((timer: any) => timer.delay === 1200);
    expect(retry).toBeDefined();
    retry.callback();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await peerSync.withRemoteUserDataSyncExclusive(async () => {});
    expect(server.project.nodes[0]!.metadata!.prompt).toBe("场景：甲乙丙");
    expect(clients[1]!.pending("canvas", "image")).toBe(false);
    await sync.refreshCanvasAfterAgent("canvas", "sync");
    expect(live().nodes[0]!.metadata!.prompt).toBe("场景：甲乙丙");
    const writes = fixture.writes.length + peer.fixture.writes.length;
    await sync.saveRemoteUserDataNow("canvas");
    await peerSync.saveRemoteUserDataNow("canvas");
    await sync.refreshCanvasAfterAgent("canvas", "sync");
    await peerSync.refreshCanvasAfterAgent("canvas", "sync");
    expect(fixture.writes.length + peer.fixture.writes.length).toBe(writes);
    expect(useCanvasStore.getState().projects.map((project) => project.id)).toEqual(["canvas"]);
    expect(peer.useCanvasStore.getState().projects.map((project: CanvasProject) => project.id)).toEqual(["canvas"]);
});

test("双端持续输入期间也交出写入租约，保存途中新输入进入后续批次", async () => {
    const { server, type } = await twoDevices();
    type(0, "甲");
    type(1, "乙");
    fixture.afterPostHook = () => {
        fixture.afterPostHook = undefined;
        type(0, "新");
    };
    await sync.saveRemoteUserDataNow("canvas");
    expect(server.lease).toBeUndefined();
    await peerSync.saveRemoteUserDataNow("canvas");
    await sync.refreshCanvasAfterAgent("canvas", "sync");
    expect(live().nodes[0]!.metadata!.prompt).toBe("场景：甲新乙");
    expect(server.project.nodes[0]!.metadata!.prompt).toBe("场景：甲新乙");
});

test("已提交但响应丢失时，轮询和刷新先保留 journal，重放 receipt 不重复合入自己的输入", async () => {
    const { server, type } = await twoDevices();
    type(0, "甲");
    type(1, "乙");
    fixture.afterPostHook = () => {
        fixture.afterPostHook = undefined;
        throw new Error("response lost");
    };
    await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("response lost");
    const original = structuredClone(journal()[0].request);
    type(0, "新");
    await sync.refreshCanvasAfterAgent("canvas", "sync");
    await sync.loadCanvasProjectForEditing("canvas");
    expect(live().nodes[0]!.metadata!.prompt).toBe("场景：甲新");
    expect(journal()[0].request).toEqual(original);
    await sync.saveRemoteUserDataNow("canvas");
    expect(fixture.writes[1]).toEqual(original);
    await peerSync.saveRemoteUserDataNow("canvas");
    await sync.refreshCanvasAfterAgent("canvas", "sync");
    expect(server.project.nodes[0]!.metadata!.prompt).toBe("场景：甲新乙");
    expect(live().nodes[0]!.metadata!.prompt).toBe("场景：甲新乙");
    expect(journal()).toEqual([]);
});

test("同账号两标签页操作不同画布时，后保存的标签不会清空另一页的未确认请求", async () => {
    await twoDevices();
    const separate = peer.fixture.data;
    peer.fixture.data = fixture.data;
    try {
        fixture.afterPostHook = () => {
            fixture.afterPostHook = undefined;
            throw new Error("response lost");
        };
        edit({ title: "first" });
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("response lost");
        const original = journal();
        peer.fixture.checkLeases = undefined;
        const second = { ...base(), id: "other", revision: 0, nodes: [], title: "second" };
        peer.useCanvasStore.setState({ projects: [second] });
        await peerSync.saveRemoteUserDataNow(second.id);
        expect(peer.fixture.remoteById.get("other").title).toBe("second");
        expect(journal()).toEqual(original);
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes[1]).toEqual(original[0].request);
        expect(journal()).toEqual([]);
        const baselines = JSON.parse(fixture.data.get("yingce:canvas-confirmed-baselines")) as CanvasProject[];
        expect(baselines.map((item) => item.id).sort()).toEqual(["canvas", "other"]);
        expect(baselines.find((item) => item.id === "other")?.title).toBe("second");
    } finally {
        peer.fixture.data = separate;
        peer.fixture.remoteById.delete("other");
    }
});

test("合并缓存写入失败后另一端又输入，重建请求使用 journal 的新基线，不重复云端文字", async () => {
    const { server, type, time } = await twoDevices();
    type(0, "甲");
    type(1, "乙");
    await sync.saveRemoteUserDataNow("canvas");
    peer.fixture.flushError = new Error("cache unavailable");
    await expect(peerSync.saveRemoteUserDataNow("canvas")).rejects.toThrow("cache unavailable");
    expect(peer.useCanvasStore.getState().openProject("canvas").nodes[0].metadata.prompt).toBe("场景：甲乙");
    time(30001);
    type(0, "丙");
    await sync.saveRemoteUserDataNow("canvas");
    peer.fixture.flushError = undefined;
    await peerSync.saveRemoteUserDataNow("canvas");
    expect(server.project.nodes[0]!.metadata!.prompt).toBe("场景：甲丙乙");
});

test("新 journal 落盘但投影缓存尚未写入就刷新，后续输入先接上投影再重放", async () => {
    const { server, type, time } = await twoDevices();
    type(0, "甲");
    type(1, "乙");
    await sync.saveRemoteUserDataNow("canvas");
    peer.fixture.saveHook = (key: string, value: string) => {
        const pending = JSON.parse(value);
        if (key !== journalKey || !pending[0]?.rebaseSource) return;
        peer.fixture.data.set(key, value);
        throw new Error("browser interrupted before cache projection");
    };
    await expect(peerSync.saveRemoteUserDataNow("canvas")).rejects.toThrow("browser interrupted before cache projection");
    expect(peer.useCanvasStore.getState().openProject("canvas").nodes[0].metadata.prompt).toBe("场景：乙");
    peer.fixture.saveHook = undefined;
    peerSync.resetRemoteUserDataSync();
    await peerSync.initializeRemoteUserDataSession("sync-test-user");
    time(30001);
    type(1, "新");
    await peerSync.saveRemoteUserDataNow("canvas");
    expect(server.project.nodes[0]!.metadata!.prompt).toBe("场景：甲乙新");
    expect(JSON.parse(peer.fixture.data.get(journalKey) ?? "[]")).toEqual([]);
});
function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
function taskProject(taskId = "task-1", taskUpdatedAt = "2026-01-01T00:00:00Z", prompt = "Original prompt"): CanvasProject {
    const project = base();
    return { ...project, nodes: project.nodes.map((node) => ({ ...node, metadata: { ...node.metadata, taskId, taskUpdatedAt, prompt } })) };
}
function oldTaskEntry() {
    const baseline = taskProject();
    const prepared = { ...taskProject("task-1", "2026-01-01T00:00:01Z", "Local prompt"), title: "Local title" };
    return {
        projectId: "canvas",
        baseline,
        prepared,
        createdAt: "2026-01-01",
        request: {
            mutationId: "old-task-mutation",
            baseRevision: 7,
            operations: [
                { type: "set_field", field: "title", beforeValue: "Canvas", value: "Local title" },
                { type: "patch_node", id: "image", patch: { "metadata.taskUpdatedAt": "2026-01-01T00:00:01Z", "metadata.prompt": "Local prompt" }, before: { "metadata.taskUpdatedAt": "2026-01-01T00:00:00Z", "metadata.prompt": "Original prompt" } },
            ],
        },
    };
}
async function restoreJournal(entries: ReturnType<typeof oldTaskEntry>[], projects = entries.map((entry) => entry.prepared)) {
    sync.resetRemoteUserDataSync();
    fixture.data.set(journalKey, JSON.stringify(entries));
    useCanvasStore.setState({ projects });
    await markConfirmedFixtureSnapshots();
    await sync.initializeRemoteUserDataSession("sync-test-user");
}
async function markConfirmedFixtureSnapshots() {
    // Only snapshots identical to our server fixture are acknowledged. Pending
    // journal projections must retain their older baseline and dirty contents.
    for (const project of useCanvasStore.getState().projects) {
        const remote = project.id === "canvas" ? fixture.remote : fixture.remoteById.get(project.id);
        if (remote && (await canvasContentHash(project)) === (await canvasContentHash(remote))) {
            project.remoteContentHash = await canvasContentHash(remote);
        }
    }
}
async function reloadSession() {
    sync.resetRemoteUserDataSync();
    await markConfirmedFixtureSnapshots();
    await sync.initializeRemoteUserDataSession("sync-test-user");
}
function expectFencedRetry(original: ReturnType<typeof oldTaskEntry>["request"], replacement: typeof original) {
    expect(replacement.mutationId).not.toBe(original.mutationId);
    const expected = structuredClone(original);
    expected.mutationId = replacement.mutationId;
    Object.assign(expected.operations[1]!.before!, { "metadata.taskId": "task-1" });
    expect(replacement).toEqual(expected);
}
beforeEach(async () => {
    sync.resetRemoteUserDataSync();
    peerSync.resetRemoteUserDataSync();
    setLeaseClient();
    peer.setLeaseClient();
    fixture.remoteState = fixture.checkLeases = undefined;
    peer.fixture.remoteState = peer.fixture.checkLeases = undefined;
    fixture.proofError = undefined;
    fixture.remote = base();
    fixture.data.clear();
    fixture.remoteById.clear();
    fixture.writesById.clear();
    fixture.readsById.clear();
    fixture.receipts.clear();
    fixture.errors.clear();
    fixture.remoteAssetsById.clear();
    fixture.assetReadErrors.clear();
    fixture.missingBlobs = new Set();
    fixture.assetWriteErrors.clear();
    fixture.assetReads = [];
    fixture.assetBatches = [];
    fixture.assetBatchError = undefined;
    fixture.assetWrites = [];
    fixture.beforeAssetWrite = fixture.beforeAssetBatch = fixture.validateCanvasAssets = undefined;
    useAssetStore.setState({ assets: [] });
    fixture.scope = "sync-test-user";
    fixture.manualTimers = false;
    fixture.timers.clear();
    fixture.postHook = fixture.afterPostHook = fixture.setError = fixture.saveHook = undefined;
    fixture.writes = [];
    fixture.reads = fixture.flushes = 0;
    fixture.beforeFlush = fixture.readHook = fixture.flushError = undefined;
    useCanvasStore.setState({ projects: [base()] });
    await markConfirmedFixtureSnapshots();
    await sync.initializeRemoteUserDataSession("sync-test-user");
});
afterEach(() => {
    sync.resetRemoteUserDataSync();
    peerSync.resetRemoteUserDataSync();
});
afterAll(() => {
    if (!resolve(dir).startsWith(resolve(tmpdir()) + sep)) throw new Error("unexpected fixture directory");
    rmSync(dir, { recursive: true, force: true });
});

describe("定向保存与旧 journal 的真实同步集成", () => {
    test("切换账号后丢弃在途上传结果，排队中的文件不再发起上传", async () => {
        const queue = uploadQueue.sessionUploadQueue(uploadQueue.createConcurrencyLimiter(1));
        let release!: () => void;
        const busy = queue(() => new Promise<void>((resolve) => (release = resolve)));
        let started = false;
        const waiting = queue(async () => {
            started = true;
        });
        fixture.scope = "other-user";
        release();
        const results = await Promise.allSettled([busy, waiting]);
        expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
        expect(started).toBe(false);
    });

    test("原位生成回执较慢时不重复 PATCH 生成状态，保留邻接编辑和接单后的新输入", async () => {
        fixture.manualTimers = true;
        const original = live().nodes[0]!;
        const node = { ...original, metadata: { ...original.metadata, status: "loading" as const, serverDelivery: true, taskClientOperationId: "op", prompt: "A" } };
        edit({ nodes: [node] });
        const mutations = await sync.prepareTaskCanvasMutations("canvas", [{ nodeId: node.id, clientOperationId: "op" }]);
        const mutation = mutations.get("op")!;
        expect(mutation.operations).toMatchObject([{ type: "patch_node", patch: { "metadata.status": "loading" } }]);
        await sync.saveRemoteUserDataNow();
        expect(fixture.writes).toHaveLength(0);
        expect(fixture.reads).toBe(0);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("pending");
        edit({ title: "相邻编辑", nodes: [{ ...node, metadata: { ...node.metadata, prompt: "AB" } }] });
        await sync.saveRemoteUserDataNow();
        expect(fixture.writes).toHaveLength(1);
        expect(fixture.writes[0].operations).toEqual([{ type: "set_field", field: "title", value: "相邻编辑", beforeValue: "Canvas" }]);
        expect(live().nodes[0].metadata).toMatchObject({ status: "loading", prompt: "AB" });
        fixture.remote = { ...fixture.remote, revision: 9, nodes: [{ ...node, metadata: { ...node.metadata, taskId: "task" } }] };
        mutation.onAccepted!(9);
        mutation.onReleased!();
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(2);
        expect(fixture.writes[1].baseRevision).toBe(9);
        expect(fixture.writes[1].operations[0].patch).toEqual({ "metadata.prompt": "AB" });
        expect(fixture.remote.nodes[0].metadata).toMatchObject({ taskId: "task", prompt: "AB" });
    });

    test("新生成节点与连线一起暂缓，接单回执丢失后从云端确认，未重复创建或绑定", async () => {
        fixture.manualTimers = true;
        const node = { ...live().nodes[0]!, id: "target", metadata: { status: "loading" as const, serverDelivery: true, taskClientOperationId: "op" } };
        const connection = { id: "link", fromNodeId: "image", toNodeId: "target" };
        edit({ nodes: [...live().nodes, node], connections: [connection] });
        const mutation = (await sync.prepareTaskCanvasMutations("canvas", [{ nodeId: node.id, clientOperationId: "op" }])).get("op")!;
        expect(mutation.operations.map((item) => item.type)).toEqual(["create_node", "create_connection"]);
        fixture.remote = { ...base(), revision: 8, nodes: [...base().nodes, { ...node, metadata: { ...node.metadata, taskId: "task" } }], connections: [connection] };
        await sync.saveRemoteUserDataNow();
        expect(fixture.writes).toHaveLength(0);
        mutation.onReleased!(true);
        edit({ nodes: [live().nodes[0]!, { ...node, metadata: { ...node.metadata, status: "error", taskStage: "submission_unknown" } }] });
        await sync.saveRemoteUserDataNow();
        expect(live().nodes[1].metadata).toMatchObject({ status: "loading", taskId: "task" });
        expect(live().connections).toEqual([connection]);
        expect(fixture.writes).toHaveLength(0);
    });

    test("明确回滚时释放同一操作，允许原操作 ID 执行整画布提交", async () => {
        fixture.manualTimers = true;
        const target = { nodeId: "image", clientOperationId: "op" };
        const original = live().nodes[0]!;
        edit({ nodes: [{ ...original, metadata: { ...original.metadata, serverDelivery: true, status: "loading", taskClientOperationId: "op" } }] });
        const mutation = (await sync.prepareTaskCanvasMutations("canvas", [target])).get("op")!;
        mutation.onReleased!();
        await sync.prepareCanvasForGeneration("canvas", [target]);
        expect(fixture.writes).toHaveLength(1);
        expect(fixture.remote.nodes[0].metadata).toMatchObject({ status: "loading", taskClientOperationId: "op" });
    });

    test("新画布的创建也由首次接单接管，明确不存在时才由普通保存创建草稿", async () => {
        fixture.manualTimers = true;
        for (const confirmed of [true, false]) {
            const id = confirmed ? "accepted" : "unknown";
            const node = { ...base().nodes[0]!, metadata: { serverDelivery: true, status: "loading" as const, taskClientOperationId: id } };
            const project = { ...base(), id, revision: 0, nodes: [node] };
            useCanvasStore.setState({ projects: [project] });
            const mutation = (await sync.prepareTaskCanvasMutations(id, [{ nodeId: node.id, clientOperationId: id }])).get(id)!;
            expect(mutation.operations.map((item) => item.type)).toEqual(["create_canvas", "create_node"]);
            await sync.saveRemoteUserDataNow();
            expect(fixture.writesById.get(id)).toBeUndefined();
            if (confirmed) {
                fixture.remoteById.set(id, { ...project, revision: 1, nodes: [{ ...node, metadata: { ...node.metadata, taskId: "task" } }] });
                mutation.onAccepted!(1);
            } else {
                mutation.onReleased!(true);
                fixture.readHook = () => {
                    throw new ApiError("not found", { status: 404 });
                };
                useCanvasStore.setState({ projects: [{ ...project, nodes: [{ ...node, metadata: { ...node.metadata, status: "error", taskStage: "submission_unknown" } }] }] });
            }
            await sync.saveRemoteUserDataNow(id);
            expect(fixture.writesById.get(id)?.length ?? 0).toBe(confirmed ? 0 : 1);
            expect(fixture.remoteById.get(id).nodes[0].metadata).toMatchObject(confirmed ? { taskId: "task" } : { taskStage: "submission_unknown" });
        }
    });

    test("批量生成各自核对回执，先从云端看到绑定时该节点立即恢复可写", async () => {
        fixture.manualTimers = true;
        const first = live().nodes[0]!;
        const children = ["child-a", "child-b"].map((id) => ({ ...first, id, metadata: { serverDelivery: true, status: "loading" as const, taskClientOperationId: id, batchRootId: first.id } }));
        const root = { ...first, metadata: { ...first.metadata, isBatchRoot: true, batchChildIds: children.map((node) => node.id) } };
        edit({ nodes: [root, ...children] });
        const mutations = await sync.prepareTaskCanvasMutations(
            "canvas",
            children.map(({ id }) => ({ nodeId: id, clientOperationId: id })),
        );
        await sync.saveRemoteUserDataNow();
        expect(fixture.writes).toHaveLength(0);
        const [a, b] = children.map((node) => ({ ...node, metadata: { ...node.metadata, taskId: "task-" + node.id } }));
        fixture.remote = { ...base(), revision: 8, nodes: [root, a] };
        await sync.refreshCanvasAfterAgent("canvas", "sync");
        edit({ nodes: live().nodes.map((node) => (node.id === a.id ? { ...node, title: "已修改" } : node)) });
        await sync.saveRemoteUserDataNow();
        expect(fixture.writes).toHaveLength(1);
        expect(fixture.writes[0].operations).toMatchObject([{ type: "patch_node", id: a.id, patch: { title: "已修改" } }]);
        mutations.get(a.id)!.onAccepted!(8);
        fixture.remote = { ...fixture.remote, revision: 10, nodes: [...fixture.remote.nodes, b] };
        mutations.get(b.id)!.onAccepted!(10);
        await sync.saveRemoteUserDataNow();
        expect(fixture.writes).toHaveLength(1);
        expect(live().nodes.map((node) => node.metadata?.taskId)).toEqual([undefined, a.metadata.taskId, b.metadata.taskId]);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("done");
    });

    test("以接单时的占位内容合并后续编辑，不重复创建节点或拼接提示词", async () => {
        fixture.manualTimers = true;
        const node = { ...live().nodes[0]!, id: "target", title: "A", metadata: { status: "loading" as const, serverDelivery: true, taskClientOperationId: "op", prompt: "A" } };
        edit({ nodes: [...live().nodes, node] });
        const mutations = await sync.prepareTaskCanvasMutations("canvas", [{ nodeId: node.id, clientOperationId: "op" }]);
        const bound = { ...node, metadata: { ...node.metadata, taskId: "task" } };
        fixture.remote = { ...base(), revision: 9, nodes: [...base().nodes, bound] };
        mutations.get("op")!.onAccepted!(9);
        edit({ nodes: [live().nodes[0]!, { ...bound, title: "AB", metadata: { ...bound.metadata, prompt: "AB" } }] });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(1);
        expect(fixture.writes[0]).toMatchObject({ baseRevision: 9, operations: [{ type: "patch_node", id: "target" }] });
        expect(fixture.remote.nodes[1]).toMatchObject({ title: "AB", metadata: { taskId: "task", prompt: "AB" } });
    });

    test("提交回执丢失时仅核对原操作，恢复绑定不写入画布", async () => {
        fixture.manualTimers = true;
        const node = { ...live().nodes[0]!, id: "target", metadata: { status: "error" as const, serverDelivery: true, taskClientOperationId: "op", taskStage: "submission_unknown" } };
        edit({ nodes: [...live().nodes, node] });
        expect(await sync.recheckCanvasSubmission("canvas", node.id, "op")).toBe(false);
        fixture.remote = { ...base(), revision: 9, nodes: [...base().nodes, { ...node, metadata: { status: "loading", serverDelivery: true, taskClientOperationId: "op", taskId: "task" } }] };
        expect(await sync.recheckCanvasSubmission("canvas", node.id, "op")).toBe(true);
        expect(live().nodes[1]?.metadata).toMatchObject({ status: "loading", taskId: "task" });
        expect(live().nodes[1]?.metadata?.taskStage).toBeUndefined();
        expect(fixture.writes).toHaveLength(0);
    });

    test("本地 Blob 写入持续失败时，已绑定的成片仍提交并回读云端，同任务时间不变也检查任务归属", async () => {
        fixture.manualTimers = true;
        const video = { ...live().nodes[0]!, type: "video" as const, id: "video", metadata: { taskId: "task", status: "loading" as const } };
        edit({ nodes: [...live().nodes, video] });
        await sync.saveRemoteUserDataNow("canvas");
        fixture.setError = fixture.flushError = new DOMException("Failed to write blobs (IOError)", "UnknownError");
        edit({ nodes: [live().nodes[0]!, { ...video, metadata: { taskId: "task", status: "success", storageKey: "resource:finished", assetId: "finished-asset" } }] });
        await sync.saveRecoveredCanvasMedia("canvas", "task", "video", [{ nodeId: "video", resourceId: "finished", assetId: "finished-asset" }]);
        expect(fixture.remote.nodes[1].metadata.storageKey).toBe("resource:finished");
        expect(fixture.writes[1].operations[0].before["metadata.taskId"]).toBe("task");
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "done", localPhase: "error", cloudRevision: 9 });
        await expect(sync.saveRecoveredCanvasMedia("canvas", "other-task", "video", [{ nodeId: "video", resourceId: "finished", assetId: "finished-asset" }])).rejects.toThrow("云端尚未确认");
        expect(fixture.writes).toHaveLength(2);
    });

    test("本地日志不可写且云端回执丢失时，只用原请求重放，不重复创建视频节点", async () => {
        fixture.manualTimers = true;
        fixture.setError = new DOMException("Failed to write blobs (IOError)", "UnknownError");
        const video = { ...live().nodes[0]!, type: "video" as const, id: "video", metadata: { taskId: "task", status: "success" as const, storageKey: "resource:finished", assetId: "finished-asset" } };
        edit({ nodes: [...live().nodes, video] });
        fixture.afterPostHook = () => {
            fixture.afterPostHook = undefined;
            throw new Error("response lost");
        };
        await expect(sync.saveRecoveredCanvasMedia("canvas", "task", "video", [{ nodeId: "video", resourceId: "finished", assetId: "finished-asset" }])).rejects.toThrow("response lost");
        await sync.saveRecoveredCanvasMedia("canvas", "task", "video", [{ nodeId: "video", resourceId: "finished", assetId: "finished-asset" }]);
        expect(fixture.writes[1]).toEqual(fixture.writes[0]);
        expect(fixture.remote.revision).toBe(8);
        expect(fixture.remote.nodes).toHaveLength(2);
    });

    test("本地写入失败时同一原子请求中的普通编辑与生成任务共同提交", async () => {
        fixture.manualTimers = true;
        fixture.setError = new DOMException("Failed to write blobs (IOError)", "UnknownError");
        const video = { ...live().nodes[0]!, type: "video" as const, id: "video", metadata: { taskId: "task" } };
        edit({ title: "another edit", nodes: [...live().nodes, video] });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(1);
        expect(fixture.remote.title).toBe("another edit");
        expect(fixture.remote.nodes[1].metadata.taskId).toBe("task");
    });

    test("普通编辑回执丢失后遇到配额不足，先重放旧请求再保存图片，只确认原任务及原素材", async () => {
        fixture.manualTimers = true;
        edit({ title: "before image" });
        fixture.afterPostHook = () => {
            fixture.afterPostHook = undefined;
            throw new Error("response lost");
        };
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("response lost");
        fixture.setError = fixture.flushError = new DOMException("No space", "QuotaExceededError");
        const binding = { nodeId: "generated", resourceId: "output", assetId: "image-asset" };
        edit({ nodes: [...live().nodes, { ...live().nodes[0]!, id: binding.nodeId, metadata: { taskId: "image-task", assetId: binding.assetId, storageKey: "resource:output", status: "success" } }] });
        await sync.saveRecoveredCanvasMedia("canvas", "image-task", "image", [binding]);
        expect(fixture.writes).toHaveLength(3);
        expect(fixture.writes[1]).toEqual(fixture.writes[0]);
        expect(fixture.remote.title).toBe("before image");
        expect(fixture.remote.nodes[1].metadata.storageKey).toBe("resource:output");
        expect(fixture.remote.revision).toBe(9);
        expect(fixture.diagnostic).toMatchObject({ code: "canvas_storage_cache", message: "QuotaExceededError" });
        expect(fixture.data.has("yingce:canvas-confirmed-baselines")).toBe(false);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "done", localPhase: "error", pendingChanges: 0 });
        await expect(sync.saveRecoveredCanvasMedia("canvas", "image-task", "image", [{ ...binding, assetId: "other" }])).rejects.toThrow("云端尚未确认");
        expect(fixture.writes).toHaveLength(3);
    });

    test("有本地存储故障时手动保存普通修改仍可提交，跨批次操作必须保留检查点", async () => {
        fixture.manualTimers = true;
        fixture.setError = fixture.flushError = new DOMException("No space", "QuotaExceededError");
        edit({ title: "manual" });
        await sync.prepareCanvasForCloudAction("canvas");
        expect(fixture.remote.title).toBe("manual");
        const template = live().nodes[0]!;
        edit({ nodes: [template, ...Array.from({ length: 501 }, (_, i) => ({ ...template, id: "new-" + i }))] });
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("No space");
        expect(fixture.writes).toHaveLength(1);
    });

    test("本机写满时仍能保存绘图文档和表格到云端，校验服务端版本", async () => {
        fixture.manualTimers = true;
        fixture.setError = fixture.flushError = new DOMException("No space", "QuotaExceededError");
        const drawing = { ...live().nodes[0]!, id: "d", type: "drawing", metadata: { drawingId: "doc", drawingRevision: 2, drawingDocument: { storageKey: "resource:drawing" } } };
        const table = { ...live().nodes[0]!, id: "table", type: "batch-table", metadata: { serverDelivery: true, taskId: "t", taskClientOperationId: "operation", status: "success", taskStatus: "succeeded", batchTable: { rows: [{ id: "row" }] } } };
        const targets = [drawing, table] as CanvasProject["nodes"];
        await sync.saveCanvasNodeBindings("canvas", [...live().nodes, ...targets], targets);
        expect(fixture.remote.nodes.slice(-2)).toEqual(targets);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "done", localPhase: "error" });
    });

    test("图片任务绑定和已归档资源到达都立即同步", async () => {
        fixture.manualTimers = true;
        const image = { ...live().nodes[0]!, metadata: { taskId: "image-task" } };
        edit({ nodes: [image] });
        expect([...fixture.timers.values()].map((timer) => timer.delay)).toEqual([0]);
        await sync.saveRemoteUserDataNow("canvas");
        fixture.timers.clear();
        edit({ nodes: [{ ...image, metadata: { ...image.metadata, status: "success", storageKey: "resource:output" } }] });
        expect([...fixture.timers.values()].map((timer) => timer.delay)).toEqual([0]);
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes[1].operations[0].before["metadata.taskId"]).toBe("image-task");
    });

    test("服务器补交付没有任务时间时，轮询保留本地标题、素材和已交付状态，本机落盘异常不影响下一次保存", async () => {
        fixture.manualTimers = true;
        const image = { ...live().nodes[0]!, metadata: { taskId: "task", status: "loading" as const } };
        edit({ nodes: [image] });
        await sync.saveRemoteUserDataNow("canvas");
        fixture.remoteAssetsById.set("delivered", { id: "delivered", kind: "image", data: { storageKey: "resource:result" } });
        const delivered = {
            ...image,
            metadata: { ...image.metadata, status: "success" as const, taskStatus: "succeeded", generationEffectKeys: ["attach-node:task:image:0"], assetId: "delivered", content: "/api/resources/result/file", storageKey: "resource:result" },
        };
        fixture.remote = { ...fixture.remote, revision: 9, nodes: [delivered] };
        edit({ title: "Local title", nodes: [{ ...image, metadata: { ...image.metadata, status: "error", resourceReloadAvailable: true, errorDetails: "local write failed" } }] });
        fixture.setError = fixture.flushError = new DOMException("Quota exceeded", "QuotaExceededError");
        await sync.refreshCanvasAfterAgent("canvas", "sync");
        expect(useAssetStore.getState().assets[0]?.id).toBe("delivered");
        expect(live().nodes[0]?.metadata).toEqual(delivered.metadata);
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes[1].operations).toEqual([{ type: "set_field", field: "title", beforeValue: "Canvas", value: "Local title" }]);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "done", localPhase: "error", cloudRevision: 10 });
        edit({ nodes: [{ ...image, metadata: { ...image.metadata, status: "error", taskStatus: "running", errorDetails: "late poll" } }] });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(2);
        expect(live().nodes[0]?.metadata).toEqual(delivered.metadata);
        edit({ nodes: [{ ...image, metadata: { ...image.metadata, taskId: "next" } }] });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.remote.nodes[0].metadata).toMatchObject({ taskId: "next", status: "loading" });
    });

    test("浏览器补写旧结果遇到明确拒绝且已由服务器交付，即使配额不足也不反复提交", async () => {
        fixture.manualTimers = true;
        const image = { ...live().nodes[0]!, metadata: { taskId: "task", status: "loading" as const } };
        edit({ nodes: [image] });
        await sync.saveRemoteUserDataNow("canvas");
        const metadata = { taskId: "task", status: "success" as const, assetId: "saved", storageKey: "resource:ok", content: "/api/resources/ok/file", generationEffectKeys: ["attach-node:task:image:0"] };
        fixture.remote = { ...fixture.remote, revision: 9, nodes: [{ ...image, metadata }] };
        fixture.setError = fixture.flushError = new DOMException("No space", "QuotaExceededError");
        edit({ nodes: [{ ...image, metadata: { ...image.metadata, status: "error", errorDetails: "temporarily unavailable" } }] });
        await sync.saveRecoveredCanvasMedia("canvas", "task", "image", [{ nodeId: "image", resourceId: "ok", assetId: "saved" }]);
        await sync.saveRemoteUserDataNow("canvas");
        expect(live().nodes[0]?.metadata).toEqual(metadata);
        expect(fixture.writes).toHaveLength(2);
        expect(fixture.remote.revision).toBe(9);
    });

    test("本机配额耗尽且服务端率先交付时，旧错误被拒绝后继续提交标题", async () => {
        fixture.manualTimers = true;
        const image = { ...live().nodes[0]!, metadata: { taskId: "task", status: "loading" as const } };
        edit({ nodes: [image] });
        await sync.saveRemoteUserDataNow("canvas");
        const metadata = { taskId: "task", status: "success", assetId: "saved", storageKey: "resource:ok", content: "/api/resources/ok/file", generationEffectKeys: ["attach-node:task:image:0"] };
        fixture.remote = { ...fixture.remote, revision: 9, nodes: [{ ...image, metadata }] };
        fixture.setError = fixture.flushError = new DOMException("No space", "QuotaExceededError");
        edit({ title: "keep", nodes: [{ ...image, metadata: { ...image.metadata, status: "error" } }] });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes[2].operations).toEqual([{ type: "set_field", field: "title", beforeValue: "Canvas", value: "keep" }]);
        expect(fixture.remote.nodes[0].metadata).toEqual(metadata);
        expect(live().title).toBe("keep");
    });

    test("新任务同样处在 loading 时，旧任务迟到的失败无法污染云端，用户改名仍保存", async () => {
        fixture.manualTimers = true;
        const first = { ...live().nodes[0]!, metadata: { status: "loading" as const, taskId: "first", serverDelivery: true, taskClientOperationId: "first-op" } };
        edit({ nodes: [first] });
        await sync.saveRemoteUserDataNow("canvas");
        const next = { ...first.metadata, taskId: "second", taskClientOperationId: "second-op" };
        fixture.remote = { ...fixture.remote, revision: 9, nodes: [{ ...first, metadata: next }] };
        edit({ title: "new title", nodes: [{ ...first, metadata: { ...first.metadata, status: "error", errorDetails: "late failure" } }] });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes[1].operations[0].before).toMatchObject({ "metadata.taskId": "first", "metadata.taskClientOperationId": "first-op" });
        expect(fixture.remote.nodes[0].metadata).toEqual(next);
        expect(live().nodes[0]?.metadata).toEqual(next);
        expect(fixture.remote.title).toBe("new title");
    });

    test("其他节点缺少本地原件时，只允许提交云端确认过的生成占位节点", async () => {
        fixture.manualTimers = true;
        fixture.missingBlobs.add("image:lost");
        const template = live().nodes[0]!;
        const missing = { ...template, metadata: { storageKey: "image:lost" } };
        const video = { ...template, type: "video" as const, id: "new-video", metadata: { status: "loading" as const, serverDelivery: true, taskClientOperationId: "op" } };
        edit({ nodes: [missing, video] });
        await sync.prepareCanvasForGeneration("canvas", [{ nodeId: video.id, clientOperationId: "op" }]);
        expect(fixture.remote.nodes[1]).toEqual(video);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "pending", errorKind: "resources" });
        await expect(sync.prepareCanvasForGeneration("canvas", [{ nodeId: video.id, clientOperationId: "wrong" }])).rejects.toThrow("本地媒体不存在");
    });

    test.each(["loading", "success", "error"] as const)("接单后浏览器只回读云端任务绑定，仍可提交用户编辑和已确认失败 %s", async (result) => {
        fixture.manualTimers = true;
        const image = { ...live().nodes[0]!, metadata: { status: "loading" as const, serverDelivery: true, taskClientOperationId: "op" } };
        edit({ nodes: [image] });
        await sync.prepareCanvasForGeneration("canvas", [{ nodeId: image.id, clientOperationId: "op" }]);
        const binding = { ...image.metadata, taskId: "bound" };
        const delivery = { ...binding, status: "success", storageKey: "resource:stored", assetId: "result", content: "/api/resources/stored/file", generationEffectKeys: ["attach-node:bound:image:0"] };
        const failed = { ...binding, status: "error" as const, taskStatus: "failed" as const, errorDetails: "provider rejected" };
        fixture.remote = { ...fixture.remote, revision: 9, nodes: [{ ...image, metadata: result === "success" ? delivery : binding }] };
        edit({ title: "new title", nodes: [{ ...image, metadata: result === "error" ? failed : binding }] });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(2);
        expect(fixture.writes[1].operations.every((op: { patch?: Record<string, unknown> }) => !op.patch || !Object.hasOwn(op.patch, "metadata.taskId"))).toBe(true);
        expect(fixture.remote.title).toBe("new title");
        expect(live().nodes[0]?.metadata).toEqual(result === "success" ? delivery : result === "error" ? failed : binding);
    });

    test("旧窗口的迟到回执不能降低其他窗口已确认的画布版本", async () => {
        const newer = { ...base(), revision: 10, title: "另一窗口" };
        newer.remoteContentHash = await canvasContentHash(newer);
        const key = "yingce:canvas-confirmed-baselines";
        fixture.data.set(key, JSON.stringify([newer]));
        edit({ title: "迟到的回执" });
        await sync.saveRemoteUserDataNow("canvas");
        expect(JSON.parse(fixture.data.get(key))).toEqual([newer]);
    });

    test.each([false, true])("主缓存和基线错位时全局保存不会误删已交付的云端节点，缓存含编辑 %s", async (dirty) => {
        fixture.manualTimers = true;
        const cached = structuredClone(live());
        const video = {
            ...cached.nodes[0]!,
            id: "server-only",
            type: "video" as const,
            metadata: { status: "success" as const, taskId: "original", storageKey: "resource:delivered", assetId: "result", generationEffectKeys: ["attach-node:original:server-only:0"] },
        };
        const latest = { ...base(), revision: 8, nodes: [...base().nodes, video], remoteContentHash: "" };
        latest.remoteContentHash = await canvasContentHash(latest);
        fixture.remote = latest;
        fixture.data.set("yingce:canvas-confirmed-baselines", JSON.stringify([latest]));
        if (dirty) cached.title = "draft";
        useCanvasStore.setState({ projects: [cached] });
        await reloadSession();
        await sync.saveRemoteUserDataNow();
        expect(fixture.remote.nodes[1]).toEqual(video);
        expect(fixture.remote.title).toBe("Canvas");
        expect(fixture.writes).toHaveLength(0);
        if (dirty) expect(JSON.parse(fixture.data.get("yingce:canvas-unverified-recovery:canvas")).at(-1).project.title).toBe("draft");
    });

    test.each(["open", "auto", "poll"])("无摘要旧缓存不能覆盖云端位置、标题或复活已删除的节点（%s）", async (mode) => {
        fixture.manualTimers = true;
        const original = base();
        const cached = { ...original, nodes: [...original.nodes, { ...original.nodes[0]!, id: "removed" }] };
        useCanvasStore.setState({ projects: [cached] });
        fixture.remote = { ...base(), revision: 8, title: "新标题", nodes: [{ ...original.nodes[0]!, position: { x: 420, y: 180 } }] };
        await reloadSession();
        if (mode === "open") await sync.loadCanvasProjectForEditing("canvas");
        if (mode === "poll") await sync.refreshCanvasAfterAgent("canvas", "sync");
        await sync.saveRemoteUserDataNow();
        expect(fixture.writes).toEqual([]);
        expect(live().title).toBe("新标题");
        expect(live().nodes).toEqual(fixture.remote.nodes);
        expect(JSON.parse(fixture.data.get("yingce:canvas-unverified-recovery:canvas")).at(-1).project).toEqual(cached);
    });

    test("确认基线丢失但在线版本和摘要仍一致时，恢复离线删除", async () => {
        const cached = { ...live(), nodes: [] };
        useCanvasStore.setState({ projects: [cached] });
        await reloadSession();
        await sync.loadCanvasProjectForEditing("canvas");
        await sync.saveRemoteUserDataNow();
        expect(fixture.remote.nodes).toEqual([]);
        expect(fixture.writes[0].operations).toEqual([{ type: "remove_node", id: "image", expected: base().nodes[0] }]);
    });

    test.each([false, true])("新增节点已提交但响应丢失，刷新后只按原请求确认，是否还保有旧缓存 %s", async (haveCache) => {
        fixture.manualTimers = true;
        const cached = structuredClone(live());
        const video = { ...cached.nodes[0]!, type: "video" as const, id: "target", metadata: { status: "loading" as const, serverDelivery: true, taskClientOperationId: "op" } };
        fixture.afterPostHook = () => {
            fixture.afterPostHook = undefined;
            throw new Error("lost receipt");
        };
        edit({ nodes: [...cached.nodes, video] });
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("lost receipt");
        useCanvasStore.setState({ projects: haveCache ? [cached] : [] });
        await reloadSession();
        await sync.saveRemoteUserDataNow();
        expect(fixture.writes).toEqual([fixture.writes[0], fixture.writes[0]]);
        expect(fixture.remote.nodes[1]).toEqual(video);
        expect(live().nodes[1]).toEqual(video);
    });

    test("其他节点丢失本地文件时手动找回的原件仍按回读确认，缺文件继续显示待处理", async () => {
        fixture.manualTimers = true;
        fixture.missingBlobs.add("image:missing");
        const original = live().nodes[0]!;
        const restored = { ...original, id: "recovered", metadata: { status: "success" as const, storageKey: "resource:photo", assetId: "saved", content: "/api/resources/photo/file" } };
        edit({ nodes: [{ ...original, metadata: { storageKey: "image:missing" } }, restored] });
        await sync.saveRecoveredCanvasMedia("canvas", undefined, "image", [{ nodeId: "recovered", resourceId: "photo", assetId: "saved" }]);
        expect(fixture.remote.nodes[1]).toMatchObject(restored);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "pending", errorKind: "resources" });
    });

    test("待绑定原件保留常规自动保存，同批出现生成结果仍立即提交", () => {
        fixture.manualTimers = true;
        const delay = () => [...fixture.timers.values()].map((timer) => timer.delay);
        const upload = { ...live().nodes[0]!, id: "upload", type: "image" as const, metadata: { storageKey: "resource:upload", fileUploadId: "receipt", fileUploadBindingPending: true } };
        edit({ nodes: [...live().nodes, upload] });
        expect(delay()).toEqual([1200]);
        edit({ nodes: [...live().nodes, { ...upload, id: "result", metadata: { storageKey: "resource:result" } }] });
        expect(delay()).toEqual([0]);
    });

    test("视频首次绑定、换任务及成片落库立刻排入保存，普通编辑不推迟它也不单独加速", async () => {
        fixture.manualTimers = true;
        const delay = () => [...fixture.timers.values()].map((timer) => timer.delay);
        const submit = async () => {
            expect(delay()).toEqual([0]);
            const [id, timer] = [...fixture.timers][0]!;
            fixture.timers.delete(id);
            const posted = deferred();
            fixture.postHook = () => posted.resolve();
            timer.callback();
            await posted.promise;
            await sync.withRemoteUserDataSyncExclusive(async () => {});
        };
        edit({ title: "edited" });
        expect(delay()).toEqual([1200]);
        const video = { ...live().nodes[0]!, type: "video" as const, id: "video", metadata: { taskId: "old" } };
        edit({ nodes: [...live().nodes, video] });
        edit({ title: "one more edit" });
        await submit();
        expect(fixture.remote.nodes[1].metadata.taskId).toBe("old");
        edit({ nodes: [live().nodes[0]!, { ...video, metadata: { taskId: "new" } }] });
        await submit();
        expect(fixture.remote.nodes[1].metadata.taskId).toBe("new");
        edit({ nodes: [live().nodes[0]!, { ...video, metadata: { taskId: "new", storageKey: "resource:finished" } }] });
        await submit();
        expect(fixture.remote.nodes[1].metadata.storageKey).toBe("resource:finished");
        edit({ nodes: [live().nodes[0]!, { ...live().nodes[1]!, title: "finished" }] });
        expect(delay()).toEqual([1200]);
    });

    test("待核对原件只按原顺序同步占位，其他编辑先保存，素材和连线确认后再提交", async () => {
        fixture.manualTimers = true;
        const original = live().nodes[0]!;
        const pending = { ...original, id: "pending-upload", metadata: { originalFileName: "waiting.png", content: "/api/resources/pending/file", storageKey: "resource:pending", fileUploadId: "receipt", fileUploadBindingPending: true } };
        const queued = { ...original, id: "next-upload", metadata: { fileUpload: "queued" as const, originalFileName: "next.png" } };
        const connections = [{ id: "link", fromNodeId: original.id, toNodeId: pending.id }];
        edit({ title: "other change", nodes: [original, pending, queued], connections });
        await sync.saveRemoteUserDataNow();
        expect(fixture.remote.title).toBe("other change");
        expect(fixture.remote.nodes).toEqual([original, { ...pending, metadata: { fileUpload: "uploading", fileUploadId: "receipt", originalFileName: "waiting.png" } }, queued]);
        expect(fixture.remote.connections).toEqual([]);
        expect(live().nodes).toEqual([original, pending, queued]);
        expect(live().connections).toEqual(connections);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "pending", pendingChanges: 1 });
        await sync.saveRemoteUserDataNow();
        expect(fixture.writes).toHaveLength(1);
        expect(fixture.assetWrites).toHaveLength(0);
        const complete = { ...pending, metadata: { ...pending.metadata, assetId: "registered" } };
        edit({ nodes: [original, complete, queued] });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.remote.nodes[1].metadata.assetId).toBe("registered");
        expect(fixture.remote.nodes[1].metadata.fileUploadId).toBeUndefined();
        expect(fixture.remote.nodes[1].metadata.fileUploadBindingPending).toBeUndefined();
        expect(live().nodes[1]?.metadata?.fileUploadId).toBeUndefined();
        await sync.saveRemoteUserDataNow();
        expect(fixture.remote.nodes[2]).toEqual(queued);
        expect(fixture.remote.connections).toEqual(connections);
        expect(fixture.writes).toHaveLength(2);
    });

    test("两张图片只有本地引用时先保存同一画布的视频任务，保留旧图及新图连线，补齐后只提交余下修改", async () => {
        fixture.manualTimers = true;
        const images = ["lost-1", "lost-2"].map((id) => ({ id, kind: "image", title: id, data: { storageKey: "image:" + id }, metadata: { canvasId: "canvas" } }));
        for (const asset of images) {
            fixture.missingBlobs.add(asset.data.storageKey);
            fixture.assetReadErrors.set(asset.id, new ApiError("not found", { status: 404 }));
        }
        useAssetStore.setState({ assets: images });
        const imageNodes = images.map((asset, i) => ({ ...live().nodes[0]!, id: i ? "new-image" : "image", title: asset.title, metadata: { assetId: asset.id, storageKey: asset.data.storageKey } }));
        const videos = ["first", "second"].map((id) => ({ ...live().nodes[0]!, type: "video" as const, id, metadata: { taskId: "task-" + id } }));
        const connections = [{ id: "link", fromNodeId: "new-image", toNodeId: videos[0]!.id }];
        edit({ nodes: [...imageNodes, ...videos], connections });
        fixture.timers.clear();
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("本地媒体不存在");
        expect(fixture.remote.nodes).toEqual([...base().nodes, ...videos]);
        expect(fixture.remote.connections).toEqual([]);
        expect(fixture.writes).toHaveLength(1);
        expect(JSON.stringify(fixture.writes)).not.toContain("lost-");
        expect(fixture.assetWrites).toHaveLength(0);
        expect(journal()).toEqual([]);
        expect(live().nodes).toEqual([...imageNodes, ...videos]);
        expect(live().connections).toEqual(connections);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "pending", errorKind: "resources", cloudRevision: 8, pendingChanges: 1 });
        expect(fixture.timers.size).toBe(0);
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("本地媒体不存在");
        expect(fixture.writes).toHaveLength(1);
        expect(fixture.timers.size).toBe(0);
        sync.resetRemoteUserDataSync();
        await sync.initializeRemoteUserDataSession("sync-test-user");
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("本地媒体不存在");
        expect(fixture.writes).toHaveLength(1);
        const ready = images.map((asset) => ({ ...asset, data: { storageKey: "resource:" + asset.id } }));
        useAssetStore.setState({ assets: ready });
        edit({ nodes: live().nodes.map((node) => (node.metadata?.assetId ? { ...node, metadata: { ...node.metadata, storageKey: "resource:" + node.metadata.assetId } } : node)) });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.assetWrites).toHaveLength(2);
        expect(fixture.remote.connections).toEqual(connections);
        expect(fixture.remote.nodes).toHaveLength(4);
        expect(fixture.writes).toHaveLength(2);
        expect(fixture.remote.nodes[0].metadata.assetId).toBe("lost-1");
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "done", cloudRevision: 9, pendingChanges: 0 });
    });

    test("未登记素材的本地文件缺失时也不丢掉其他节点的修改，缺失本身不生成空请求", async () => {
        fixture.manualTimers = true;
        fixture.missingBlobs.add("image:absent");
        const node = { ...live().nodes[0]!, metadata: { storageKey: "image:absent" } };
        edit({ nodes: [node] });
        fixture.timers.clear();
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("本地媒体不存在");
        expect(fixture.writes).toEqual([]);
        expect(fixture.timers.size).toBe(0);
        edit({ title: "Keep me" });
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("本地媒体不存在");
        expect(live().nodes).toEqual([node]);
        expect(fixture.remote.title).toBe("Keep me");
        expect(fixture.remote.nodes).toEqual(base().nodes);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.message).toContain("Image");
    });

    test("同批两条视频完成时，首条的保存回执不会把第二条的成片退回加载中", async () => {
        fixture.manualTimers = true;
        const timestamp = "2026-01-01T00:00:01Z";
        const first: CanvasProject["nodes"][number] = { ...live().nodes[0]!, type: "video", id: "first", metadata: { taskId: "first-task", status: "success", storageKey: "resource:first" } };
        const second: CanvasProject["nodes"][number] = { ...first, id: "second", metadata: { taskId: "second-task", status: "loading", taskStatus: "succeeded", taskUpdatedAt: timestamp } };
        edit({ nodes: [...base().nodes, first, second] });
        const completed: CanvasProject["nodes"][number] = {
            ...second,
            metadata: { taskId: "second-task", status: "success", taskStatus: "succeeded", assetId: "second-asset", storageKey: "resource:second", content: "/api/resources/second/file" },
        };
        fixture.afterPostHook = () => {
            fixture.afterPostHook = undefined;
            edit({ nodes: [...base().nodes, first, completed] });
        };
        await sync.saveRemoteUserDataNow("canvas");
        expect(live().nodes[2]).toMatchObject(completed);
        expect(fixture.remote.nodes[2]).toMatchObject(completed);
        expect(fixture.writes).toHaveLength(2);
    });

    test("云端旧节点本身只有失效的本地引用，找回新片时仍能保存且不覆盖旧节点", async () => {
        fixture.manualTimers = true;
        const storageKey = "generation-video:scope:missing";
        fixture.missingBlobs.add(storageKey);
        const broken = { ...live().nodes[0]!, type: "video" as const, id: "old", metadata: { storageKey, content: "blob:gone" } };
        fixture.remote = { ...base(), nodes: [broken, ...base().nodes] };
        edit({ nodes: structuredClone(fixture.remote.nodes) });
        await reloadSession();
        const recovered = { ...broken, id: "recovered", metadata: { storageKey: "resource:real", content: "/api/resources/real/file" } };
        edit({ nodes: [...live().nodes, recovered] });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.remote.nodes).toEqual([broken, ...base().nodes, recovered]);
        expect(fixture.writes[0].operations).toEqual([{ type: "create_node", node: recovered }]);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "done", pendingChanges: 0 });
    });

    test("缺图时在首批保存途中完成的视频也自动提交，不因缺图循环重试", async () => {
        fixture.manualTimers = true;
        fixture.missingBlobs.add("image:absent");
        const missing = { ...live().nodes[0]!, metadata: { storageKey: "image:absent" } };
        const video = { ...missing, type: "video" as const, id: "new-video", metadata: { taskId: "new-task" } };
        edit({ nodes: [missing, video] });
        fixture.timers.clear();
        const completed = { ...video, metadata: { taskId: "new-task", storageKey: "resource:finished", content: "/api/resources/finished/file" } };
        fixture.afterPostHook = () => {
            fixture.afterPostHook = undefined;
            edit({ nodes: [missing, completed] });
        };
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("本地媒体不存在");
        expect(fixture.timers.size).toBe(1);
        const [id, timer] = [...fixture.timers][0]!;
        fixture.timers.delete(id);
        const started = deferred();
        fixture.postHook = () => started.resolve();
        timer.callback();
        await started.promise;
        await sync.withRemoteUserDataSyncExclusive(async () => {});
        expect(fixture.remote.nodes).toEqual([...base().nodes, completed]);
        expect(fixture.writes).toHaveLength(2);
        expect(fixture.timers.size).toBe(0);
        expect(live().nodes).toContainEqual(missing);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "pending", errorKind: "resources" });
    });

    test.each([false, true])("移除草稿里的缺失节点后恢复云端确认状态，不把孤立素材标为已上传（登记素材：%s）", async (registered) => {
        fixture.manualTimers = true;
        const asset = { id: "missing", kind: "image", title: "lost", data: { storageKey: "image:absent" }, metadata: { canvasId: "canvas", nodeId: "lost" } };
        const missing = { ...live().nodes[0]!, id: "lost", metadata: { storageKey: asset.data.storageKey, ...(registered ? { assetId: asset.id } : {}) } };
        fixture.missingBlobs.add(asset.data.storageKey);
        if (registered) {
            fixture.assetReadErrors.set(asset.id, new ApiError("not found", { status: 404 }));
            useAssetStore.setState({ assets: [asset] });
        }
        edit({ nodes: [...live().nodes, missing] });
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("本地媒体不存在");
        edit({ nodes: base().nodes });
        await sync.prepareCanvasForCloudAction("canvas");
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "done", pendingChanges: 0, errorKind: undefined, cloudRevision: 7 });
        expect(fixture.writes).toEqual([]);
        if (registered) await expect(sync.saveRemoteAssetNow(asset.id)).rejects.toThrow("本地媒体不存在");
    });

    test("可保存部分发生版本冲突时重新对齐，不能让缺图重新卡住视频或在重放后删除本地节点", async () => {
        fixture.manualTimers = true;
        fixture.missingBlobs.add("image:absent");
        const missing = { ...live().nodes[0]!, id: "new-image", metadata: { storageKey: "image:absent" } };
        const video = { ...live().nodes[0]!, type: "video" as const, id: "video", metadata: { taskId: "save-me" } };
        edit({ nodes: [...live().nodes, missing, video] });
        fixture.remote.title = "Edited elsewhere";
        fixture.errors.set("canvas:1", new ApiError("conflict", { status: 409, reason: "canvas_field_conflict" }));
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("本地媒体不存在");
        expect(fixture.remote.nodes).toEqual([...base().nodes, video]);
        expect(live().nodes).toEqual(expect.arrayContaining([missing, video]));
        expect(live().title).toBe("Edited elsewhere");
        expect(journal()).toEqual([]);
        expect(fixture.writes).toHaveLength(2);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.errorKind).toBe("resources");
    });

    test("随机新素材只在首次写入跳过预查，回执不确定时仍先读远端", async () => {
        fixture.manualTimers = true;
        const asset = { id: "new-upload", kind: "text", title: "Note", data: { content: "raw" }, metadata: {}, createdAt: "2026-01-01", updatedAt: "2026-01-01" };
        fixture.freshAssets = new WeakSet([asset]);
        useAssetStore.setState({ assets: [asset] });
        fixture.assetWriteErrors.set(asset.id, new ApiError("network", { status: 503 }));
        await expect(sync.saveRemoteAssetNow(asset.id)).rejects.toThrow("network");
        expect(fixture.assetReads).toEqual([]);
        fixture.assetWriteErrors.clear();
        fixture.assetReadErrors.set(asset.id, new ApiError("not found", { status: 404 }));
        await sync.saveRemoteAssetNow(asset.id);
        expect(fixture.assetBatches).toEqual([[asset.id]]);
        expect(fixture.assetReads).toEqual([]);
        expect(fixture.remoteAssetsById.get(asset.id)).toMatchObject(asset);
    });

    test.each([true, false])("上传中关页，素材缓存不能作为服务端回执（服务端已有素材 %s）", async (exists) => {
        fixture.manualTimers = true;
        const asset: ImageAsset = {
            id: "receipt",
            kind: "image",
            title: "Uploaded",
            coverUrl: "",
            tags: [],
            metadata: { source: "canvas-upload", canvasId: "canvas", nodeId: "pending", resourceKey: "resource:receipt" },
            data: { storageKey: "resource:receipt", dataUrl: "/api/resources/receipt/file", width: 400, height: 300, mimeType: "image/png", bytes: 512 },
            createdAt: "2026-01-01",
            updatedAt: "2026-01-01",
        };
        const pending = { ...live().nodes[0]!, id: "pending", metadata: { content: asset.data.dataUrl, storageKey: asset.data.storageKey, fileUploadId: "receipt", fileUploadBindingPending: true } };
        edit({ nodes: [...live().nodes, pending] });
        useAssetStore.setState({ assets: [asset] });
        if (exists) fixture.remoteAssetsById.set(asset.id, asset);
        else fixture.assetReadErrors.set(asset.id, new ApiError("not found", { status: 404 }));
        await reloadSession();
        await sync.saveRemoteAssetNow(asset.id);
        expect(fixture.assetBatches).toContainEqual([asset.id]);
        expect(fixture.assetReads).toEqual([]);
        expect(fixture.assetWrites).toHaveLength(exists ? 0 : 1);
        expect(fixture.remoteAssetsById.get(asset.id)).toMatchObject(asset);
    });

    test("回读素材字段重排时不重复登记，用户修改仍需提交", async () => {
        fixture.manualTimers = true;
        const asset: ImageAsset = {
            id: "sorted",
            kind: "image",
            title: "原图",
            coverUrl: "",
            tags: [],
            metadata: { source: "canvas-upload", canvasId: "canvas", nodeId: "pending", resourceKey: "resource:sorted" },
            data: { storageKey: "resource:sorted", dataUrl: "/api/resources/sorted/file", width: 400, height: 300, mimeType: "image/png", bytes: 512 },
            createdAt: "2026-01-01",
            updatedAt: "2026-01-01",
        };
        fixture.remoteAssetsById.set(asset.id, JSON.parse(canonicalize(asset)));
        await sync.loadAssetsForUse([asset.id], { refresh: true });
        useAssetStore.setState({ assets: [asset] });
        await sync.saveRemoteAssetNow(asset.id);
        expect(fixture.assetWrites).toHaveLength(0);
        useAssetStore.setState({ assets: [{ ...asset, title: "修改名称" }] });
        await sync.saveRemoteAssetNow(asset.id);
        expect(fixture.assetWrites).toEqual([{ ...asset, title: "修改名称" }]);
    });

    test("恢复未确认素材先合并查询，查询失败不登记，恢复后只写入缺失项", async () => {
        fixture.manualTimers = true;
        const assets = Array.from({ length: 5 }, (_, i) => ({ id: "recover-" + i, kind: "text", title: "Note", data: { content: "raw" }, metadata: {}, createdAt: "2026-01-01", updatedAt: "2026-01-01" }));
        useAssetStore.setState({ assets });
        fixture.remoteAssetsById.set(assets[0]!.id, assets[0]);
        fixture.assetBatchError = new ApiError("batch offline", { status: 503, retryable: true });
        await expect(sync.saveRemoteUserDataNow([])).rejects.toThrow("batch offline");
        expect(fixture.assetWrites).toHaveLength(0);
        fixture.assetBatchError = undefined;
        await sync.saveRemoteUserDataNow([]);
        const ids = assets.map(({ id }) => id);
        expect(fixture.assetBatches).toEqual([ids, ids]);
        expect(fixture.assetReads).toHaveLength(0);
        expect(fixture.assetWrites.map((asset: { id: string }) => asset.id).sort()).toEqual(ids.slice(1));
    });

    test("多批素材中途查询失败只暂停该批，已核对和后续批次仍能保存", async () => {
        fixture.manualTimers = true;
        const assets = Array.from({ length: 201 }, (_, i) => ({ id: "recover-" + i, kind: "text", title: "Note", data: { content: "raw" }, metadata: {}, createdAt: "2026-01-01", updatedAt: "2026-01-01" }));
        useAssetStore.setState({ assets });
        for (const asset of assets.slice(1, -1)) fixture.remoteAssetsById.set(asset.id, asset);
        fixture.beforeAssetBatch = (ids: string[]) => {
            if (ids.includes("recover-100")) throw new ApiError("batch offline", { status: 503, retryable: true });
        };
        await expect(sync.saveRemoteUserDataNow([])).rejects.toThrow("batch offline");
        expect(fixture.assetWrites.map((asset: { id: string }) => asset.id).sort()).toEqual(["recover-0", "recover-200"]);
        fixture.beforeAssetBatch = undefined;
        await sync.saveRemoteUserDataNow([]);
        expect(fixture.assetBatches).toHaveLength(4);
        expect(fixture.assetBatches[3]).toEqual(assets.slice(100, 200).map((asset) => asset.id));
        expect(fixture.assetWrites).toHaveLength(2);
    });

    test("导入在首次登记素材时中断，重开后先确认新建素材，再提交唯一一份画布", async () => {
        fixture.manualTimers = true;
        const project = { ...base(), id: "new-import", revision: 0 };
        const asset: ImageAsset = {
            id: "asset",
            kind: "image",
            title: "Imported",
            coverUrl: "",
            tags: [],
            metadata: { canvasId: project.id, nodeId: "image", source: "canvas-upload" },
            data: { storageKey: "resource:image", dataUrl: "/api/resources/image/file", width: 100, height: 100, bytes: 100, mimeType: "image/png" },
            createdAt: "2026-01-01",
            updatedAt: "2026-01-01",
        };
        useCanvasStore.setState({ projects: [project] });
        useAssetStore.setState({ assets: [asset] });
        fixture.assetReadErrors.set(asset.id, new ApiError("not found", { status: 404 }));
        fixture.assetWriteErrors.set(asset.id, new ApiError("unavailable", { status: 503, retryable: true }));
        await expect(sync.saveRemoteUserDataNow(project.id)).rejects.toThrow("unavailable");
        expect(fixture.writesById.has(project.id)).toBe(false);
        expect(fixture.data.has(journalKey)).toBe(false);

        fixture.assetWriteErrors.clear();
        const confirmedAtSend: boolean[] = [];
        fixture.postHook = async () => confirmedAtSend.push(fixture.remoteAssetsById.has(asset.id));
        await reloadSession();
        const retry = [...fixture.timers.values()].find((timer: any) => timer.delay === 1200);
        expect(retry).toBeDefined();
        retry.callback();
        await new Promise((resolve) => setTimeout(resolve, 0));
        await sync.withRemoteUserDataSyncExclusive(async () => {});
        expect(confirmedAtSend).toEqual([true]);
        expect(fixture.remoteById.get(project.id).nodes[0].metadata.assetId).toBe(asset.id);
        expect(fixture.writesById.get(project.id)).toHaveLength(1);
    });

    test("素材上传失败只暂停引用它的画布，其他画布仍保存完成", async () => {
        fixture.manualTimers = true;
        const asset = { id: "asset", kind: "text", title: "Asset", data: { content: "Original" }, metadata: {}, createdAt: "2026-01-01", updatedAt: "2026-01-01" };
        fixture.remoteAssetsById.set(asset.id, asset);
        useAssetStore.setState({ assets: [asset] });
        const b = { ...base(), id: "canvas-b", nodes: [], title: "B" };
        fixture.remoteById.set(b.id, structuredClone(b));
        useCanvasStore.setState({ projects: [base(), b] });
        await reloadSession();
        useAssetStore.setState({ assets: [{ ...asset, title: "Edited asset" }] });
        useCanvasStore.setState({
            projects: [
                { ...base(), title: "A edit" },
                { ...b, title: "B edit" },
            ],
        });
        fixture.assetWriteErrors.set(asset.id, new ApiError("upload unavailable", { status: 503, retryable: true }));
        await expect(sync.saveRemoteUserDataNow()).rejects.toThrow("upload unavailable");
        expect(fixture.remoteById.get(b.id).title).toBe("B edit");
        expect(fixture.writesById.has("canvas")).toBe(false);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("pending");
        expect(useSyncProgressStore.getState().syncingProjects[b.id].phase).toBe("done");
        fixture.assetWriteErrors.clear();
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.remote.title).toBe("A edit");
    });

    test("素材写入期间更换的图片，在新素材入库后随下一批画布操作提交", async () => {
        fixture.manualTimers = true;
        const original: ImageAsset = {
            id: "asset",
            kind: "image",
            title: "Original image",
            coverUrl: "",
            tags: [],
            data: { storageKey: "resource:image", dataUrl: "/api/resources/image/file", width: 100, height: 100, bytes: 100, mimeType: "image/png" },
            createdAt: "2026-01-01",
            updatedAt: "2026-01-01",
        };
        const replacement: ImageAsset = {
            ...original,
            id: "replacement-asset",
            title: "Replacement image",
            data: { ...original.data, storageKey: "resource:replacement", dataUrl: "/api/resources/replacement/file" },
        };
        fixture.remoteAssetsById.set(original.id, original);
        fixture.assetReadErrors.set(replacement.id, new ApiError("asset not found", { status: 404 }));
        useAssetStore.setState({ assets: [original] });
        await reloadSession();

        const started = deferred();
        const release = deferred();
        const events: string[] = [];
        fixture.beforeAssetWrite = async (asset: ImageAsset) => {
            if (asset.id === original.id) {
                started.resolve();
                await release.promise;
            }
            events.push(`asset:${asset.id}`);
        };
        fixture.validateCanvasAssets = (project: CanvasProject) => {
            const media = project.nodes[0]!.metadata!;
            events.push(`canvas:${media.assetId}`);
            if (fixture.remoteAssetsById.get(media.assetId)?.data.storageKey !== media.storageKey) {
                throw new ApiError("画布媒体尚未进入素材库，正在重新对齐", { status: 400, reason: "canvas_media_assets_pending" });
            }
        };

        const edited = { ...original, title: "Edited image" };
        useAssetStore.setState({ assets: [edited] });
        edit({ title: "Edited canvas" });
        const saving = sync.saveRemoteUserDataNow("canvas");
        try {
            await Promise.race([
                started.promise,
                saving.then(() => {
                    throw new Error("画布保存未等待素材写入");
                }),
            ]);
            useAssetStore.setState({ assets: [edited, replacement] });
            const node = live().nodes[0]!;
            edit({ nodes: [{ ...node, metadata: { ...node.metadata, assetId: replacement.id, storageKey: replacement.data.storageKey, content: replacement.data.dataUrl } }] });
        } finally {
            release.resolve();
        }
        await saving;

        expect(events).toEqual(["asset:asset", "canvas:asset", "asset:replacement-asset", "canvas:replacement-asset"]);
        expect(fixture.remote).toMatchObject({ title: "Edited canvas", nodes: [{ metadata: { assetId: replacement.id, storageKey: replacement.data.storageKey } }] });
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("done");
    });

    test("旧请求回执丢失后新增素材上传失败，仍按原请求确认旧版本并保留后续草稿", async () => {
        fixture.manualTimers = true;
        edit({ title: "Confirmed title" });
        fixture.afterPostHook = () => {
            throw new ApiError("response lost", { status: 503, retryable: true });
        };
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("response lost");
        fixture.afterPostHook = undefined;
        const original = journal()[0].request;
        const asset = { id: "later", kind: "text", title: "Later asset", data: { content: "Later" } };
        fixture.assetReadErrors.set(asset.id, new ApiError("not found", { status: 404 }));
        fixture.assetWriteErrors.set(asset.id, new ApiError("upload unavailable", { status: 503, retryable: true }));
        useAssetStore.setState({ assets: [asset] });
        const node = live().nodes[0]!;
        edit({ nodes: [{ ...node, metadata: { ...node.metadata, assetId: asset.id } }] });
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("upload unavailable");
        expect(fixture.writes[1]).toEqual(original);
        expect(journal()).toEqual([]);
        expect(fixture.remote.revision).toBe(8);
        expect(fixture.remote.nodes[0].metadata.assetId).toBe("asset");
        expect(live().nodes[0]?.metadata?.assetId).toBe(asset.id);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("pending");
        fixture.assetWriteErrors.clear();
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.remote.nodes[0].metadata.assetId).toBe(asset.id);
        expect(fixture.remote.revision).toBe(9);
    });

    test("旧素材同 ID 的新本地文件缺失时，仍能确认已经送达的部分保存请求", async () => {
        fixture.manualTimers = true;
        const asset = { id: "asset", kind: "image", title: "changed", data: { storageKey: "image:absent" } };
        fixture.assetReadErrors.set(asset.id, new ApiError("not found", { status: 404 }));
        fixture.missingBlobs.add(asset.data.storageKey);
        useAssetStore.setState({ assets: [asset] });
        const missing = { ...live().nodes[0]!, metadata: { assetId: asset.id, storageKey: asset.data.storageKey } };
        const video = { ...live().nodes[0]!, type: "video" as const, id: "saved-video", metadata: { taskId: "saved-task" } };
        edit({ nodes: [missing, video] });
        fixture.afterPostHook = () => {
            throw new ApiError("response lost", { status: 503, retryable: true });
        };
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("response lost");
        fixture.afterPostHook = undefined;
        const original = journal()[0].request;
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("本地媒体不存在");
        expect(fixture.writes[1]).toEqual(original);
        expect(journal()).toEqual([]);
        expect(fixture.remote.nodes).toEqual([...base().nodes, video]);
        expect(live().nodes).toEqual(expect.arrayContaining([missing, video]));
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "pending", errorKind: "resources", cloudRevision: 8 });
    });

    test("素材版本冲突自动备份并采用云端素材，不再永久阻止画布保存", async () => {
        fixture.manualTimers = true;
        const asset = { id: "asset", kind: "text", title: "Original", data: { content: "Original" }, metadata: {}, createdAt: "2026-01-01", updatedAt: "2026-01-01" };
        useAssetStore.setState({ assets: [asset] });
        fixture.remoteAssetsById.set(asset.id, { ...asset, title: "Cloud title", updatedAt: "2026-01-02" });
        await reloadSession();
        useAssetStore.setState({ assets: [{ ...asset, title: "Local title" }] });
        edit({ title: "Canvas edit" });
        await sync.saveRemoteUserDataNow("canvas");
        expect(useAssetStore.getState().assets[0].title).toBe("Cloud title");
        expect(fixture.remote.title).toBe("Canvas edit");
        expect([...fixture.data.keys()].some((key) => key.startsWith("yingce:canvas-recovery:asset:asset:"))).toBe(true);
    });

    test("本地保存失败时 Agent 不用旧云端画布冒充当前编辑，保存预检如实失败", async () => {
        fixture.manualTimers = true;
        edit({ title: "Local unsaved" });
        fixture.setError = new Error("IndexedDB unavailable");
        await expect(sync.prepareCanvasForCloudAction("canvas")).rejects.toThrow("IndexedDB unavailable");
        expect(live().title).toBe("Local unsaved");
        expect(fixture.writes).toHaveLength(0);
        expect(fixture.reads).toBe(0);
    });

    test("请求 ID 已被另一份内容占用时按 journal 基线重建新请求，不永久卡在重放", async () => {
        fixture.manualTimers = true;
        edit({ title: "Reused id edit" });
        fixture.errors.set("canvas:1", new ApiError("mutation ID reused", { status: 409, reason: "canvas_mutation_id_reused" }));
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(2);
        expect(fixture.writes[1].mutationId).not.toBe(fixture.writes[0].mutationId);
        expect(fixture.remote.title).toBe("Reused id edit");
        expect(live().title).toBe("Reused id edit");
        expect(journal()).toEqual([]);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "done", errorKind: undefined });
    });

    test("瞬时并发写入按原 mutationId 原样重放，不重建基线也不标记冲突", async () => {
        fixture.manualTimers = true;
        edit({ title: "Concurrent write edit" });
        fixture.errors.set("canvas:1", new ApiError("画布正在更新，将自动重放原请求", { status: 409, reason: "canvas_concurrent_write" }));
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(2);
        expect(fixture.writes[1]).toEqual(fixture.writes[0]);
        expect(fixture.remote.title).toBe("Concurrent write edit");
        expect(journal()).toEqual([]);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "done", errorKind: undefined });
    });

    test("持续并发写入超过重放次数后保留原请求等待后台重试，标记为瞬时而非冲突", async () => {
        fixture.manualTimers = true;
        edit({ title: "Busy canvas edit" });
        for (let write = 1; write <= 4; write++) fixture.errors.set(`canvas:${write}`, new ApiError("busy", { status: 409, reason: "canvas_concurrent_write" }));
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("busy");
        expect(fixture.writes).toHaveLength(4);
        expect(new Set(fixture.writes.map((write) => write.mutationId)).size).toBe(1);
        expect(journal()).toHaveLength(1);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "pending", errorKind: "network" });
    });

    test.each([{ status: 400 }, { status: 422 }])("未识别的拒绝保留当前编辑和原请求，不伪报成功：%j", async (options) => {
        fixture.manualTimers = true;
        edit({ title: "Rejected local edit" });
        fixture.errors.set("canvas:1", new ApiError("rejected", options));
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("rejected");
        expect(live().title).toBe("Rejected local edit");
        expect(journal()).toHaveLength(1);
        expect(fixture.writes).toHaveLength(1);
    });

    test("旧账号读取卡住时新账号不等待旧队列，晚响应不能覆盖新编辑", async () => {
        fixture.manualTimers = true;
        const entered = deferred();
        const release = deferred();
        fixture.readHook = async () => {
            entered.resolve();
            await release.promise;
        };
        const loading = sync.loadCanvasProjectForEditing("canvas").catch((error: unknown) => error);
        await entered.promise;
        sync.resetRemoteUserDataSync();
        fixture.scope = "new-account";
        await sync.withRemoteUserDataSyncExclusive(async () => {
            edit({ title: "New account edit" });
        });
        expect(live().title).toBe("New account edit");
        release.resolve();
        expect(await loading).toBeInstanceOf(Error);
        expect(live().title).toBe("New account edit");
    });

    test("同一画布重复保存只提交一个事务，不重复堆积请求", async () => {
        fixture.manualTimers = true;
        edit({ title: "Single flight" });
        const entered = deferred();
        const release = deferred();
        fixture.postHook = async () => {
            entered.resolve();
            await release.promise;
        };
        const first = sync.saveRemoteUserDataNow("canvas");
        await entered.promise;
        const second = sync.saveRemoteUserDataNow("canvas");
        release.resolve();
        await Promise.all([first, second]);
        expect(fixture.writes).toHaveLength(1);
        expect(fixture.remote.title).toBe("Single flight");
    });

    test("画布写入明确返回已删除后停止后台重放，草稿和未提交请求仍保留", async () => {
        fixture.manualTimers = true;
        edit({ title: "离线草稿" });
        fixture.errors.set("canvas:1", new ApiError("画布不存在或已删除", { status: 404, reason: "not_found" }));
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("已删除");
        const pending = journal();
        expect(pending).toHaveLength(1);
        await sync.saveRemoteUserDataNow();
        edit({ title: "继续保留的草稿" });
        await sync.saveRemoteUserDataNow();
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("已删除");
        expect(fixture.writes).toHaveLength(1);
        expect(journal()).toEqual(pending);
        expect(live().title).toBe("继续保留的草稿");
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "error", errorKind: "conflict", pendingChanges: 1 });
    });

    test("操作已提交但回读发现画布被删除时不再重放，仍保留草稿", async () => {
        fixture.manualTimers = true;
        edit({ title: "保留草稿" });
        fixture.afterPostHook = () => {
            fixture.remote.serverRewritten = true;
        };
        fixture.readHook = () => {
            throw new ApiError("画布已删除", { status: 404, reason: "not_found" });
        };
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("已删除");
        await sync.saveRemoteUserDataNow();
        expect(fixture.writes).toHaveLength(1);
        expect(fixture.reads).toBe(1);
        expect(live().title).toBe("保留草稿");
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "error", errorKind: "conflict", pendingChanges: 1 });
    });

    test.each(["not_found", "proxy_not_found"])("协作刷新只有明确的画布删除响应才阻止后续保存 %s", async (reason) => {
        fixture.manualTimers = true;
        fixture.readHook = () => {
            throw new ApiError("读取失败", { status: 404, reason });
        };
        await expect(sync.refreshCanvasAfterAgent("canvas", "sync")).rejects.toThrow("读取失败");
        edit({ title: "轮询后的本地修改" });
        await sync.saveRemoteUserDataNow();
        expect(fixture.writes).toHaveLength(reason === "not_found" ? 0 : 1);
        expect(live().title).toBe("轮询后的本地修改");
    });

    test.each([true, false])("协作状态接口发现画布已删除，忽略已经取消的轮询 aborted=%s", async (aborted) => {
        fixture.manualTimers = true;
        const poll = new AbortController();
        fixture.readHook = () => {
            if (aborted) poll.abort();
            throw new ApiError("画布已删除", { status: 404, reason: "not_found" });
        };
        await expect(sync.readCanvasSyncStatus("canvas", poll.signal)).rejects.toThrow("已删除");
        edit({ title: "保留草稿" });
        await sync.saveRemoteUserDataNow();
        expect(fixture.writes).toHaveLength(aborted ? 1 : 0);
    });

    test.each([
        ["ERR_NETWORK", "网络恢复后将自动同步"],
        ["ECONNABORTED", "云端保存超时"],
        ["ETIMEDOUT", "云端保存超时"],
    ])("断网或超时保留原始错误并展示中文状态 %s", async (code, label) => {
        fixture.manualTimers = true;
        edit({ title: "离线编辑" });
        const error = new ApiError("Network Error", { retryable: true, cause: { code } });
        fixture.errors.set("canvas:1", error);
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("Network Error");
        expect(useSyncProgressStore.getState().syncingProjects.canvas.message).toContain(label);
        expect(fixture.writes).toHaveLength(1);
        await sync.saveRemoteUserDataNow();
        expect(fixture.writes[1]).toEqual(fixture.writes[0]);
    });

    test("连接恢复后定时任务自动重放原请求，无需点击重连或新建画布", async () => {
        fixture.manualTimers = true;
        edit({ title: "Offline edit" });
        fixture.errors.set("canvas:1", new ApiError("offline", { status: 503, retryable: true }));
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("offline");
        const retry = [...fixture.timers.values()].find((timer: any) => timer.delay === 2000);
        expect(retry).toBeDefined();
        retry.callback();
        await new Promise((resolve) => setTimeout(resolve, 0));
        await sync.withRemoteUserDataSyncExclusive(async () => {});
        expect(fixture.writes).toHaveLength(2);
        expect(fixture.writes[1]).toEqual(fixture.writes[0]);
        expect(fixture.remote).toMatchObject({ id: "canvas", title: "Offline edit" });
        expect(useCanvasStore.getState().projects).toHaveLength(1);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("done");
    });

    test("持续冲突有界退出且保留当前编辑与待提交请求，不假报已同步", async () => {
        fixture.manualTimers = true;
        edit({ title: "Current edit" });
        fixture.postHook = async () => {
            throw new ApiError("concurrent edit", { status: 409, reason: "canvas_field_conflict" });
        };
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("新修改已保留");
        expect(fixture.writes).toHaveLength(3);
        expect(live().title).toBe("Current edit");
        expect(journal()).toHaveLength(1);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("pending");
    });
    test("媒体绑定拒绝后重新校验绑定并保存原画布，不替换本地草稿", async () => {
        fixture.manualTimers = true;
        delete fixture.remote.nodes[0].metadata.assetId;
        edit({ title: "Local draft" });
        fixture.errors.set("canvas:1", new ApiError("media pending", { status: 400, reason: "canvas_media_assets_pending" }));
        await sync.saveRemoteUserDataNow("canvas");
        expect(live().title).toBe("Local draft");
        expect(fixture.remote.title).toBe("Local draft");
        expect(journal()).toEqual([]);
        expect(fixture.writes).toHaveLength(2);
        expect([...fixture.data.keys()].some((key) => key.startsWith("yingce:canvas-recovery:canvas:"))).toBe(false);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("done");
        edit({ title: "Next edit" });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.remote.title).toBe("Next edit");
        expect(fixture.writes[1].mutationId).not.toBe(fixture.writes[0].mutationId);
    });

    test("云端恢复落盘期间的新编辑继续保存，不被旧恢复结果覆盖", async () => {
        fixture.manualTimers = true;
        delete fixture.remote.nodes[0].metadata.assetId;
        edit({ title: "Rejected draft" });
        fixture.errors.set("canvas:1", new ApiError("conflict", { status: 409, reason: "canvas_field_conflict" }));
        fixture.beforeFlush = () => edit({ title: "Typed during recovery" });
        await sync.saveRemoteUserDataNow("canvas");
        expect(live().title).toBe("Typed during recovery");
        expect(fixture.remote.title).toBe("Typed during recovery");
        expect(journal()).toEqual([]);
    });

    test("冲突重建基线期间切换账号不覆盖新账号画布", async () => {
        fixture.manualTimers = true;
        delete fixture.remote.nodes[0].metadata.assetId;
        edit({ title: "Old account draft" });
        fixture.errors.set("canvas:1", new ApiError("conflict", { status: 409, reason: "canvas_field_conflict" }));
        fixture.saveHook = (key: string) => {
            if (key !== "yingce:canvas-confirmed-baselines") return;
            sync.resetRemoteUserDataSync();
            fixture.scope = "another-account";
            edit({ title: "New account canvas" });
        };
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("账号已切换");
        expect(live().title).toBe("New account canvas");
        expect(fixture.remote.title).toBe("Canvas");
    });

    test("冲突恢复不依赖恢复副本，当前编辑直接保存到原画布", async () => {
        fixture.manualTimers = true;
        delete fixture.remote.nodes[0].metadata.assetId;
        edit({ title: "Local draft" });
        fixture.errors.set("canvas:1", new ApiError("conflict", { status: 409, reason: "canvas_field_conflict" }));
        fixture.saveHook = (key: string) => {
            if (key.startsWith("yingce:canvas-recovery:")) throw new Error("backup unavailable");
        };
        await sync.saveRemoteUserDataNow("canvas");
        expect(live().title).toBe("Local draft");
        expect(journal()).toEqual([]);
        expect(fixture.remote.title).toBe("Local draft");
    });
    test("刷新后校准无基线草稿时发现画布已删除，只核对一次并保留本地修改", async () => {
        fixture.manualTimers = true;
        edit({ title: "刷新前未提交", revision: 8 });
        await sync.initializeRemoteUserDataSession("sync-test-user");
        fixture.readHook = () => {
            throw new ApiError("画布不存在", { status: 404, reason: "not_found" });
        };
        await expect(sync.saveRemoteUserDataNow()).rejects.toThrow("画布不存在");
        await sync.saveRemoteUserDataNow();
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("已删除");
        expect(fixture.reads).toBe(1);
        expect(fixture.writes).toHaveLength(0);
        expect(live().title).toBe("刷新前未提交");
    });

    test("旧空缓存打开更新的云端画布不能转成删除节点操作", async () => {
        fixture.manualTimers = true;
        const cached = { ...base(), nodes: [], revision: 7 };
        useCanvasStore.setState({ projects: [cached] });
        await reloadSession();
        fixture.remote = { ...base(), revision: 8 };
        delete fixture.remote.nodes[0].metadata.assetId;
        let displayed: CanvasProject | undefined;
        await sync.loadCanvasProjectForEditing("canvas", {
            onLoad: (project) => {
                displayed = project;
            },
        });
        expect(displayed?.nodes.map((node) => node.id)).toEqual(["image"]);
        expect(live().nodes.map((node) => node.id)).toEqual(["image"]);
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(0);
        expect(fixture.remote.nodes).toHaveLength(1);
        const recovery = JSON.parse(fixture.data.get("yingce:canvas-unverified-recovery:canvas"));
        expect(recovery.at(-1).project.nodes).toEqual([]);
    });

    test("打开期间的标题修改与云端新增节点三方合并，只提交真实标题修改", async () => {
        fixture.manualTimers = true;
        const cached = { ...base(), nodes: [], revision: 7 };
        useCanvasStore.setState({ projects: [cached] });
        await reloadSession();
        fixture.remote = { ...base(), revision: 8 };
        delete fixture.remote.nodes[0].metadata.assetId;
        edit({ title: "Local title" });
        const displayed = await sync.loadCanvasProjectForEditing("canvas");
        expect(displayed?.title).toBe("Local title");
        expect(displayed?.nodes.map((node) => node.id)).toEqual(["image"]);
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(1);
        expect(fixture.writes[0].operations).toEqual([{ type: "set_field", field: "title", beforeValue: "Canvas", value: "Local title" }]);
        expect(fixture.remote.nodes).toHaveLength(1);
    });

    test("已落盘的明确删除意图仍保留，但不会删除其他设备新增的节点", async () => {
        fixture.manualTimers = true;
        const baseline = base();
        delete baseline.nodes[0]!.metadata!.assetId;
        const prepared = { ...baseline, nodes: [] };
        const request = { mutationId: "explicit-delete", baseRevision: 7, operations: [{ type: "remove_node", id: "image", expected: baseline.nodes[0] }] };
        sync.resetRemoteUserDataSync();
        fixture.data.set(journalKey, JSON.stringify([{ projectId: "canvas", baseline, prepared, request, createdAt: "2026-01-01" }]));
        useCanvasStore.setState({ projects: [prepared] });
        await sync.initializeRemoteUserDataSession("sync-test-user");
        fixture.remote = { ...baseline, revision: 8, nodes: [...baseline.nodes, { ...baseline.nodes[0], id: "remote-new" }] };
        const loaded = await sync.loadCanvasProjectForEditing("canvas");
        // Unconfirmed operations resolve their receipt before snapshot merging.
        expect(loaded?.nodes).toEqual([]);
        expect(journal()[0].request).toEqual(request);
        expect(fixture.writes).toHaveLength(0);
    });

    test("旧缓存恢复副本写入失败时不覆盖本地、不向云端发送删除请求", async () => {
        fixture.manualTimers = true;
        useCanvasStore.setState({ projects: [{ ...base(), nodes: [] }] });
        await reloadSession();
        fixture.remote = { ...base(), revision: 8 };
        delete fixture.remote.nodes[0].metadata.assetId;
        fixture.setError = new Error("recovery write failed");
        await expect(sync.loadCanvasProjectForEditing("canvas")).rejects.toThrow("recovery write failed");
        expect(live().nodes).toHaveLength(0);
        expect(fixture.remote.nodes).toHaveLength(1);
        expect(fixture.writes).toHaveLength(0);
    });

    test("恢复副本因配额耗尽无法落盘时保留原稿，禁止覆盖云端", async () => {
        fixture.manualTimers = true;
        useCanvasStore.setState({ projects: [{ ...base(), title: "draft", nodes: [] }] });
        await reloadSession();
        fixture.setError = fixture.flushError = new DOMException("No space", "QuotaExceededError");
        await expect(sync.loadCanvasProjectForEditing("canvas")).rejects.toThrow("No space");
        await expect(sync.saveRemoteUserDataNow()).rejects.toThrow("No space");
        expect(live().title).toBe("draft");
        expect(live().nodes).toEqual([]);
        expect(fixture.writes).toEqual([]);
        expect(fixture.remote.nodes).toEqual(base().nodes);
        expect(fixture.remote.title).toBe("Canvas");
        expect(useSyncProgressStore.getState().syncingProjects.canvas.localPhase).toBe("error");
    });

    test("冲突新 journal 已落盘但缓存 flush 失败，刷新按新基线重放且不覆盖后续云端字段", async () => {
        fixture.manualTimers = true;
        edit({ title: "Local title" });
        fixture.remote = { ...base(), title: "Remote title", revision: 8, nodes: base().nodes.map((node) => ({ ...node, height: 200 })) };
        fixture.flushError = new Error("cache flush unavailable");
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("cache flush unavailable");
        const replacement = journal()[0];
        expect(replacement.request.mutationId).not.toBe(fixture.writes[0].mutationId);
        expect(replacement.baseline.nodes[0].height).toBe(200);
        expect(replacement.request.operations).toEqual([{ type: "set_field", field: "title", beforeValue: "Remote title", value: "Local title" }]);
        fixture.remote = { ...fixture.remote, revision: 9, nodes: fixture.remote.nodes.map((node: any) => ({ ...node, height: 300 })) };
        fixture.flushError = undefined;
        await reloadSession();
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes[1]).toEqual(replacement.request);
        expect(live().title).toBe("Local title");
        expect(live().nodes[0]!.height).toBe(300);
        expect(journal()).toEqual([]);
    });

    test("冲突替换 journal 写入失败保留旧请求与本地编辑，恢复后直接保存原画布", async () => {
        fixture.manualTimers = true;
        edit({ title: "Local title" });
        fixture.remote = { ...base(), title: "Remote title", revision: 8 };
        fixture.saveHook = (key: string, value: string) => {
            if (key !== journalKey || !fixture.writes.length) return;
            if (JSON.parse(value)[0]?.request.mutationId !== fixture.writes[0].mutationId) throw new Error("replacement disk full");
        };
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("replacement disk full");
        expect(live().title).toBe("Local title");
        expect(journal()[0].request).toEqual(fixture.writes[0]);
        expect(fixture.writes).toHaveLength(1);
        fixture.saveHook = undefined;
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.remote.title).toBe("Local title");
        expect(journal()).toEqual([]);
    });

    test.each([false, true])("申请编辑权发现远端画布已删除，其他保存停止重新申请，重放模式 %s", async (replay) => {
        fixture.manualTimers = true;
        if (replay) {
            const entry = oldTaskEntry();
            fixture.remote = structuredClone(entry.baseline);
            await restoreJournal([entry]);
        } else {
            edit({ title: "断网修改的标题" });
        }
        const draft = live();
        const pending = journal();
        fixture.proofError = new ApiError("画布不存在", { status: 404, reason: "not_found" });
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("画布不存在");
        fixture.proofError = undefined;
        await sync.saveRemoteUserDataNow();
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("已删除");
        await expect(sync.prepareTaskCanvasMutations("canvas", [{ nodeId: "image", clientOperationId: "lost" }])).rejects.toThrow("已删除");
        expect(fixture.writes).toHaveLength(0);
        expect(live()).toEqual(draft);
        expect(journal()).toEqual(pending);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ errorKind: "conflict", message: "云端画布已删除，请导出当前草稿" });
    });

    test("有剩余租约时延后重试，其他保存不提前重放，交还编辑权后沿用草稿", async () => {
        fixture.manualTimers = true;
        const entry = oldTaskEntry();
        fixture.remote = structuredClone(entry.baseline);
        await restoreJournal([entry]);
        fixture.proofError = new ApiError("busy", { status: 409, reason: "canvas_edit_lease_conflict", details: { nodeId: "image", retryAfterMs: 21500 } });
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("busy");
        expect([...fixture.timers.values()].some((timer: { delay: number }) => timer.delay === 21600)).toBe(true);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.leaseWait.nodeId).toBe("image");
        fixture.proofError = undefined;
        await expect(sync.saveRemoteUserDataNow()).rejects.toThrow("等待编辑权");
        expect(fixture.writes).toHaveLength(0);
        useSyncProgressStore.getState().setProjectProgress("canvas", { leaseWait: undefined });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toEqual([entry.request]);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.leaseWait).toBeUndefined();
    });

    test("租约申请被拒绝不意味着原画布请求回滚，不清理或替换未知 journal", async () => {
        fixture.manualTimers = true;
        const entry = oldTaskEntry();
        await restoreJournal([entry]);
        fixture.proofError = new ApiError("another window owns text", { status: 409, reason: "canvas_edit_lease_conflict" });
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("another window owns text");
        expect(journal()).toEqual([entry]);
        expect(fixture.writes).toHaveLength(0);
        expect(fixture.reads).toBe(0);
        expect(live().title).toBe("Local title");
        fixture.proofError = undefined;
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes[0]).toEqual(entry.request);
        expect(fixture.remote.title).toBe("Local title");
    });

    test("本地与云端修改同一标题时保留当前标题并保存到原画布", async () => {
        fixture.manualTimers = true;
        edit({ title: "Local title" });
        fixture.remote = { ...base(), revision: 8, title: "Remote title" };
        delete fixture.remote.nodes[0].metadata.assetId;
        await sync.loadCanvasProjectForEditing("canvas");
        expect(live().title).toBe("Local title");
        expect(fixture.remote.title).toBe("Remote title");
        expect(fixture.writes).toHaveLength(0);
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.remote.title).toBe("Local title");
        expect(useSyncProgressStore.getState().syncingProjects.canvas.titleConflicts).toMatchObject([{ localTitle: "Local title", remoteTitle: "Remote title" }]);
        await reloadSession();
        await sync.loadCanvasProjectForEditing("canvas");
        const restored = useSyncProgressStore.getState().syncingProjects.canvas.titleConflicts;
        expect(restored).toEqual([{ localTitle: "Local title", remoteTitle: "Remote title" }]);
        await sync.resolveCanvasTitleConflict("canvas", restored![0]!);
        await reloadSession();
        await sync.loadCanvasProjectForEditing("canvas");
        expect(useSyncProgressStore.getState().syncingProjects.canvas.titleConflicts ?? []).toEqual([]);
    });

    test("A 全局后台 409 失败不复用给已排队 B，B 自己的新编辑必须提交", async () => {
        const entry = oldTaskEntry();
        const b = { ...base(), id: "canvas-b", title: "B" };
        fixture.remote = taskProject("rebound-task", "2026-01-01T00:00:02Z");
        fixture.remoteById.set(b.id, structuredClone(b));
        await restoreJournal([entry], [entry.prepared, b]);
        const entered = deferred();
        const release = deferred();
        fixture.postHook = async (id: string) => {
            if (id === "canvas") {
                entered.resolve();
                await release.promise;
            }
        };
        const background = sync.saveRemoteUserDataNow().then(
            () => undefined,
            (error: unknown) => error,
        );
        await entered.promise;
        useCanvasStore.setState({ projects: [entry.prepared, { ...b, title: "B own edit" }] });
        const foreground = sync.saveRemoteUserDataNow(b.id);
        release.resolve();
        expect(await background).toBeUndefined();
        await foreground;
        expect(fixture.writesById.get(b.id)).toHaveLength(1);
        expect(fixture.writesById.get(b.id)[0].operations).toContainEqual({ type: "set_field", field: "title", beforeValue: "B", value: "B own edit" });
        expect(fixture.remoteById.get(b.id).title).toBe("B own edit");
        expect(fixture.writesById.get("canvas")).toHaveLength(3);
        expect(fixture.remote.title).toBe("Local title");
        expect(journal()).toEqual([]);
        expect(useSyncProgressStore.getState().syncingProjects[b.id]).toMatchObject({ phase: "done", pendingChanges: 0 });
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("done");
    });

    test("A 旧冲突后台在途时，revision0 且无 remote 的新建 B 仍能 scoped create_canvas 成功", async () => {
        const entry = oldTaskEntry();
        fixture.remote = taskProject("rebound-task", "2026-01-01T00:00:02Z");
        await restoreJournal([entry]);
        const entered = deferred();
        const release = deferred();
        fixture.postHook = async (id: string) => {
            if (id === "canvas") {
                entered.resolve();
                await release.promise;
            }
        };
        const background = sync.saveRemoteUserDataNow().then(
            () => undefined,
            (error: unknown) => error,
        );
        await entered.promise;
        // Insert only after session initialization: B has no acknowledged or remote baseline.
        const b = { ...base(), id: "new-canvas-b", revision: 0, title: "Brand new B" };
        useCanvasStore.setState({ projects: [entry.prepared, b] });
        expect(fixture.remoteById.has(b.id)).toBe(false);
        expect(useCanvasStore.getState().openProject(b.id).revision).toBe(0);
        const creating = sync.saveRemoteUserDataNow(b.id);
        release.resolve();
        expect(await background).toBeUndefined();
        await creating;
        const writes = fixture.writesById.get(b.id);
        expect(writes).toHaveLength(1);
        expect(writes[0].baseRevision).toBeUndefined();
        expect(writes[0].operations.map((operation: { type: string }) => operation.type)).toEqual(["create_canvas", "create_node"]);
        expect(writes[0].operations[0]).toMatchObject({ type: "create_canvas", id: b.id, patch: { title: b.title } });
        expect(writes[0].operations[1]).toEqual({ type: "create_node", node: b.nodes[0] });
        expect(fixture.remoteById.get(b.id)).toMatchObject({ id: b.id, title: b.title, revision: 1, nodes: b.nodes });
        expect(useCanvasStore.getState().openProject(b.id)).toMatchObject({ id: b.id, title: b.title, revision: 1 });
        expect(fixture.readsById.get(b.id)).toBe(1);
        expect(fixture.writesById.get("canvas")).toHaveLength(3);
        expect(fixture.remote.title).toBe("Local title");
        expect(journal()).toEqual([]);
        expect(useSyncProgressStore.getState().syncingProjects[b.id]).toMatchObject({ phase: "done", pendingChanges: 0, cloudRevision: 1 });
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("done");
    });

    test("单独保存 B 不读取、不提交或重写 A pending entry", async () => {
        const entry = oldTaskEntry();
        const b = { ...base(), id: "canvas-b" };
        fixture.remoteById.set(b.id, structuredClone(b));
        await restoreJournal([entry], [entry.prepared, b]);
        useCanvasStore.setState({ projects: [entry.prepared, { ...b, title: "B edit" }] });
        await sync.saveRemoteUserDataNow(b.id);
        expect(fixture.writesById.has("canvas")).toBe(false);
        expect(fixture.readsById.has("canvas")).toBe(false);
        expect(journal()).toEqual([entry]);
    });

    test("B 定向保存忙时 A 的新编辑会另排全局自动保存，不被 scoped drain 消费", async () => {
        const b = { ...base(), id: "canvas-b" };
        fixture.remoteById.set(b.id, structuredClone(b));
        useCanvasStore.setState({ projects: [base(), b] });
        await reloadSession();
        fixture.manualTimers = true;
        useCanvasStore.setState({ projects: [base(), { ...b, title: "B edit" }] });
        const entered = deferred();
        const release = deferred();
        fixture.postHook = async (id: string) => {
            if (id === b.id) {
                entered.resolve();
                await release.promise;
            }
        };
        const saving = sync.saveRemoteUserDataNow(b.id);
        await entered.promise;
        // Model a consumed background timer: only the edit during B can re-arm it.
        fixture.timers.clear();
        useCanvasStore.setState({ projects: [{ ...base(), title: "A while B saving" }, useCanvasStore.getState().openProject(b.id)] });
        release.resolve();
        await saving;
        expect(fixture.writesById.has("canvas")).toBe(false);
        expect(fixture.writesById.get(b.id)).toHaveLength(1);
        expect(fixture.timers.size).toBe(1);
        const [timerId, timer] = [...fixture.timers][0];
        expect(timer.delay).toBe(1200);
        fixture.timers.delete(timerId);
        const autoPosted = deferred();
        fixture.postHook = (id: string) => {
            if (id === "canvas") autoPosted.resolve();
        };
        timer.callback();
        await autoPosted.promise;
        await sync.withRemoteUserDataSyncExclusive(async () => {});
        expect(fixture.writesById.get("canvas")).toHaveLength(1);
        expect(fixture.remote.title).toBe("A while B saving");
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("done");
    });

    test("B 定向保存不继承 A 正在进行的 load 失败", async () => {
        const b = { ...base(), id: "canvas-b" };
        fixture.remoteById.set(b.id, structuredClone(b));
        useCanvasStore.setState({ projects: [base(), b] });
        await reloadSession();
        useCanvasStore.setState({ projects: [base(), { ...b, title: "B edit" }] });
        const entered = deferred();
        const release = deferred();
        fixture.readHook = async () => {
            entered.resolve();
            await release.promise;
            throw new Error("A load failed");
        };
        const loading = sync.loadCanvasProjectForEditing("canvas").then(
            () => undefined,
            (error: unknown) => error,
        );
        await entered.promise;
        const saving = sync.saveRemoteUserDataNow(b.id);
        release.resolve();
        expect(await loading).toMatchObject({ message: "A load failed" });
        await saving;
        expect(fixture.writesById.get(b.id)).toHaveLength(1);
        expect(fixture.remoteById.get(b.id).title).toBe("B edit");
        expect(useSyncProgressStore.getState().syncingProjects[b.id].phase).toBe("done");
    });

    test("B 仅同步 dirty 且引用或 own 的 assets，不碰 A 或无关素材", async () => {
        const b = { ...base(), id: "canvas-b" };
        fixture.remoteById.set(b.id, structuredClone(b));
        const assets = [
            { id: "asset", metadata: {}, title: "Referenced" },
            { id: "owned", metadata: { canvasId: b.id }, title: "Owned" },
            { id: "clean-owned", metadata: { canvasId: b.id }, title: "Clean owned" },
            { id: "a-only", metadata: { canvasId: "canvas" }, title: "A only" },
            { id: "unrelated", metadata: {}, title: "Unrelated" },
        ].map((asset) => ({ ...asset, kind: "text", data: { content: "Original" }, createdAt: "2026-01-01", updatedAt: "2026-01-01" }));
        for (const asset of assets) fixture.remoteAssetsById.set(asset.id, structuredClone(asset));
        useAssetStore.setState({ assets });
        useCanvasStore.setState({ projects: [base(), b] });
        await reloadSession();
        useAssetStore.setState({ assets: assets.map((asset) => (asset.id === "clean-owned" ? asset : { ...asset, title: asset.title + " edited" })) });
        useCanvasStore.setState({ projects: [base(), { ...b, title: "B edit" }] });
        await sync.saveRemoteUserDataNow(b.id);
        expect(fixture.assetReads).toEqual(["asset", "owned"]);
        expect(fixture.assetWrites.map((asset: { id: string }) => asset.id)).toEqual(["asset", "owned"]);
        expect(fixture.writesById.has("canvas")).toBe(false);
        expect(fixture.writesById.get(b.id)).toHaveLength(1);
    });

    test("assets-only [] 保存 dirty asset，但即使有 dirty canvas 与 pending journal 也不 POST 画布", async () => {
        const entry = oldTaskEntry();
        const asset = { id: "library", kind: "text", title: "Library asset", data: { content: "Original" }, metadata: {}, createdAt: "2026-01-01", updatedAt: "2026-01-01" };
        fixture.remoteAssetsById.set(asset.id, structuredClone(asset));
        useAssetStore.setState({ assets: [asset] });
        await restoreJournal([entry]);
        useAssetStore.setState({ assets: [{ ...asset, title: "Edited asset" }] });
        await sync.saveRemoteUserDataNow([]);
        expect(fixture.assetWrites).toHaveLength(1);
        expect(fixture.assetWrites[0].title).toBe("Edited asset");
        expect(fixture.writes).toHaveLength(0);
        expect(fixture.reads).toBe(0);
        expect(journal()).toEqual([entry]);
    });

    test("旧无 fence timestamp journal 409 后先持久化新 ID 与 fence，业务 before 原封不动", async () => {
        const entry = oldTaskEntry();
        fixture.remote = taskProject("task-1", "2026-01-01T00:00:02Z");
        await restoreJournal([entry]);
        fixture.postHook = (_id: string, request: unknown) => {
            expect(journal()[0].request).toEqual(request);
        };
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(2);
        expectFencedRetry(entry.request, fixture.writes[1]);
        expect(fixture.remote.title).toBe("Local title");
        expect(fixture.remote.nodes[0].metadata).toMatchObject({ taskId: "task-1", taskUpdatedAt: "2026-01-01T00:00:02Z", prompt: "Local prompt" });
        expect(fixture.receipts.size).toBe(1);
        expect(journal()).toEqual([]);
    });

    test("同 task 业务字段已精确收敛时仍保留旧 before，补 fence 后完成旧 journal", async () => {
        const entry = oldTaskEntry();
        fixture.remote = taskProject("task-1", "2026-01-01T00:00:02Z", "Local prompt");
        await restoreJournal([entry]);
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(2);
        expectFencedRetry(entry.request, fixture.writes[1]);
        expect(fixture.writes[1].operations[1].before["metadata.prompt"]).toBe("Original prompt");
        expect(fixture.remote.nodes[0].metadata.prompt).toBe("Local prompt");
        expect(journal()).toEqual([]);
    });

    test("journal 显式换绑不补时间 fence，拒绝后按最新基线提交用户的新绑定", async () => {
        const entry = oldTaskEntry();
        entry.prepared.nodes[0]!.metadata!.taskId = "new-task";
        Object.assign(entry.request.operations[1]!.patch!, { "metadata.taskId": "new-task" });
        Object.assign(entry.request.operations[1]!.before!, { "metadata.taskId": "task-1" });
        fixture.remote = taskProject("task-1", "2026-01-01T00:00:02Z");
        await restoreJournal([entry]);
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes[0]).toEqual(entry.request);
        expect(fixture.writes).toHaveLength(2);
        expect(fixture.writes[1].mutationId).not.toBe(entry.request.mutationId);
        expect(journal()).toEqual([]);
        expect(fixture.remote.nodes[0].metadata.taskId).toBe("new-task");
        expect(fixture.remote.title).toBe("Local title");
        expect(fixture.receipts.size).toBe(1);
    });

    test("补 fence 第二 POST 已提交但响应 unknown，reload 后按 exact same ID/body receipt 重放", async () => {
        const entry = oldTaskEntry();
        fixture.remote = taskProject("task-1", "2026-01-01T00:00:02Z");
        await restoreJournal([entry]);
        fixture.afterPostHook = (_id: string, _request: unknown, ordinal: number) => {
            if (ordinal === 2) throw new Error("response lost");
        };
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("response lost");
        const retry = structuredClone(fixture.writes[1]);
        expectFencedRetry(entry.request, retry);
        expect(journal()[0].request).toEqual(retry);
        const revision = fixture.remote.revision;
        fixture.afterPostHook = undefined;
        await reloadSession();
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(3);
        expect(fixture.writes[2]).toEqual(retry);
        expect(fixture.remote.revision).toBe(revision);
        expect(fixture.receipts.size).toBe(1);
        expect(journal()).toEqual([]);
    });

    test("原请求第一次 unknown 不补 fence、不换 ID，reload 仍逐字重放", async () => {
        const entry = oldTaskEntry();
        fixture.remote = structuredClone(entry.baseline);
        await restoreJournal([entry]);
        fixture.afterPostHook = () => {
            throw new Error("response lost");
        };
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("response lost");
        expect(fixture.writes).toEqual([entry.request]);
        expect(journal()).toEqual([entry]);
        const revision = fixture.remote.revision;
        fixture.afterPostHook = undefined;
        await reloadSession();
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toEqual([entry.request, entry.request]);
        expect(fixture.remote.revision).toBe(revision);
    });

    test("新 journal 落盘失败不发送第二 POST，原内存 entry 下次安全重试", async () => {
        const entry = oldTaskEntry();
        fixture.remote = taskProject("task-1", "2026-01-01T00:00:02Z");
        await restoreJournal([entry]);
        fixture.saveHook = (_key: string, value: string) => {
            if (JSON.parse(value)[0].request.mutationId !== entry.request.mutationId) throw new Error("journal disk full");
        };
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("journal disk full");
        expect(fixture.writes).toEqual([entry.request]);
        expect(journal()).toEqual([entry]);
        expect(fixture.receipts.size).toBe(0);
        fixture.saveHook = undefined;
        fixture.postHook = (_id: string, request: unknown) => {
            expect(journal()[0].request).toEqual(request);
        };
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(3);
        expect(fixture.writes[1]).toEqual(entry.request);
        expectFencedRetry(entry.request, fixture.writes[2]);
        expect(journal()).toEqual([]);
    });

    test("首次 journal persist 失败也不 POST，下次先持久化才发送", async () => {
        edit({ title: "New edit" });
        fixture.setError = new Error("journal unavailable");
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("journal unavailable");
        expect(fixture.writes).toHaveLength(0);
        fixture.setError = undefined;
        fixture.postHook = (_id: string, request: unknown) => {
            expect(journal()[0].request).toEqual(request);
        };
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(1);
        expect(fixture.remote.title).toBe("New edit");
    });

    test.each(["task", "prompt"])("%s 冲突不被 fence 吞掉，重建基线后保留当前编辑与云端任务", async (kind) => {
        const entry = oldTaskEntry();
        fixture.remote = taskProject(kind === "task" ? "other-task" : "task-1", "2026-01-01T00:00:02Z", kind === "prompt" ? "Remote prompt" : "Original prompt");
        await restoreJournal([entry]);
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(3);
        const fenced = structuredClone(fixture.writes[1]);
        expectFencedRetry(entry.request, fenced);
        expect(fixture.remote.title).toBe("Local title");
        expect(fixture.remote.nodes[0].metadata.prompt).toBe(kind === "prompt" ? "RemoteLocal prompt" : "Local prompt");
        expect(fixture.remote.nodes[0].metadata.taskId).toBe(kind === "task" ? "other-task" : "task-1");
        expect(fixture.remote.nodes[0].metadata.taskUpdatedAt).toBe("2026-01-01T00:00:02Z");
        expect(fixture.receipts.size).toBe(1);
        expect(journal()).toEqual([]);
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(3);
    });

    test("v1.6.8.5 journal 把新 taskId 写进 before 时，409 后按原快照修复基线并提交", async () => {
        const baseline = taskProject("task-1", "2026-01-01T00:00:00Z");
        baseline.nodes = baseline.nodes.map((node) => ({ ...node, metadata: { ...node.metadata, taskId: undefined, taskUpdatedAt: undefined, status: "idle" } }));
        const prepared = taskProject("task-new", "2026-01-01T00:00:05Z");
        prepared.nodes = prepared.nodes.map((node) => ({ ...node, metadata: { ...node.metadata, status: "loading" } }));
        fixture.remote = structuredClone(baseline);
        const entry = {
            projectId: "canvas",
            baseline,
            prepared,
            createdAt: "2026-01-01",
            request: {
                mutationId: "legacy-bind",
                baseRevision: 7,
                operations: [
                    {
                        type: "patch_node",
                        id: "image",
                        patch: { "metadata.taskId": "task-new", "metadata.taskUpdatedAt": "2026-01-01T00:00:05Z", "metadata.status": "loading" },
                        before: { "metadata.taskId": "task-new", "metadata.taskUpdatedAt": null, "metadata.status": "idle" },
                    },
                ],
            },
        };
        await restoreJournal([entry as unknown as ReturnType<typeof oldTaskEntry>]);
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(2);
        expect(fixture.writes[1].mutationId).not.toBe("legacy-bind");
        expect(fixture.writes[1].operations[0].before["metadata.taskId"]).toBeNull();
        expect(fixture.remote.nodes[0].metadata).toMatchObject({ taskId: "task-new", status: "loading", taskUpdatedAt: "2026-01-01T00:00:05Z" });
        expect(journal()).toEqual([]);
    });

    test.each([
        { status: 500, reason: "canvas_field_conflict" },
        { status: 401, reason: "unauthorized" },
        { status: 403, reason: "forbidden" },
    ])("未知结果、瞬时并发和鉴权拒绝保留原请求：%j", async (options) => {
        const entry = oldTaskEntry();
        await restoreJournal([entry]);
        fixture.errors.set("canvas:1", new ApiError("other rejection", options));
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("other rejection");
        expect(fixture.writes).toEqual([entry.request]);
        expect(journal()).toEqual([entry]);
    });

    test.each([
        { status: 400, reason: "invalid_argument" },
        { status: 413, reason: "payload_too_large" },
        { status: 409, reason: "canvas_history_resources_missing" },
    ])("明确拒绝只保留草稿，修正后不重放旧请求：%j", async (options) => {
        fixture.manualTimers = true;
        edit({ title: "Invalid document" });
        fixture.errors.set("canvas:1", new ApiError("needs correction", options));
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("needs correction");
        expect(live().title).toBe("Invalid document");
        expect(journal()).toEqual([]);
        expect(fixture.writes).toHaveLength(1);
        await expect(sync.saveRemoteUserDataNow()).rejects.toThrow("needs correction");
        expect(fixture.writes).toHaveLength(1);
        edit({ title: "Corrected" });
        await sync.saveRemoteUserDataNow();
        expect(fixture.remote.title).toBe("Corrected");
        expect(fixture.writes).toHaveLength(2);
        expect(fixture.writes[1].mutationId).not.toEqual(fixture.writes[0].mutationId);
        expect(JSON.stringify(fixture.writes[1])).not.toContain("Invalid document");
    });

    test("明确拒绝关闭自动重复提交，资源恢复后可主动重试未变化的草稿", async () => {
        fixture.manualTimers = true;
        edit({ title: "Manual retry" });
        fixture.errors.set("canvas:1", new ApiError("missing resource", { status: 409, reason: "canvas_history_resources_missing" }));
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("missing resource");
        await expect(sync.saveRemoteUserDataNow()).rejects.toThrow("missing resource");
        expect(fixture.writes).toHaveLength(1);
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.remote.title).toBe("Manual retry");
        expect(fixture.writes).toHaveLength(2);
        expect(fixture.writes[1].mutationId).not.toBe(fixture.writes[0].mutationId);
    });

    test("分批写入的后一批明确超限时停止重放，修正后只提交未入库节点", async () => {
        fixture.manualTimers = true;
        const node = live().nodes[0]!;
        edit({ nodes: [node, ...Array.from({ length: 501 }, (_, n) => ({ ...node, id: "layer-" + n }))] });
        fixture.errors.set("canvas:2", new ApiError("超出限制", { status: 413, reason: "payload_too_large" }));
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("超出限制");
        expect(fixture.remote.nodes).toHaveLength(501);
        expect(live().nodes).toHaveLength(502);
        await expect(sync.saveRemoteUserDataNow()).rejects.toThrow("超出限制");
        expect(fixture.writes).toHaveLength(2);
        expect(journal()).toEqual([]);
        edit({ nodes: [...live().nodes.slice(0, -1), { ...live().nodes.at(-1)!, title: "已修正" }] });
        await sync.saveRemoteUserDataNow();
        expect(fixture.writes).toHaveLength(3);
        expect(fixture.writes[2].operations).toMatchObject([{ type: "create_node", node: { id: "layer-500", title: "已修正" } }]);
    });

    test("多批写入被拒后回读期间修正的草稿可以继续保存", async () => {
        fixture.manualTimers = true;
        const node = live().nodes[0]!;
        edit({ nodes: [node, ...Array.from({ length: 501 }, (_, n) => ({ ...node, id: "layer-" + n }))] });
        fixture.errors.set("canvas:2", new ApiError("超出限制", { status: 413, reason: "payload_too_large" }));
        fixture.readHook = () => {
            edit({ nodes: [...live().nodes.slice(0, -1), { ...live().nodes.at(-1)!, title: "回读时修正" }] });
        };
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(3);
        expect(fixture.writes[2].operations).toMatchObject([{ type: "create_node", node: { id: "layer-500", title: "回读时修正" } }]);
        expect(journal()).toEqual([]);
    });

    test("一条 canvas 失败不妨碍同批另一个 canvas POST 并结束 progress", async () => {
        const b = { ...base(), id: "canvas-b", title: "B" };
        fixture.remoteById.set(b.id, structuredClone(b));
        useCanvasStore.setState({ projects: [base(), b] });
        await reloadSession();
        useCanvasStore.setState({
            projects: [
                { ...base(), title: "A edit" },
                { ...b, title: "B edit" },
            ],
        });
        fixture.errors.set("canvas:1", new ApiError("A conflict", { status: 409, reason: "canvas_field_conflict" }));
        await sync.saveRemoteUserDataNow();
        expect(fixture.writesById.get(b.id)).toHaveLength(1);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("done");
        expect(useSyncProgressStore.getState().syncingProjects[b.id]).toMatchObject({ phase: "done", pendingChanges: 0 });
        expect(journal()).toEqual([]);
    });

    test("本地 flush 失败保留已提交 journal，reload receipt 重放不重复 apply", async () => {
        edit({ title: "Saved remotely" });
        fixture.flushError = new Error("local flush failed");
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("local flush failed");
        expect(journal()).toHaveLength(1);
        const request = structuredClone(journal()[0].request);
        const revision = fixture.remote.revision;
        fixture.flushError = undefined;
        await reloadSession();
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toEqual([request, request]);
        expect(fixture.remote.revision).toBe(revision);
        expect(journal()).toEqual([]);
    });

    test.each(["persist", "get", "flush"])("会话在 %s 期间切换后不再 POST 或写新会话状态", async (stage) => {
        edit({ title: "Old account edit" });
        let switchedState: unknown;
        const switchScope = () => {
            fixture.scope = "other-user";
            sync.resetRemoteUserDataSync();
            useCanvasStore.setState({ projects: [{ ...base(), title: "Other account canvas" }] });
            switchedState = useCanvasStore.getState().projects;
        };
        if (stage === "persist")
            fixture.saveHook = () => {
                fixture.saveHook = undefined;
                switchScope();
            };
        if (stage === "get") {
            // 服务端存在插队版本（revision 跳号）时才会触发回读，在此验证回读期间切账号的中止语义。
            fixture.remote = { ...fixture.remote, revision: fixture.remote.revision + 1 };
            fixture.readHook = switchScope;
        }
        if (stage === "flush") fixture.beforeFlush = switchScope;
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("账号已切换");
        expect(fixture.writes).toHaveLength(stage === "persist" ? 0 : 1);
        expect(useCanvasStore.getState().projects).toBe(switchedState);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toBeUndefined();
    });
});

describe("画布云端同步状态收尾", () => {
    test("自动保存前撤销到云端版本时结束等待，不提交空请求", async () => {
        fixture.manualTimers = true;
        const title = live().title;
        edit({ title: "临时标题" });
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("pending");
        edit({ title });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.writes).toHaveLength(0);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "done", pendingChanges: 0, cloudRevision: 7 });
    });

    test("资源地址差异产生空操作时结束同步，后续保存不再重复处理", async () => {
        useCanvasStore.setState({ projects: [withCdnUrl()] });
        await sync.saveRemoteUserDataNow("canvas");
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "done", total: 0, pendingChanges: 0, cloudRevision: 7 });
        expect(useSyncProgressStore.getState().isAnySyncing()).toBe(false);
        expect(live().nodes[0].metadata?.content).toBe("/api/resources/image/file");
        expect(fixture.writes).toHaveLength(0);
        expect(fixture.reads).toBe(0);
        expect(fixture.flushes).toBe(1);
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.flushes).toBe(1);
    });

    test("实际提交后采用云端资源地址，连续版本免回读直接结束同步，服务端改写标记时仍回读", async () => {
        useCanvasStore.setState({ projects: [withCdnUrl({ ...base(), title: "Renamed" })] });
        await sync.saveRemoteUserDataNow("canvas");
        expect(live().title).toBe("Renamed");
        expect(live().nodes[0].metadata?.content).toBe("/api/resources/image/file");
        expect(fixture.writes).toHaveLength(1);
        expect(fixture.reads).toBe(0);
        expect(fixture.flushes).toBe(1);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "done", pendingChanges: 0, cloudRevision: 8 });

        // 服务端在单批连续版本中改写了文档（serverRewritten=true）时，必须触发 GET 回读对齐真实落库内容。
        fixture.afterPostHook = () => {
            fixture.afterPostHook = undefined;
            fixture.remote.serverRewritten = true;
        };
        edit({ title: "Renamed with server rewrite" });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.reads).toBe(1);
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "done", pendingChanges: 0, cloudRevision: 9 });
    });

    test("空操作收尾期间的新编辑保留并继续提交", async () => {
        useCanvasStore.setState({ projects: [withCdnUrl()] });
        fixture.beforeFlush = () => edit({ title: "Edited during persistence" });
        const phases: string[] = [];
        const stop = useSyncProgressStore.subscribe((state) => phases.push(state.syncingProjects.canvas?.phase));
        try {
            await sync.saveRemoteUserDataNow("canvas");
        } finally {
            stop();
        }
        expect(phases).toContain("pending");
        expect(live().title).toBe("Edited during persistence");
        expect(fixture.remote.title).toBe(live().title);
        expect(fixture.writes).toHaveLength(1);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("done");
    });

    test("云端提交与跳号回读期间的视口更新均保留", async () => {
        useCanvasStore.setState({ projects: [withCdnUrl({ ...base(), title: "Renamed" })] });
        const fastViewport = { x: 20, y: 45, k: 1.5 };
        fixture.afterPostHook = () => {
            fixture.afterPostHook = undefined;
            edit({ viewport: fastViewport });
        };
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.reads).toBe(0);
        expect(live().viewport).toEqual(fastViewport);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("done");

        // 远端版本跳号触发 GET 回读时，回读期间的视口更新同样保留。
        fixture.remote = { ...fixture.remote, revision: fixture.remote.revision + 1 };
        edit({ title: "Renamed again" });
        const readViewport = { x: 40, y: 90, k: 2 };
        fixture.readHook = () => edit({ viewport: readViewport });
        await sync.saveRemoteUserDataNow("canvas");
        expect(fixture.reads).toBe(1);
        expect(live().viewport).toEqual(readViewport);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("done");
    });

    test("空操作收尾的本地保存失败仍显示错误", async () => {
        useCanvasStore.setState({ projects: [withCdnUrl()] });
        fixture.flushError = new Error("local persistence failed");
        await expect(sync.saveRemoteUserDataNow("canvas")).rejects.toThrow("local persistence failed");
        expect(useSyncProgressStore.getState().syncingProjects.canvas).toMatchObject({ phase: "pending", pendingChanges: 1, errorKind: "local" });
        expect(useSyncProgressStore.getState().isAnySyncing()).toBe(true);
    });

    test.each([false, true])("重放 journal 时保留后续编辑（有新编辑：%s）", async (newerEdit) => {
        sync.resetRemoteUserDataSync();
        const prepared = { ...base(), title: "Queued edit" };
        fixture.data.set(
            "yingce:canvas-mutation-journal",
            JSON.stringify([
                { projectId: "canvas", request: { mutationId: "pending-mutation", baseRevision: 7, operations: [{ type: "set_field", field: "title", value: prepared.title, beforeValue: "Canvas" }] }, baseline: base(), prepared, createdAt: "2026-01-01" },
            ]),
        );
        const title = newerEdit ? "Newer edit" : prepared.title;
        useCanvasStore.setState({ projects: [withCdnUrl({ ...base(), title })] });
        await sync.initializeRemoteUserDataSession("sync-test-user");
        await sync.saveRemoteUserDataNow("canvas");
        expect(live().title).toBe(title);
        expect(fixture.remote.title).toBe(title);
        expect(fixture.writes).toHaveLength(newerEdit ? 2 : 1);
        expect(fixture.writes[0].mutationId).toBe("pending-mutation");
        expect(fixture.data.has("yingce:canvas-mutation-journal")).toBe(false);
        expect(useSyncProgressStore.getState().syncingProjects.canvas.phase).toBe("done");
    });
});
