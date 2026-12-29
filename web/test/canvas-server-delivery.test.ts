import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { App } from "antd";

import { buildNodeGenerationContext } from "@/components/canvas/canvas-node-generation";
import * as capabilities from "@/lib/model-capabilities";
import { createCanvasStateWriter } from "@/lib/canvas/canvas-editor-state";
import * as submission from "@/lib/canvas/canvas-generation-submission";
import { syncGenerationTaskToCanvasStore } from "@/lib/canvas/canvas-generation-task-sync";
import { isCanvasNodeGenerating } from "@/lib/canvas/canvas-node-task-state";
import { isBatchCostUncertain } from "@/lib/canvas/canvas-generation-batch";
import { canvasTaskBindingStatus, markCanvasDeliveryFailure, markCanvasTaskRecoveryUnconfirmed, ownsCanvasTaskUpdate, resetGenerationTaskMetadata } from "@/lib/canvas/canvas-task-state";
import { observeCanvasMediaDelivery, prepareCanvasMediaDelivery, runBoundCanvasTask } from "@/pages/canvas/canvas-generation-delivery";
import { executeImageGeneration } from "@/pages/canvas/canvas-image-generation-executor";
import { executeAudioGeneration, executeVideoDraftUpgrade, executeVideoGeneration } from "@/pages/canvas/canvas-media-generation-executors";
import { useCanvasGenerationExecutor } from "@/pages/canvas/use-canvas-generation-executor";
import { useCanvasGenerationRetry } from "@/pages/canvas/use-canvas-generation-retry";
import { executeTextGeneration } from "@/pages/canvas/canvas-text-generation-executor";
import * as generation from "@/services/api/generation-task";
import * as resources from "@/services/api/resources";
import { saveCanvasDrawing, loadCanvasDrawing, loadCanvasDrawingPreview, loadCanvasDrawingRender } from "@/lib/canvas/canvas-drawing-storage";
import * as assets from "@/services/project-asset-sync";
import * as library from "@/services/asset-library";
import * as emotion from "@/lib/canvas/canvas-emotion";
import * as imageStorage from "@/services/image-storage";
import { recoverArchivedCanvasMedia } from "@/services/canvas-generation-consumer";
import { useAssetStore, withAssetStorePersistenceSuppressed, type ImageAsset } from "@/stores/use-asset-store";
import { ApiError, apiClient } from "@/services/api/request";
import { clearPendingTaskCanvasMutation, createGenerationTask, registerPendingTaskCanvasMutation, waitForCanvasTaskDelivery, type GenerationTask } from "@/services/api/task-center";
import { CanvasSyncPendingError } from "@/lib/canvas/sync-recovery";
import { generationErrorMessage, generationFailureMetadata } from "@/lib/generation-error";
import * as sync from "@/services/user-data-sync";
import { useCanvasStore, withCanvasStorePersistenceSuppressed } from "@/stores/canvas/use-canvas-store";
import { defaultConfig } from "@/stores/use-config-store";
import * as configStore from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const adapter = apiClient.defaults.adapter;
const originalProjects = useCanvasStore.getState().projects;
const originalAssets = useAssetStore.getState().assets;
const node = (id: string, metadata: CanvasNodeData["metadata"] = { status: "loading" }): CanvasNodeData => ({
    id,
    type: CanvasNodeType.Image,
    title: id,
    position: { x: 0, y: 0 },
    width: 320,
    height: 180,
    metadata,
});
const submitted = node("n", { status: "loading", taskId: "task", serverDelivery: true, taskClientOperationId: "op", taskStatus: "succeeded" });
const task: GenerationTask = {
    id: "task",
    type: "canvas_image",
    serverDelivery: true,
    clientOperationId: "op",
    projectId: "canvas",
    status: "succeeded",
    prompt: "风景",
    attempts: 1,
    createdAt: "",
    updatedAt: "",
    canvasDelivery: { state: "confirmed", revision: 12 },
};

afterEach(() => {
    mock.restore();
    withAssetStorePersistenceSuppressed(() => useAssetStore.setState({ assets: originalAssets }));
    apiClient.defaults.adapter = adapter;
    withCanvasStorePersistenceSuppressed(() => useCanvasStore.setState({ projects: originalProjects }));
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else delete (globalThis as { window?: unknown }).window;
});

function editor() {
    const projectId = withCanvasStorePersistenceSuppressed(() => useCanvasStore.getState().createProject("画布"));
    const nodesRef = { current: [node("a"), node("b")] };
    const setNodes = createCanvasStateWriter(nodesRef, () => {});
    return { projectId, nodesRef, setNodes, connectionsRef: { current: [{ id: "edge", fromNodeId: "a", toNodeId: "b" }] } };
}

