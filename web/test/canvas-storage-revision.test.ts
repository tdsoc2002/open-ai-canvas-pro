import { expect, test } from "bun:test";

import { parseCanvasStorageDocument, rebaseCanvasProjects, serializeCanvasStorageDocument } from "@/lib/canvas/canvas-storage-revision";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const node = (metadata: CanvasNodeData["metadata"]): CanvasNodeData => ({
    id: "image",
    type: CanvasNodeType.Image,
    title: "Image",
    position: { x: 0, y: 0 },
    width: 320,
    height: 240,
    metadata,
});

const project = (image: CanvasNodeData): CanvasProject => ({
    id: "canvas",
    title: "Canvas",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    nodes: [image],
    connections: [],
    chatSessions: [],
    activeChatId: null,
    backgroundMode: "dots",
    showImageInfo: false,
    viewport: { x: 0, y: 0, k: 1 },
    previsScenes: [],
});

function rebaseNode(base: CanvasNodeData, local: CanvasNodeData, durable = base) {
    const document = parseCanvasStorageDocument(serializeCanvasStorageDocument(parseCanvasStorageDocument(null, [project(durable)])));
    return rebaseCanvasProjects({ document, baseProjects: [project(base)], localProjects: [project(local)], baseRevision: 0 });
}

test("同一基线上的离线编辑与另一个窗口的回执交错落盘，始终保留新基线和两份编辑", () => {
    const base = { ...project(node({})), revision: 4, remoteContentHash: "hash4" };
    const offline = { ...base, title: "离线编辑" };
    const confirmed = { ...base, revision: 5, remoteContentHash: "hash5", nodes: [{ ...base.nodes[0]!, title: "在线编辑" }] };
    for (const [local, durable] of [
        [offline, confirmed],
        [confirmed, offline],
    ] as const) {
        const document = parseCanvasStorageDocument(null, [durable]);
        const result = rebaseCanvasProjects({ document, baseProjects: [base], localProjects: [local], baseRevision: 1 });
        expect(result.document.state.projects[0]).toMatchObject({ revision: 5, remoteContentHash: "hash5", title: offline.title, nodes: confirmed.nodes });
    }
    const unknown = { ...offline, remoteContentHash: undefined };
    const document = parseCanvasStorageDocument(null, [unknown]);
    expect(rebaseCanvasProjects({ document, baseProjects: [base], localProjects: [confirmed], baseRevision: 1 }).document.state.projects[0]?.remoteContentHash).toBeUndefined();
});

test("双图交付回读的子图顺序参与落盘，不覆盖其他标签的字段或排序", () => {
    const root = node({ batchChildIds: ["a", "b"] });
    const a = { ...node({ batchRootId: root.id }), id: "a" };
    const b = { ...a, id: "b" };
    const base = { ...project(root), revision: 8, nodes: [root, a, b] };
    const local = { ...base, revision: 9, nodes: [root, b, a] };
    const editedA = { ...a, title: "另一端的名称" };
    const save = (draft: CanvasProject, nodes: CanvasNodeData[]) => {
        const document = parseCanvasStorageDocument(null, [{ ...base, nodes }]);
        return rebaseCanvasProjects({ document, baseProjects: [base], localProjects: [draft], baseRevision: 0 }).document.state.projects[0]!.nodes;
    };
    expect(save(local, [root, editedA, b])).toEqual([root, b, editedA]);
    expect(save({ ...base, title: "只改名" }, [b, root, editedA])).toEqual([b, root, editedA]);
    expect(save(local, [b, root, editedA])).toEqual([b, root, editedA]);
    expect(save(local, [root, editedA])).toEqual([root, editedA]);
    expect(save({ ...base, nodes: [root, b] }, [root, editedA, b])).toEqual([root, editedA, b]);
});

