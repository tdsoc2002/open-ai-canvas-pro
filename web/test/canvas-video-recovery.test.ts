import { afterEach, expect, test } from "bun:test";
import { recoveredMediaPayload, unlinkedCanvasMedia } from "@/lib/canvas/canvas-video-recovery";
import { getActiveUserScope, setActiveUserScope } from "@/lib/user-scope";
import { getGenerationOutputAsset } from "@/services/asset-library";
import { apiClient } from "@/services/api/request";
import type { GenerationTask } from "@/services/api/task-center";
import type { CanvasNodeData } from "@/types/canvas";

const originalAdapter = apiClient.defaults.adapter;
const originalScope = getActiveUserScope();
afterEach(() => {
    apiClient.defaults.adapter = originalAdapter;
    setActiveUserScope(originalScope);
});

const task = (id: string): GenerationTask => ({
    id,
    projectId: "board",
    type: "canvas_video",
    status: "succeeded",
    previewKind: "video",
    previewUrl: `/api/resources/${id}/file`,
    archivedOutputs: [{ outputIndex: 0, mediaType: "video", resourceId: id }],
    clientContext: { nodeId: "original" },
    prompt: "scene",
    attempts: 1,
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
});
const asset = {
    id: "video-asset",
    kind: "video" as const,
    title: "result",
    tags: [],
    coverUrl: "",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    metadata: { librarySaved: false, taskId: "replacement" },
    data: { url: "https://expired.invalid/video.mp4", storageKey: "resource:replacement", width: 1280, height: 720, bytes: 5000, mimeType: "video/mp4" },
};

test("旧节点仍有任务 ID、新节点未进快照时均能找回，按资源去掉当前、历史及重复结果", () => {
    const nodes = [
        { type: "video", id: "original", metadata: { storageKey: "resource:first", taskId: "old", mediaVersions: [{ media: { storageKey: "resource:prior" } }] } },
        { type: "video", id: "other", metadata: { content: "/api/resources/elsewhere/file?download=1" } },
    ] as CanvasNodeData[];
    const tasks = [
        task("replacement"),
        { ...task("copy"), clientContext: { nodeId: "lost-copy" } },
        task("first"),
        task("prior"),
        task("elsewhere"),
        { ...task("replacement"), id: "duplicate" },
        { ...task("other"), projectId: "other-board" },
        { ...task("failed"), status: "failed" as const },
        { ...task("image"), type: "canvas_image" },
        { ...task("gone"), archivedOutputs: undefined },
    ];
    expect([...unlinkedCanvasMedia("board", nodes, tasks)]).toEqual([
        ["replacement", task("replacement").archivedOutputs],
        ["copy", task("copy").archivedOutputs],
    ]);
    const restored = recoveredMediaPayload(asset, "replacement")!;
    expect(restored).toMatchObject({ kind: "video", url: "/api/resources/replacement/file", storageKey: "resource:replacement", assetId: asset.id, width: 1280 });
    expect(unlinkedCanvasMedia("board", [...nodes, { ...nodes[0]!, id: "new", metadata: { storageKey: restored.storageKey } }], tasks).size).toBe(1);
    expect(nodes[0]?.metadata?.taskId).toBe("old");
    expect(recoveredMediaPayload(asset, "other")).toBeUndefined();
    expect(recoveredMediaPayload({ ...asset, status: "archived" }, "replacement")).toBeUndefined();
});