test("音频保留旧版本试听时不能把模型完成当成新音频已交付", () => {
    const pending = { ...submitted, type: CanvasNodeType.Audio, metadata: { ...submitted.metadata, storageKey: "resource:old", content: "old" } };
    expect(canvasTaskBindingStatus(pending, task)).toBe("loading");
});

test("绘图源文件与渲染图只凭云端节点可重开，旧版本不冒充最新文档", async () => {
    const { projectId } = editor();
    const files = new Map<string, Blob>();
    spyOn(sync, "hasRemoteUserDataSyncSession").mockReturnValue(true);
    spyOn(resources, "uploadResourceFile").mockImplementation(async (file, kind) => {
        files.set("resource:" + kind, file);
        return { id: kind } as resources.RemoteResource;
    });
    spyOn(resources, "getResourceBlob").mockImplementation(async (key) => files.get(key) ?? null);
    const image = new Blob(["preview"], { type: "image/png" });
    const snapshot = { elements: [{ type: "rectangle" }] };
    const saved = await saveCanvasDrawing(projectId, "doc", "excalidraw", snapshot, null, image, { blob: image, width: 40, height: 30, mimeType: image.type, pageId: "p", background: "white" });
    const update = (revision: number) =>
        withCanvasStorePersistenceSuppressed(() =>
            useCanvasStore.getState().updateProject(projectId, { nodes: [{ ...node("n", { drawingDocument: saved.drawingDocument, drawingId: "doc", drawingRevision: revision, drawingUpdatedAt: saved.updatedAt }), type: CanvasNodeType.Drawing }] }),
        );
    update(1);
    expect((await loadCanvasDrawing(projectId, "doc"))?.snapshot).toEqual(snapshot);
    expect(await (await loadCanvasDrawingPreview(projectId, "doc"))?.text()).toBe("preview");
    expect(await loadCanvasDrawingRender(projectId, "doc")).toMatchObject({ storageKey: "resource:image", revision: 1 });
    update(2);
    await expect(loadCanvasDrawing(projectId, "doc")).rejects.toThrow("版本不一致");
});

test("关页后从原任务取表情原图并完成合成，云端回执确认的是加工结果", async () => {
    const canvas = editor();
    const raw = {
        id: "raw",
        kind: "image",
        title: "原图",
        coverUrl: "raw-url",
        tags: [],
        createdAt: "2026-01-01",
        updatedAt: "2026-01-01",
        data: { dataUrl: "raw-url", storageKey: "resource:raw", width: 320, height: 180, bytes: 80, mimeType: "image/png" },
        metadata: { taskId: "task", nodeId: "n" },
    } as ImageAsset;
    const edited = { ...submitted, metadata: { ...submitted.metadata, emotionEdit: { sourceNodeId: "base", editRegion: {}, faceBox: {} } } } as CanvasNodeData;
    canvas.nodesRef.current = [node("base", { status: "success", content: "base-url" }), edited];
    spyOn(sync, "hasRemoteUserDataSyncSession").mockReturnValue(true);
    spyOn(library, "getGenerationOutputAsset").mockResolvedValue(raw);
    spyOn(assets, "assertGenerationAssetsNotDeleted").mockResolvedValue(undefined);
    spyOn(sync, "commitRemoteAssetChange").mockImplementation(async (read) => {
        const asset = await read();
        withAssetStorePersistenceSuppressed(() => useAssetStore.setState({ assets: [asset] }));
    });
    spyOn(imageStorage, "resolveImageUrl").mockResolvedValue("base-url");
    const composite = spyOn(emotion, "compositeEmotionImage").mockResolvedValue("derived-data");
    spyOn(imageStorage, "uploadImage").mockResolvedValue({ url: "derived-url", storageKey: "resource:derived", width: 320, height: 180, bytes: 50, mimeType: "image/png" });
    spyOn(assets, "ensureCanvasNodeAsset").mockResolvedValue({ assetId: "derived-asset", created: true, linkedToProject: false, syncPending: false });
    const saved = spyOn(sync, "saveCanvasNodeBindings").mockResolvedValue(undefined);
    const complete = { ...task, projectId: canvas.projectId, inputJson: JSON.stringify({ metadata: { edit: "emotion", nodeId: "n" } }), resultJson: JSON.stringify({ images: [{ resourceId: "raw" }] }) };
    expect(await recoverArchivedCanvasMedia({ ...canvas, nodeId: "n", task: complete, signal: new AbortController().signal })).toBe(true);
    expect(composite).toHaveBeenCalledTimes(1);
    expect(saved.mock.calls[0][2][0].metadata).toMatchObject({ assetId: "derived-asset", storageKey: "resource:derived", status: "success" });
    expect(await recoverArchivedCanvasMedia({ ...canvas, nodeId: "n", task: complete, signal: new AbortController().signal })).toBe(false);
});