test("generated image merges after JSON storage omits undefined pending resource and task fields", () => {
    const before = node({ taskId: "task", status: "loading", taskStage: "正在应用结果", content: undefined, storageKey: undefined, assetId: undefined, taskProgress: undefined, taskCompletedAt: undefined });
    const completed = {
        ...before,
        metadata: { ...before.metadata, status: "success" as const, content: "/image.png", storageKey: "resource:image", assetId: "asset", taskProgress: 100, taskCompletedAt: "2026-01-01T00:00:01Z", generationEffectKeys: ["attach-node:task:image:0"] },
    };

    const durable = { ...before, metadata: { ...before.metadata, taskStage: "正在生成" } };
    const result = rebaseNode(before, completed, durable);

    expect(result.conflicts).toEqual([]);
    expect(result.document.state.projects[0]!.nodes[0]).toEqual({ ...completed, metadata: { ...completed.metadata, taskStage: "正在生成" } });
});

test("undefined fields on a stale local snapshot preserve durable resource edits", () => {
    const before = node({ taskId: "task", storageKey: undefined, assetId: undefined });
    const local = { ...before, title: "Renamed", metadata: { taskId: "task", prompt: "Local prompt" } };
    const durable = node({ taskId: "task", storageKey: "resource:remote", assetId: "remote-asset" });

    const result = rebaseNode(before, local, durable);

    expect(result.conflicts).toEqual([]);
    expect(result.document.state.projects[0]!.nodes[0]).toMatchObject({ title: "Renamed", metadata: { ...durable.metadata, prompt: "Local prompt" } });
});

test("clearing optional fields with undefined matches an already persisted deletion", () => {
    const before = node({ taskId: "task", errorDetails: "Previous error", resourceReloadAvailable: true });
    const cleared = node({ taskId: "task", errorDetails: undefined, resourceReloadAvailable: undefined });

    const durable = { ...cleared, metadata: { ...cleared.metadata, prompt: "Updated prompt" } };
    const result = rebaseNode(before, cleared, durable);

    expect(result.conflicts).toEqual([]);
    expect(result.document.state.projects[0]!.nodes[0]!.metadata?.errorDetails).toBeUndefined();
    expect(result.document.state.projects[0]!.nodes[0]!.metadata?.resourceReloadAvailable).toBeUndefined();
});

test("clearing optional fields preserves a genuine concurrent edit as a conflict", () => {
    const before = node({ taskId: "task", errorDetails: "Previous error" });
    const local = node({ taskId: "task", errorDetails: undefined });
    const durable = node({ taskId: "task", errorDetails: "Concurrent error" });

    const result = rebaseNode(before, local, durable);

    expect(result.conflicts).toContainEqual({ kind: "node", id: "image", projectId: "canvas", reason: "concurrent-update" });
    expect(result.document.state.projects[0]!.nodes[0]!.metadata?.errorDetails).toBe("Concurrent error");
});

test("assigning different resources from an undefined baseline remains a conflict", () => {
    const before = node({ taskId: "task", storageKey: undefined });
    const local = node({ taskId: "task", storageKey: "resource:local" });
    const durable = node({ taskId: "task", storageKey: "resource:remote" });

    const result = rebaseNode(before, local, durable);

    expect(result.conflicts).toContainEqual({ kind: "node", id: "image", projectId: "canvas", reason: "concurrent-update" });
    expect(result.document.state.projects[0]!.nodes[0]!.metadata?.storageKey).toBe("resource:remote");
});

test("updating a resource concurrently deleted from storage remains a conflict", () => {
    const before = node({ taskId: "task", storageKey: "resource:before" });
    const local = node({ taskId: "task", storageKey: "resource:local" });
    const durable = node({ taskId: "task" });

    const result = rebaseNode(before, local, durable);

    expect(result.conflicts).toContainEqual({ kind: "node", id: "image", projectId: "canvas", reason: "concurrent-update" });
});

test("a generation target deleted while the task was running still reports a deletion conflict", () => {
    const before = node({ taskId: "task", status: "loading", storageKey: undefined });
    const completed = node({ taskId: "task", status: "success", storageKey: "resource:image" });
    const document = parseCanvasStorageDocument(null, [{ ...project(before), nodes: [] }]);
    document.tombstones.nodes.canvas = { image: 1 };

    const result = rebaseCanvasProjects({ document, baseProjects: [project(before)], localProjects: [project(completed)], baseRevision: 0 });

    expect(result.conflicts).toContainEqual({ kind: "node", id: "image", projectId: "canvas" });
});
