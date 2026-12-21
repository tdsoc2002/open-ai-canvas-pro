import { expect, test } from "bun:test";
import { rebaseCanvasLocalEdits, retainDeliveredCanvasMedia } from "../src/lib/canvas/canvas-sync-rebase";
import type { CanvasProject } from "../src/stores/canvas/use-canvas-store";

const project = (): CanvasProject => ({
    id: "canvas",
    title: "Canvas",
    revision: 1,
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    nodes: [{ id: "node", type: "text", title: "Text", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { content: "Original", prompt: "Original prompt" } }] as CanvasProject["nodes"],
    connections: [],
    viewport: { x: 0, y: 0, k: 1 },
});

test("concurrent authored text retains both inputs while unrelated cloud fields merge", () => {
    const base = project();
    const remote = structuredClone(base);
    remote.revision = 2;
    remote.nodes[0]!.title = "Cloud title";
    remote.nodes[0]!.height = 200;
    remote.nodes[0]!.metadata!.content = "Cloud text";
    const local = structuredClone(base);
    local.nodes[0]!.title = "Current title";
    local.nodes[0]!.position.x = 50;
    local.nodes[0]!.metadata!.content = "Current text";
    const conflicts: import("../src/lib/canvas/canvas-sync-rebase").CanvasTitleConflict[] = [];
    const merged = rebaseCanvasLocalEdits(base, remote, local, conflicts);
    expect(merged.nodes[0]).toMatchObject({ title: "Current title", position: { x: 50 }, height: 200, metadata: { content: "Cloud textCurrent text" } });
    expect(conflicts).toEqual([{ nodeId: "node", localTitle: "Current title", remoteTitle: "Cloud title" }]);
    expect(merged.revision).toBe(2);
    expect(remote.nodes[0]!.title).toBe("Cloud title");
});

test("单端改名或双方改成相同名称时不产生冲突", () => {
    const base = project();
    const other = structuredClone(base);
    other.nodes[0]!.title = "远端新名称";
    const conflicts: import("../src/lib/canvas/canvas-sync-rebase").CanvasTitleConflict[] = [];
    expect(rebaseCanvasLocalEdits(base, other, base, conflicts).nodes[0]?.title).toBe("远端新名称");
    expect(rebaseCanvasLocalEdits(base, base, other, conflicts).nodes[0]?.title).toBe("远端新名称");
    expect(rebaseCanvasLocalEdits(base, other, other, conflicts).nodes[0]?.title).toBe("远端新名称");
    expect(conflicts).toEqual([]);
});

test("unverified cache preserves same-ID local edits and cloud-only nodes without inferring deletions", () => {
    const remote = project();
    remote.nodes.push({ ...remote.nodes[0]!, id: "cloud-new" });
    const local = project();
    local.nodes[0]!.metadata!.content = "Unsaved text";
    const merged = rebaseCanvasLocalEdits(undefined, remote, local);
    expect(merged.nodes.map((node) => node.id)).toEqual(["node", "cloud-new"]);
    expect(merged.nodes[0]!.metadata!.content).toBe("Unsaved text");
    expect(rebaseCanvasLocalEdits(undefined, remote, { ...local, nodes: [] }).nodes).toHaveLength(2);
});

test("explicit local deletion keeps cloud additions, and cloud deletion never resurrects a late edit", () => {
    const base = project();
    const remote = project();
    remote.nodes.push({ ...remote.nodes[0]!, id: "cloud-new" });
    expect(rebaseCanvasLocalEdits(base, remote, { ...base, nodes: [] }).nodes.map((node) => node.id)).toEqual(["cloud-new"]);
    const local = project();
    local.nodes[0]!.title = "Late rename";
    local.connections = [{ id: "link", fromNodeId: "node", toNodeId: "node" }] as CanvasProject["connections"];
    expect(rebaseCanvasLocalEdits(base, { ...base, nodes: [] }, local)).toMatchObject({ nodes: [], connections: [] });
});

test("remote task replacement keeps its binding and media while retaining authored prompt and title", () => {
    const base = project();
    base.nodes[0]!.metadata = { taskId: "old-task", content: "old result", prompt: "Original" };
    const remote = structuredClone(base);
    remote.nodes[0]!.metadata = { taskId: "new-task", taskStatus: "succeeded", content: "new result", storageKey: "resource:new", assetId: "new-asset", prompt: "Original" };
    const local = structuredClone(base);
    local.nodes[0]!.title = "Current title";
    local.nodes[0]!.metadata!.prompt = "Current prompt";
    local.nodes[0]!.metadata!.content = "stale observer result";
    expect(rebaseCanvasLocalEdits(base, remote, local).nodes[0]).toMatchObject({ title: "Current title", metadata: { taskId: "new-task", taskStatus: "succeeded", content: "new result", assetId: "new-asset", prompt: "Current prompt" } });
});

test("undefined matches absent JSON fields and remote snapshots are not mutated", () => {
    const base = project();
    const remote = project();
    remote.nodes[0]!.title = "Cloud title";
    const local = structuredClone(base);
    local.nodes[0]!.metadata!.taskId = undefined;
    const before = structuredClone(remote);
    expect(rebaseCanvasLocalEdits(base, remote, local).nodes[0]!.title).toBe("Cloud title");
    expect(remote).toEqual(before);
});