test("样片转成片先保存样片版本，接单后关页仍保留服务端绑定", async () => {
    const canvas = editor();
    const source = { ...node("a", { status: "success", taskId: "draft", storageKey: "resource:draft", videoDraftStage: "draft_ready", videoDraftSourceTaskId: "draft", videoDraftResolution: "480p" }), type: CanvasNodeType.Video };
    canvas.nodesRef.current = [source];
    canvas.connectionsRef.current = [];
    const controller = new AbortController();
    spyOn(capabilities, "videoDraftCapabilityFor").mockReturnValue({ resolution: "480p", finalResolutions: ["1080p"] });
    spyOn(sync, "prepareTaskCanvasMutations").mockResolvedValue(new Map());
    const generate = spyOn(generation, "runBackendGenerationTask").mockImplementation(async (request) => {
        request.onTaskUpdate?.({ ...task, id: "final", type: "canvas_video", clientOperationId: request.clientOperationId, status: "queued" });
        controller.abort();
        throw new DOMException("Aborted", "AbortError");
    });
    const apply = mock(async () => {});
    await withCanvasStorePersistenceSuppressed(() =>
        executeVideoDraftUpgrade(
            {
                projectId: canvas.projectId,
                nodeId: source.id,
                sourceNode: source,
                generationConfig: defaultConfig,
                controller,
                setNodes: canvas.setNodes,
                prepareMediaDelivery: (ids) => prepareCanvasMediaDelivery(canvas, ids),
                bindGenerationTask: (_, accepted) => canvas.setNodes((current) => current.map((item) => ({ ...item, metadata: { ...item.metadata, taskId: accepted.id } }))),
                applyGenerationTaskResult: apply,
                showError: (details) => {
                    throw new Error(details);
                },
            },
            "draft",
            "1080p",
        ),
    );
    const pending = useCanvasStore.getState().openProject(canvas.projectId)?.nodes[0].metadata!;
    expect(pending.taskId).toBeUndefined();
    expect(pending.mediaVersions?.[0].media.storageKey).toBe("resource:draft");
    expect(pending.taskClientOperationId).toBeTruthy();
    expect(generate.mock.calls[0][0]).toMatchObject({ clientOperationId: pending.taskClientOperationId, metadata: { serverDelivery: true, videoDraftSourceTaskId: "draft" } });
    expect(canvas.nodesRef.current[0].metadata).toMatchObject({ videoDraftStage: "final_generating", taskId: "final", status: "loading" });
    expect(apply).not.toHaveBeenCalled();
});

test("批次费用提示区分明确未提交、回执丢失与已提交任务", () => {
    expect(isBatchCostUncertain({ serverDelivery: true, submissionFailed: true, errorDetails: "524" })).toBe(false);
    expect(isBatchCostUncertain({ serverDelivery: true, taskStage: "submission_unknown" })).toBe(true);
    expect(isBatchCostUncertain({ serverDelivery: true, taskId: "task", errorDetails: "524" })).toBe(true);
    expect(isBatchCostUncertain({ serverDelivery: true, taskId: "task", errorDetails: "生成失败" })).toBe(false);
});