test("部分保存失败仍能找回已登记原件且保留上游序号", () => {
    const partial: GenerationTask = { ...task("partial"), status: "failed", canRecoverMedia: true, archivedOutputs: [{ outputIndex: 2, mediaType: "video", resourceId: "third" }] };
    expect(unlinkedCanvasMedia("board", [], [partial]).get("partial")).toEqual(partial.archivedOutputs);
    expect(unlinkedCanvasMedia("board", [], [{ ...partial, mediaStage: "partial", canRecoverMedia: false }]).get("partial")).toEqual(partial.archivedOutputs);
    expect(unlinkedCanvasMedia("board", [], [{ ...partial, status: "cancelled" }]).size).toBe(0);
});
test("换端后从原始序号找回未关联的已结算图片和免费补交图片", () => {
    const nodes = [{ type: "image", id: "first", metadata: { storageKey: "resource:one" } }] as CanvasNodeData[];
    const batch: GenerationTask = {
        ...task("photos"),
        type: "canvas_image",
        status: "failed",
        mediaStage: "partial",
        canRecoverMedia: false,
        archivedOutputs: [
            { outputIndex: 0, mediaType: "image", resourceId: "one" },
            { outputIndex: 2, mediaType: "image", resourceId: "three" },
        ],
    };
    for (const status of ["failed", "running", "queued"] as const) {
        const remote: GenerationTask = { ...batch, status, mediaStage: status === "failed" ? "partial" : "register" };
        expect(
            unlinkedCanvasMedia("board", nodes, [remote])
                .get(batch.id)
                ?.map((item) => item.outputIndex),
        ).toEqual([2]);
    }
    const recovered: GenerationTask = { ...batch, status: "succeeded", mediaStage: "completed", archivedOutputs: [batch.archivedOutputs![0]!, { outputIndex: 1, mediaType: "image", resourceId: "two" }, batch.archivedOutputs![1]!] };
    expect(
        unlinkedCanvasMedia("board", nodes, [recovered])
            .get(batch.id)
            ?.map((item) => item.outputIndex),
    ).toEqual([1, 2]);
});

test("图片节点未进快照且无预览时也可找回，保留素材与尺寸，忽略已存在的历史版本", () => {
    const image = { ...asset, kind: "image" as const, data: { dataUrl: "", storageKey: "resource:photo", width: 2448, height: 3264, bytes: 7000000, mimeType: "image/png" } };
    const completed: GenerationTask = { ...task("photo"), type: "canvas_image", previewKind: undefined, previewUrl: undefined, archivedOutputs: [{ outputIndex: 0, mediaType: "image", resourceId: "photo" }] };
    expect(unlinkedCanvasMedia("board", [], [completed]).get("photo")).toEqual(completed.archivedOutputs);
    const payload = recoveredMediaPayload(image, "photo");
    expect(payload).toMatchObject({ kind: "image", storageKey: "resource:photo", dataUrl: "/api/resources/photo/file", width: 2448, height: 3264, assetId: image.id });
    const nodes = [{ type: "image", id: "other", metadata: { mediaVersions: [{ media: { storageKey: "resource:photo" } }] } }] as CanvasNodeData[];
    expect(unlinkedCanvasMedia("board", nodes, [completed]).size).toBe(0);
    expect(recoveredMediaPayload({ ...image, status: "archived" }, "photo")).toBeUndefined();
});

test("多图任务按原序号分别找回，首图已在画布也不隐藏其他结果，重复资源只展示一次", () => {
    const nodes = [{ type: "image", id: "existing", metadata: { storageKey: "resource:first" } }] as CanvasNodeData[];
    const batch: GenerationTask = {
        ...task("batch"),
        type: "canvas_image",
        previewKind: "image",
        previewUrl: "/api/resources/first/file",
        archivedOutputs: [
            { outputIndex: 0, mediaType: "image", resourceId: "first" },
            { outputIndex: 1, mediaType: "image", resourceId: "second" },
            { outputIndex: 3, mediaType: "image", resourceId: "fourth" },
            { outputIndex: 4, mediaType: "image", resourceId: "second" },
        ],
    };
    const results = unlinkedCanvasMedia("board", nodes, [batch, { ...batch, id: "copy" }]);
    expect([...results]).toEqual([["batch", batch.archivedOutputs!.slice(1, 3)]]);
    expect(unlinkedCanvasMedia("board", [], [{ ...batch, archivedOutputs: [] }]).size).toBe(0);
});

test("找回只读原任务素材，不生成、不改入库状态，账号切换后丢弃迟到响应", async () => {
    let changed = false;
    let calls = 0;
    apiClient.defaults.adapter = async (config) => {
        calls++;
        expect(config.method).toBe("get");
        expect(config.url).toBe("/tasks/replacement/output-asset");
        expect(config.params).toEqual({ resourceId: "replacement" });
        if (changed) setActiveUserScope("new-owner");
        return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data: { asset } } };
    };
    setActiveUserScope("first-owner");
    const result = await getGenerationOutputAsset("replacement", "replacement");
    expect(result.id).toBe(asset.id);
    expect(result.metadata?.librarySaved).toBe(false);
    changed = true;
    await expect(getGenerationOutputAsset("replacement", "replacement")).rejects.toThrow();
    expect(calls).toBe(2);
});