test("同任务无轮询时间时，服务端已归档图片与客户端同时完成只保留一个版本", () => {
    const base = project();
    const image = { ...base.nodes[0]!, type: "image" as const, metadata: { taskId: "task", status: "loading" as const, prompt: "Original" } };
    base.nodes = [image];
    const completed = {
        ...image,
        metadata: {
            ...image.metadata,
            status: "success" as const,
            storageKey: "resource:new",
            content: "/api/resources/new/file",
            assetId: "asset",
            generationEffectKeys: ["attach-node:task:node:0"],
            currentMediaVersionId: "server",
            mediaVersions: [{ id: "server", number: 1, source: "generate" as const, media: { storageKey: "resource:new" }, createdAt: "" }],
        },
    };
    const remote = { ...base, revision: 2, nodes: [completed] };
    const edited = { ...completed, position: { x: 7, y: 3 }, metadata: { ...completed.metadata, prompt: "New prompt", currentMediaVersionId: "browser", mediaVersions: [{ ...completed.metadata.mediaVersions[0]!, id: "browser" }] } };
    const result = rebaseCanvasLocalEdits(base, remote, { ...base, nodes: [edited] });
    expect(result.nodes[0]?.metadata?.mediaVersions).toEqual(completed.metadata.mediaVersions);
    expect(result.nodes[0]).toMatchObject({ position: edited.position, metadata: { currentMediaVersionId: "server", prompt: "New prompt" } });
    const newer = { ...image, metadata: { ...image.metadata, taskId: "next" } };
    const next = rebaseCanvasLocalEdits(base, remote, { ...base, nodes: [newer] }).nodes[0]!;
    expect(next.metadata).toMatchObject({ status: "loading", taskId: "next" });
    expect(next.metadata?.storageKey).toBeUndefined();
});

test("同任务旧观察没有多图索引时保留服务端已交付的子图，正常主动删除仍然生效", () => {
    const remote = project();
    const image = { ...remote.nodes[0]!, type: "image" as const };
    const common = { taskId: "task", status: "success" as const, generationEffectKeys: ["attach-node:task:node:0"] };
    const children = ["a", "b"].map((id) => ({ ...image, id, metadata: { ...common, batchRootId: image.id, storageKey: "resource:" + id, assetId: id } }));
    const root = { ...image, metadata: { ...common, storageKey: "resource:a", assetId: "a", isBatchRoot: true, batchChildIds: ["a", "b"], primaryImageId: "a" } };
    remote.nodes = [root, ...children];
    const late = { ...image, title: "新名字", metadata: { taskId: "task", status: "error" as const } };
    expect(retainDeliveredCanvasMedia(remote, { ...remote, nodes: [late] }).nodes).toEqual([{ ...root, title: "新名字" }, ...children]);
    expect(retainDeliveredCanvasMedia(remote, { ...remote, nodes: [] }).nodes).toEqual([]);
});

test("接单前的占位状态不能清除服务端已确认的任务或已交付的原件", () => {
    const base = project();
    const placeholder = { ...base.nodes[0]!, type: "video" as const, metadata: { serverDelivery: true, taskClientOperationId: "op", status: "loading" as const } };
    const bound = { ...placeholder, metadata: { ...placeholder.metadata, taskId: "server-task" } };
    const complete = { ...bound, metadata: { ...bound.metadata, status: "success" as const, storageKey: "resource:movie", assetId: "movie", generationEffectKeys: ["attach-node:server-task:node:0"] } };
    const stale = { ...placeholder, title: "edited", metadata: { ...placeholder.metadata, status: "error" as const, errorDetails: "connection interrupted" } };
    for (const cloud of [bound, complete]) {
        const remote = { ...base, nodes: [cloud] };
        const draft = { ...base, nodes: [stale] };
        expect(retainDeliveredCanvasMedia(remote, draft).nodes).toEqual([{ ...cloud, title: "edited" }]);
        expect(rebaseCanvasLocalEdits({ ...base, nodes: [placeholder] }, remote, draft).nodes).toEqual([{ ...cloud, title: "edited" }]);
    }
});