test("接单前一次准备全部目标增量操作并在任务创建时夹带，每张子图独立分配操作 ID", async () => {
    const canvas = editor();
    const accepted: Array<number | undefined> = [];
    const prepare = spyOn(sync, "prepareTaskCanvasMutations").mockImplementation(async (id, targets) => {
        const project = useCanvasStore.getState().openProject(id)!;
        expect(project.connections).toEqual(canvas.connectionsRef.current);
        for (const target of targets) {
            expect(project.nodes.find((item) => item.id === target.nodeId)?.metadata).toMatchObject({ status: "loading", taskClientOperationId: target.clientOperationId, serverDelivery: true });
        }
        return new Map(
            targets.map((target) => [
                target.clientOperationId,
                {
                    mutationId: `mut:${target.clientOperationId}`,
                    onAccepted: (revision: number | undefined) => accepted.push(revision),
                    operations: [{ type: "create_node" as const, node: project.nodes.find((item) => item.id === target.nodeId)! }],
                },
            ]),
        );
    });
    const ids = await withCanvasStorePersistenceSuppressed(() => prepareCanvasMediaDelivery(canvas, ["a", "b"]));
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(new Set(ids).size).toBe(2);
    expect(ids).toEqual(canvas.nodesRef.current.map((item) => item.metadata?.taskClientOperationId));

    Object.defineProperty(globalThis, "window", { configurable: true, value: { dispatchEvent: () => true } });
    const postedBodies: Array<Record<string, unknown>> = [];
    apiClient.defaults.adapter = async (config) => {
        postedBodies.push(JSON.parse(config.data));
        return { config, headers: {}, status: 200, statusText: "OK", data: { code: 0, data: { ...task, clientOperationId: ids[0], canvasRevision: 9 } } };
    };
    const created = await createGenerationTask({ projectId: canvas.projectId, type: "canvas_image", prompt: "风景", input: { metadata: { nodeId: "a", clientOperationId: ids[0], serverDelivery: true } } });
    expect(created.canvasRevision).toBe(9);
    expect(accepted).toEqual([9]);
    expect(postedBodies[0]?.canvas).toMatchObject({ mutationId: `mut:${ids[0]}`, operations: [{ type: "create_node", node: { id: "a" } }] });
});

test("目标节点前置准备失败或准备期间目标被替换时阻止提交，重试保留原操作 ID，未提交错误标记为未扣费", async () => {
    const canvas = editor();
    const prepare = spyOn(sync, "prepareTaskCanvasMutations").mockRejectedValueOnce(new Error("未确认"));
    await expect(withCanvasStorePersistenceSuppressed(() => prepareCanvasMediaDelivery(canvas, ["a"], "retry"))).rejects.toThrow("未确认");
    expect(canvas.nodesRef.current[0].metadata?.taskClientOperationId).toBe("retry");
    prepare.mockImplementationOnce(async () => {
        canvas.nodesRef.current = [node("a", { status: "loading", taskClientOperationId: "new" })];
        return new Map([["retry", { mutationId: "stale", operations: [{ type: "create_node" as const, node: node("a") }] }]]);
    });
    await expect(withCanvasStorePersistenceSuppressed(() => prepareCanvasMediaDelivery(canvas, ["a"], "retry"))).rejects.toThrow("节点已切换");

    const unsubmitted = markCanvasDeliveryFailure(node("a", { status: "loading", serverDelivery: true, taskClientOperationId: "retry" }), "retry", { errorDetails: generationErrorMessage(new CanvasSyncPendingError()) }, false);
    expect(unsubmitted.metadata).toMatchObject({ status: "error", submissionFailed: true, errorDetails: "画布仍在同步到云端，本次生成尚未提交，请稍后重新提交" });
});

test("接单前取消或校验失败时释放画布占位，迟到的取消不能清除同操作的新占位", async () => {
    const releases: boolean[] = [];
    const mutation = { mutationId: "pending", operations: [{ type: "create_node" as const, node: node("a") }] };
    spyOn(sync, "prepareTaskCanvasMutations").mockImplementation(async (_id, [{ clientOperationId }]) => new Map([[clientOperationId, { ...mutation, onReleased: (uncertain?: boolean) => releases.push(Boolean(uncertain)) }]]));
    const replacementReleased = mock(() => {});
    const operation = "retry-replaced";
    const run = (runTask: () => Promise<never>, clientOperationId?: string) => {
        const canvas = editor();
        return withCanvasStorePersistenceSuppressed(() =>
            runBoundCanvasTask(canvas, { projectId: canvas.projectId, nodeId: "a", mode: "image", prompt: "风景", config: defaultConfig, clientOperationId }, { bindTask: () => {}, consumeTask: async () => {}, runTask }),
        );
    };
    for (const error of [new DOMException("取消报价", "AbortError"), new Error("参考图不可用")]) {
        await expect(
            run(async () => {
                throw error;
            }),
        ).rejects.toBe(error);
    }
    expect(releases).toEqual([false, false]);
    try {
        await expect(
            run(async () => {
                registerPendingTaskCanvasMutation(operation, mutation, undefined, replacementReleased);
                throw new DOMException("取消报价", "AbortError");
            }, operation),
        ).rejects.toMatchObject({ name: "AbortError" });
        expect(releases).toEqual([false, false, false]);
        expect(replacementReleased).not.toHaveBeenCalled();
    } finally {
        clearPendingTaskCanvasMutation(operation);
    }
    expect(replacementReleased).toHaveBeenCalledTimes(1);
});

test("接单夹带画布操作冲突时自动回退整画布对账重提，网络中断标记为提交结果待确认而非未扣费", async () => {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { dispatchEvent: () => true } });
    const releases: boolean[] = [];
    const mutation = { mutationId: "m-conflict", operations: [{ type: "patch_node", id: "a", patch: { "metadata.status": "loading" }, before: { "metadata.status": "idle" } }] };
    registerPendingTaskCanvasMutation("op-conflict", mutation, undefined, (uncertain) => releases.push(Boolean(uncertain)));
    const fallback = spyOn(sync, "prepareCanvasForGeneration").mockImplementation(async () => {
        expect(releases).toEqual([false]);
    });
    const postedBodies: Array<Record<string, unknown>> = [];
    let attempt = 0;
    apiClient.defaults.adapter = async (config) => {
        attempt += 1;
        const parsed = JSON.parse(config.data);
        postedBodies.push(parsed);
        if (attempt === 1) {
            return { config, headers: {}, status: 409, statusText: "Conflict", data: { code: 409, reason: "canvas_field_conflict", msg: "节点字段冲突" } };
        }
        return { config, headers: {}, status: 200, statusText: "OK", data: { code: 0, data: { ...task, id: "recovered-task", clientOperationId: "op-conflict" } } };
    };
    const created = await createGenerationTask({ projectId: "canvas", type: "canvas_image", prompt: "风景", input: { metadata: { nodeId: "a", clientOperationId: "op-conflict", serverDelivery: true } } });
    expect(created.id).toBe("recovered-task");
    expect(fallback).toHaveBeenCalledWith("canvas", [{ nodeId: "a", clientOperationId: "op-conflict" }]);
    expect(postedBodies).toHaveLength(2);
    expect(postedBodies[0]?.canvas).toBeDefined();
    expect(postedBodies[1]?.canvas).toBeUndefined();

    // POST /tasks 遭遇 502 / 断网时，服务端可能已接单扣费，必须进入 submission_unknown 而不能误标 submissionFailed。
    registerPendingTaskCanvasMutation("op-502", { ...mutation, mutationId: "m-502" }, undefined, (uncertain) => releases.push(Boolean(uncertain)));
    apiClient.defaults.adapter = async () => {
        throw new ApiError("Bad Gateway", { status: 502 });
    };
    let caught: unknown;
    try {
        await createGenerationTask({ projectId: "canvas", type: "canvas_image", prompt: "风景", input: { metadata: { nodeId: "a", clientOperationId: "op-502", serverDelivery: true } } });
    } catch (error) {
        caught = error;
    }
    const uncertainNode = markCanvasDeliveryFailure(node("a", { status: "loading", serverDelivery: true, taskClientOperationId: "op-502" }), "op-502", generationFailureMetadata(caught, "风景"), false);
    expect(uncertainNode.metadata?.taskStage).toBe("submission_unknown");
    expect(uncertainNode.metadata?.submissionFailed).toBeUndefined();
    expect(releases).toEqual([false, true]);
    expect(fallback).toHaveBeenCalledTimes(1);
});

test("重新打开未收到接单回执的节点保留操作 ID，不接收同节点旧任务", () => {
    const waiting = node("n", { status: "loading", taskClientOperationId: "op", serverDelivery: true });
    expect(ownsCanvasTaskUpdate(waiting, task)).toBe(true);
    expect(ownsCanvasTaskUpdate(waiting, { ...task, clientOperationId: "other" })).toBe(false);
    expect(ownsCanvasTaskUpdate(waiting, { ...task, serverDelivery: undefined })).toBe(false);
    expect(ownsCanvasTaskUpdate(submitted, { ...task, id: "other" })).toBe(false);
    expect(markCanvasTaskRecoveryUnconfirmed(waiting, undefined, "等待确认").metadata?.taskClientOperationId).toBe("op");
    const reset = resetGenerationTaskMetadata(submitted.metadata);
    expect(reset.serverDelivery).toBeUndefined();
    expect(ownsCanvasTaskUpdate(node("n", reset), task)).toBe(false);
});