test("已接回的原件可以与失败任务并存，保存节点位置和连线时不回退成失败占位", () => {
    const base = project();
    const restored = (id: string) => ({
        ...base.nodes[0]!,
        id,
        type: "image" as const,
        metadata: {
            serverDelivery: true,
            status: "success" as const,
            taskStatus: "failed" as const,
            taskMediaStage: "completed" as const,
            taskId: `task-${id}`,
            taskClientOperationId: `op-${id}`,
            storageKey: `resource:${id}`,
            assetId: id,
            generationEffectKeys: [`attach-node:task-${id}:${id}:0`],
        },
    });
    const first = restored("first");
    const second = restored("second");
    const remote = { ...base, nodes: [first, second] };
    const draft: CanvasProject = {
        ...remote,
        nodes: [
            { ...first, position: { x: 10, y: 20 }, metadata: { serverDelivery: true, status: "error", taskId: first.metadata.taskId, taskClientOperationId: first.metadata.taskClientOperationId } },
            { ...second, title: "保留修改", metadata: { serverDelivery: true, status: "error", taskClientOperationId: "unsent-retry" } },
        ],
        connections: [{ id: "new-link", fromNodeId: first.id, toNodeId: second.id }],
    };
    const expected = [
        { ...first, position: draft.nodes[0]!.position },
        { ...second, title: "保留修改" },
    ];
    for (const merged of [rebaseCanvasLocalEdits(remote, remote, draft), retainDeliveredCanvasMedia(remote, draft)]) {
        expect(merged.nodes).toEqual(expected);
        expect(merged.connections).toEqual(draft.connections);
    }
    const activeRetry = { ...second, metadata: { serverDelivery: true, status: "loading" as const, taskClientOperationId: "new-retry" } };
    const active = rebaseCanvasLocalEdits(remote, remote, { ...remote, nodes: [first, activeRetry] }).nodes[1];
    expect(active).toMatchObject(activeRetry);
    expect(active?.metadata?.taskId).toBeUndefined();
    expect(active?.metadata?.storageKey).toBeUndefined();
});

test("跨端回写保留文本生成期间的手工输入，空占位以云端正文为准", () => {
    const base = project();
    base.nodes[0]!.metadata = { serverDelivery: true, taskClientOperationId: "op", taskId: "t", status: "loading", content: "" };
    const remote = structuredClone(base);
    Object.assign(remote.nodes[0]!.metadata!, { status: "success", taskStatus: "succeeded", content: "模型正文", assetId: "asset", generationEffectKeys: ["attach-node:t:node:0"] });
    const local = structuredClone(base);
    expect(rebaseCanvasLocalEdits(base, remote, local).nodes[0]!.metadata?.content).toBe("模型正文");
    local.nodes[0]!.metadata!.content = "手工输入";
    const merged = rebaseCanvasLocalEdits(base, remote, local).nodes[0]!.metadata!;
    expect(merged.content).toContain("手工输入");
    expect(merged.assetId).toBe("asset");
});

test("另一端的旧样片缓存不会覆盖已交付成片或恢复样片操作", () => {
    const base = project();
    const bound = { ...base.nodes[0]!, type: "video" as const, metadata: { serverDelivery: true, taskClientOperationId: "upgrade", taskId: "final" } };
    const complete = { ...bound, metadata: { ...bound.metadata, status: "success" as const, videoDraftStage: "final_ready" as const, storageKey: "resource:final", assetId: "movie", generationEffectKeys: ["attach-node:final:node:0"] } };
    const stale = { ...bound, title: "edited", metadata: { ...bound.metadata, status: "loading" as const, storageKey: "resource:draft", videoDraftStage: "final_generating" as const, videoDraftSourceTaskId: "draft", videoDraftResolution: "480p" } };
    expect(retainDeliveredCanvasMedia({ ...base, nodes: [complete] }, { ...base, nodes: [stale] }).nodes).toEqual([{ ...complete, title: "edited" }]);
});

test("多图服务端与浏览器同时交付时保留本地选择的主图和用户已删除的子图", () => {
    const base = project();
    const image = { ...base.nodes[0]!, type: "image" as const, metadata: { taskId: "task", status: "loading" as const } };
    base.nodes = [image];
    const common = { taskId: "task", status: "success" as const, generationEffectKeys: ["attach-node:task:node:0"] };
    const children = ["a", "b", "c"].map((id) => ({ ...image, id, metadata: { ...common, batchRootId: image.id, storageKey: "resource:" + id, assetId: id } }));
    const root = { ...image, metadata: { ...common, storageKey: "resource:a", assetId: "a", isBatchRoot: true, generationOutputCount: 3, batchChildIds: ["a", "b", "c"], primaryImageId: "a" } };
    const selected = { ...root, metadata: { ...root.metadata, primaryImageId: "b", storageKey: "resource:b", assetId: "b", batchChildIds: ["a", "b"] } };
    const merged = rebaseCanvasLocalEdits(base, { ...base, nodes: [root, ...children] }, { ...base, nodes: [selected, ...children.slice(0, 2)] });
    expect(merged.nodes).toEqual([selected, ...children.slice(0, 2)]);
    const stale = rebaseCanvasLocalEdits(undefined, { ...base, nodes: [root, ...children] }, { ...base, nodes: [selected, ...children.slice(0, 2)] });
    expect(stale.nodes).toEqual([root, ...children]);
});

test("无可信基线时，旧缓存中的已接单任务不能复活云端已移除的节点和绑定", () => {
    const remote = project();
    const empty = { ...remote.nodes[0]!, type: "video" as const, metadata: { status: "idle" as const } };
    remote.nodes = [empty];
    const obsolete = { ...empty, metadata: { status: "loading" as const, serverDelivery: true, taskId: "removed", taskClientOperationId: "removed-op" } };
    const stale = { ...remote, nodes: [obsolete, { ...obsolete, id: "removed-video" }] };
    expect(rebaseCanvasLocalEdits(undefined, remote, stale).nodes).toEqual(remote.nodes);
});