test("生成完成但还没写入画布时锁定再次生成，迟到的失败不能覆盖新尝试或已交付结果", () => {
    expect(isCanvasNodeGenerating(submitted)).toBe(true);
    expect(markCanvasDeliveryFailure(submitted, "other", { errorDetails: "断线" }, false)).toBe(submitted);
    expect(markCanvasDeliveryFailure(submitted, "op", { errorDetails: "断线" }, true)).toBe(submitted);
    const finished = node("n", { ...submitted.metadata, status: "success" });
    expect(ownsCanvasTaskUpdate(finished, task)).toBe(false);
    expect(markCanvasDeliveryFailure(finished, "op", { errorDetails: "断线" }, false)).toBe(finished);
    expect(markCanvasDeliveryFailure(submitted, "op", { errorDetails: "断线" }, false).metadata?.resourceReloadAvailable).toBe(true);
});

test("交付等待只读取原任务，确认后同步云端画布，任务中心不再写回", async () => {
    const nodesRef = { current: [submitted] };
    const refresh = spyOn(sync, "refreshCanvasAfterAgent").mockImplementation(async () => {
        nodesRef.current = [node("n", { ...submitted.metadata, status: "success", storageKey: "resource:cloud" })];
        return undefined;
    });
    Object.defineProperty(globalThis, "window", { configurable: true, value: { setTimeout: (fn: () => void) => queueMicrotask(fn), clearTimeout: () => {} } });
    let calls = 0;
    apiClient.defaults.adapter = async (config) => {
        calls++;
        expect(config.url).toBe("/tasks/task");
        expect(config.method).toBe("get");
        return { config, headers: {}, status: 200, statusText: "OK", data: { code: 0, data: task } };
    };
    await observeCanvasMediaDelivery("canvas", "n", { ...task, canvasDelivery: { state: "pending", revision: 0 } }, nodesRef, new AbortController().signal);
    expect(calls).toBe(1);
    expect(refresh).toHaveBeenCalledWith("canvas", "sync");
    expect(nodesRef.current[0].metadata?.storageKey).toBe("resource:cloud");
    expect(await syncGenerationTaskToCanvasStore(task)).toBe(false);
});

test("用户删除节点、切换操作、原件不可用或关闭页面时不会强制回填", async () => {
    const refresh = spyOn(sync, "refreshCanvasAfterAgent");
    const signal = new AbortController().signal;
    for (const current of [[], [node("n", { ...submitted.metadata, taskClientOperationId: "new" })]]) {
        await observeCanvasMediaDelivery("canvas", "n", task, { current }, signal);
    }
    for (const state of ["recoverable", "unavailable"] as const) {
        await expect(observeCanvasMediaDelivery("canvas", "n", { ...task, canvasDelivery: { state, revision: 0 } }, { current: [submitted] }, signal)).rejects.toThrow("原件");
    }
    await expect(waitForCanvasTaskDelivery({ ...task, canvasDelivery: { state: "pending", revision: 0 } }, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    expect(refresh).not.toHaveBeenCalled();
});

test("服务端确认后本地还有待同步编辑，只提示页面延迟，不判定生成失败", async () => {
    const nodesRef = { current: [submitted] };
    spyOn(sync, "refreshCanvasAfterAgent").mockResolvedValue(undefined);
    const warning = await observeCanvasMediaDelivery("canvas", "n", task, nodesRef, new AbortController().signal);
    expect(warning).toContain("服务端已交付");
    expect(nodesRef.current[0]).toBe(submitted);
});

test.each([
    ["样本音频", "audio/wav", "样本音频.wav"],
    ["片头.final", "audio/x-wav", "片头.final.wav"],
    ["配乐.ogg", "audio/ogg; codecs=opus", "配乐.ogg"],
    ["旁白", "audio/mpeg", "旁白.mp3"],
])("参考音频 %s 的提交文件名与 MIME 一致", async (title, mimeType, name) => {
    const reference = { ...node("a", { status: "success", storageKey: "resource:ref", mimeType }), type: CanvasNodeType.Audio, title };
    const target = { ...node("b"), type: CanvasNodeType.Audio };
    const context = buildNodeGenerationContext("b", [reference, target], [{ id: "edge", fromNodeId: "a", toNodeId: "b" }], "台词", []);
    const prepared = await generation.prepareBackendMediaReference(context.referenceAudios[0]);
    expect(prepared).toMatchObject({ name, type: mimeType, storageKey: "resource:ref" });
});

test.each(["参考素材读取失败", "取消重复提交"])("失败视频再次生成时%s，保留原任务且不滞留提交中", async (scenario) => {
    const model = "td::seedance-2.0";
    const channel = configStore.createModelChannel({
        id: "td",
        scope: "system",
        baseUrl: "/api/td",
        apiKey: "system",
        models: ["seedance-2.0"],
        modelCosts: [{ model: "seedance-2.0", capability: "video", billingMode: "per_second", unitPriceMicrocredits: 1 }],
    });
    spyOn(configStore, "useEffectiveConfig").mockReturnValue({ ...defaultConfig, model, videoModel: model, models: [model], videoModels: [model], channels: [channel] });
    const error = mock(() => {});
    const confirm = mock((options: { onCancel: () => void }) => options.onCancel());
    spyOn(App, "useApp").mockReturnValue({ message: { error }, modal: { confirm } } as unknown as ReturnType<typeof App.useApp>);
    const load = spyOn(sync, "loadPromptMentionedAssets").mockResolvedValue([]);
    if (scenario === "参考素材读取失败") load.mockRejectedValue(new Error(scenario));
    spyOn(submission, "canvasGenerationRequestFingerprint").mockReturnValue("same-input");
    const submit = spyOn(generation, "runBackendGenerationTask").mockRejectedValue(new Error("不应创建新任务"));
    const canvas = editor();
    const failed = {
        ...node("a", { status: "error", taskStatus: "failed", taskId: "old", serverDelivery: true, taskClientOperationId: "old-op", errorDetails: "上次生成失败", lastGenerationRequestFingerprint: "same-input" }),
        type: CanvasNodeType.Video,
    };
    canvas.nodesRef.current = [failed];
    canvas.connectionsRef.current = [];
    let generate!: ReturnType<typeof useCanvasGenerationExecutor>;
    function Editor() {
        generate = useCanvasGenerationExecutor({
            ...canvas,
            addedSkills: [],
            assets: [],
            setConnections: () => {},
            setSelectedNodeIds: () => {},
            setSelectedConnectionId: () => {},
            setDialogNodeId: () => {},
            setRunningNodeId: () => {},
            startGenerationRequest: () => new AbortController(),
            finishGenerationRequest: () => {},
            bindGenerationTask: () => {},
            applyGenerationTaskResult: async () => {},
        });
        return null;
    }
    renderToString(createElement(App, null, createElement(Editor)));
    await generate(failed.id, "video", "清晨");
    expect(load).toHaveBeenCalledTimes(1);
    if (scenario === "参考素材读取失败") expect(error).toHaveBeenCalledWith(scenario);
    else expect(confirm).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
    expect(canvas.nodesRef.current[0].metadata).toEqual(failed.metadata);
    expect(isCanvasNodeGenerating(canvas.nodesRef.current[0])).toBe(false);
});

test("异步音频重试保留连接的参考音频或参考图，不会悄悄改成纯文本任务", async () => {
    const model = "td::seed-audio-1.5";
    const channel = configStore.createModelChannel({
        id: "td",
        scope: "system",
        baseUrl: "/api/td",
        apiKey: "system",
        models: ["seed-audio-1.5"],
        modelCosts: [
            {
                model: "seed-audio-1.5",
                capability: "audio",
                protocol: "tack2ai-audio-tasks",
                billingMode: "fixed_request",
                unitPriceMicrocredits: 1,
                capabilityConfig: { version: 1, audio: { referenceEncoding: "audio-tasks", maxImages: 1, maxAudios: 3, maxReferences: 3 } },
            },
        ],
    });
    spyOn(configStore, "useEffectiveConfig").mockReturnValue({ ...defaultConfig, model, audioModel: model, models: [model], audioModels: [model], channels: [channel] });
    spyOn(sync, "prepareTaskCanvasMutations").mockResolvedValue(new Map());
    const generate = spyOn(generation, "runBackendGenerationTask").mockRejectedValue(new DOMException("Aborted", "AbortError"));
    for (const type of [CanvasNodeType.Audio, CanvasNodeType.Image]) {
        const canvas = editor();
        const reference = { ...node("a", { status: "success", content: "/api/resources/ref/file", storageKey: "resource:ref", mimeType: type === CanvasNodeType.Audio ? "audio/wav" : "image/png" }), type };
        const result = { ...node("b", { model, status: "error", prompt: "清晨", audioMode: type === CanvasNodeType.Audio ? "unified_edit" : "auto" }), type: CanvasNodeType.Audio };
        canvas.nodesRef.current = [reference, result];
        let retry!: ReturnType<typeof useCanvasGenerationRetry>;
        function Editor() {
            retry = useCanvasGenerationRetry({
                ...canvas,
                addedSkills: [],
                assets: [],
                setRunningNodeId: () => {},
                startGenerationRequest: () => new AbortController(),
                finishGenerationRequest: () => {},
                bindGenerationTask: () => {},
                applyGenerationTaskResult: async () => {},
                processImageUpscale: async () => {},
            });
            return null;
        }
        renderToString(createElement(App, null, createElement(Editor)));
        await withCanvasStorePersistenceSuppressed(() => retry(result));
        const input = generate.mock.calls.at(-1)?.[0];
        expect(input?.mode).toBe("audio");
        expect(input?.referenceAudios?.map((item) => item.storageKey)).toEqual(type === CanvasNodeType.Audio ? ["resource:ref"] : []);
        if (type === CanvasNodeType.Audio) expect(input?.referenceAudios?.[0]).toMatchObject({ name: "a.wav", type: "audio/wav" });
        expect(input?.referenceImages?.map((item) => item.storageKey)).toEqual(type === CanvasNodeType.Image ? ["resource:ref"] : []);
    }
});

for (const type of [CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Text, CanvasNodeType.Audio] as const) {
    test(`${type} 接单前保护旧版本，等待云端确认后才提交，关页只停止观察`, async () => {
        const canvas = editor();
        const source = { ...node("a", type === CanvasNodeType.Text ? { status: "loading" } : { status: "success", taskId: "old", storageKey: "resource:old", content: "/api/resources/old/file" }), type };
        canvas.nodesRef.current = [source];
        canvas.connectionsRef.current = [];
        const controller = new AbortController();
        const noop = () => {};
        let unlock!: () => void;
        const saved = new Promise<void>((resolve) => {
            unlock = resolve;
        });
        const preflight = spyOn(sync, "prepareTaskCanvasMutations").mockImplementation(async () => {
            await saved;
            return new Map();
        });
        const generate = spyOn(generation, "runBackendGenerationTask").mockImplementation(async (request) => {
            const accepted = { ...task, id: "accepted", clientOperationId: request.clientOperationId, status: "queued" as const };
            request.onTaskUpdate?.(accepted);
            controller.abort();
            throw new DOMException("Aborted", "AbortError");
        });
        const apply = mock(async () => {});
        const execute = { image: executeImageGeneration, video: executeVideoGeneration, audio: executeAudioGeneration, text: executeTextGeneration }[type];
        const promise = withCanvasStorePersistenceSuppressed(() =>
            execute({
                projectId: canvas.projectId,
                nodeId: source.id,
                sourceNode: source,
                canvasNodes: canvas.nodesRef.current,
                canvasConnections: [],
                prompt: "风景",
                effectivePrompt: "风景",
                generationConfig: { ...defaultConfig, count: "1" },
                generationContext: buildNodeGenerationContext(source.id, canvas.nodesRef.current, [], "风景", []),
                controller,
                editingTextNode: false,
                styleMetadata: {},
                skillMetadata: {},
                setNodes: canvas.setNodes,
                setConnections: createCanvasStateWriter(canvas.connectionsRef, noop),
                setSelectedNodeIds: noop,
                setSelectedConnectionId: noop,
                setDialogNodeId: noop,
                startGenerationRequest: () => controller,
                finishGenerationRequest: noop,
                registerPendingNodeIds: noop,
                bindGenerationTask: (id, accepted) => canvas.setNodes((current) => current.map((item) => (item.id === id ? { ...item, metadata: { ...item.metadata, taskId: accepted.id } } : item))),
                applyGenerationTaskResult: apply,
                showError: (error) => {
                    throw new Error(error);
                },
                prepareMediaDelivery: (ids) => prepareCanvasMediaDelivery(canvas, ids),
            }),
        );
        expect(preflight).toHaveBeenCalledTimes(1);
        expect(generate).not.toHaveBeenCalled();
        const pending = useCanvasStore.getState().openProject(canvas.projectId)?.nodes[0].metadata!;
        expect(pending.taskId).toBeUndefined();
        if (type !== CanvasNodeType.Text) expect(pending.mediaVersions?.find((version) => version.id === pending.currentMediaVersionId)?.media.storageKey).toBe("resource:old");
        unlock();
        await promise.catch((error) => {
            if (error.name !== "AbortError") throw error;
        });
        expect(generate).toHaveBeenCalledTimes(1);
        expect(generate.mock.calls[0][0]).toMatchObject({ clientOperationId: pending.taskClientOperationId, metadata: { nodeId: "a", serverDelivery: true } });
        expect(canvas.nodesRef.current[0].metadata).toMatchObject({ status: "loading", taskId: "accepted" });
        expect(apply).not.toHaveBeenCalled();
    });
}
