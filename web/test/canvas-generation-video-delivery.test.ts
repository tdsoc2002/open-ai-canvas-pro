import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { buildGenerationTaskNodeResult } from "@/lib/canvas/canvas-generation-task-sync";
import { getActiveUserScope, setActiveUserScope } from "@/lib/user-scope";
import { apiClient } from "@/services/api/request";
import { clearResourceAccessCache } from "@/services/api/resources";
import { projectGenerationTaskResult } from "@/services/project-asset-sync";
import type { GenerationTask } from "@/services/api/task-center";
import { applyCanvasGenerationTaskNodeEffect, canRecoverArchivedCanvasMedia, CanvasGenerationDurableAckError, recoverArchivedCanvasMedia } from "@/services/canvas-generation-consumer";
import * as resourceCache from "@/services/resource-blob-cache";
import { useAssetStore, withAssetStorePersistenceSuppressed } from "@/stores/use-asset-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const originalAdapter = apiClient.defaults.adapter;
const originalAssets = useAssetStore.getState().assets;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
let cacheRead: ReturnType<typeof spyOn<typeof resourceCache, "getCachedResourceBlob">>;

const node: CanvasNodeData = { id: "video-node", title: "视频", type: CanvasNodeType.Video, position: { x: 0, y: 0 }, width: 320, height: 180, metadata: { taskId: "video-task", status: "loading" } };
const task: GenerationTask = {
    id: "video-task",
    type: "canvas_video",
    status: "succeeded",
    prompt: "镜头",
    attempts: 1,
    createdAt: "",
    updatedAt: "",
    resultJson: JSON.stringify({ video: { dataUrl: "https://stale.invalid/video.mp4", storageKey: "resource:generated-video", width: 1920, height: 1080, bytes: 12345, durationMs: 5000, mimeType: "video/mp4" } }),
};

beforeEach(() => {
    clearResourceAccessCache();
    cacheRead = spyOn(resourceCache, "getCachedResourceBlob").mockRejectedValue(new DOMException("Download timed out", "TimeoutError"));
});

afterEach(() => {
    cacheRead.mockRestore();
    apiClient.defaults.adapter = originalAdapter;
    clearResourceAccessCache();
    withAssetStorePersistenceSuppressed(() => useAssetStore.setState({ assets: originalAssets }));
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else delete (globalThis as { window?: unknown }).window;
});

function playbackAdapter(onAccess?: () => void) {
    apiClient.defaults.adapter = async (config) => {
        expect(config.url).toBe("/resources/access");
        const requests = JSON.parse(config.data);
        expect(requests).toEqual([{ resourceId: "generated-video", purpose: "display", variant: "playback" }]);
        onAccess?.();
        return { config, headers: {}, status: 200, statusText: "OK", data: { code: 0, data: { items: [{ access: { url: "https://media.example.test/playback.mp4", delivery: "origin" } }] } } };
    };
}

describe("生成图片与视频交付", () => {
    test("多张云端图片按原顺序识别，只有已完成任务的本地写入异常才可走归档恢复", () => {
        const completed = { ...task, type: "canvas_image", resultJson: JSON.stringify({ images: [{ resourceId: "first" }, { dataUrl: "/api/resources/second/file" }, { storageKey: "resource:third" }] }) };
        expect(projectGenerationTaskResult(completed).outputs?.map((output) => output.providerArtifactRef)).toEqual(["resource:first", "resource:second", "resource:third"]);
        const error = new DOMException("No space", "QuotaExceededError");
        expect(canRecoverArchivedCanvasMedia(completed, new CanvasGenerationDurableAckError(error))).toBe(true);
        expect(canRecoverArchivedCanvasMedia(completed, new Error("permission denied"))).toBe(false);
        expect(canRecoverArchivedCanvasMedia({ ...completed, status: "running" }, error)).toBe(false);
        expect(canRecoverArchivedCanvasMedia({ ...completed, type: "canvas_text" }, error)).toBe(false);
    });

    test("图片回填仅取原任务归档资源，旧地址失效也不下载整图到本地", async () => {
        const completed = { ...task, type: "canvas_image", resultJson: JSON.stringify({ images: [{ resourceId: "photo", dataUrl: "https://stale.invalid/image.png", width: 2448, height: 3264 }] }) };
        apiClient.defaults.adapter = async (config) => {
            expect(config.url).toBe("/resources/access");
            expect(JSON.parse(config.data)[0]).toMatchObject({ resourceId: "photo", purpose: "display" });
            return { config, headers: {}, status: 200, statusText: "OK", data: { code: 0, data: { items: [{ access: { url: "https://media.example.test/image.png", delivery: "origin" } }] } } };
        };
        const result = await buildGenerationTaskNodeResult({ ...node, type: CanvasNodeType.Image }, completed);
        expect(result.metadata).toMatchObject({ storageKey: "resource:photo", content: "https://media.example.test/image.png", status: "success", naturalWidth: 2448, naturalHeight: 3264 });
        expect(cacheRead).not.toHaveBeenCalled();
    });

    test("本地保存失败后不恢复已删除、已换任务或其他画布的节点", async () => {
        const recover = (nodes: CanvasNodeData[], projectId = "canvas") =>
            recoverArchivedCanvasMedia({
                task: { ...task, projectId: "canvas" },
                nodeId: node.id,
                projectId,
                signal: new AbortController().signal,
                nodesRef: { current: nodes },
                setNodes: () => {
                    throw new Error("不能写入已失效的节点");
                },
            });
        expect(await recover([])).toBe(false);
        expect(await recover([{ ...node, metadata: { taskId: "another" } }])).toBe(false);
        expect(await recover([node], "other")).toBe(false);
    });

    for (const video of [
        { resourceId: "generated-video" },
        { resourceId: "generated-video", dataUrl: "https://stale.invalid/video.mp4" },
        { url: "/api/resources/generated-video/file", storageKey: "resource:old" },
        { dataUrl: "/api/resources/generated-video/file?download=1" },
        { dataUrl: "/api/teams/team-a/workspace/resources/generated-video/file" },
        { dataUrl: "https://upstream.invalid/resources/other/file", storageKey: "resource:generated-video" },
    ]) {
        test(`任务回填和素材登记使用同一成片资源，输入 ${JSON.stringify(video)}`, async () => {
            const completed = { ...task, resultJson: JSON.stringify({ video }) };
            expect(projectGenerationTaskResult(completed).outputs?.[0]?.providerArtifactRef).toBe("resource:generated-video");
            playbackAdapter();
            const result = await buildGenerationTaskNodeResult(node, completed);
            expect(result.metadata).toMatchObject({ storageKey: "resource:generated-video", content: "https://media.example.test/playback.mp4", status: "success" });
        });
    }

    test("精简任务只有云端预览地址时，使用资源 ID 登记视频", () => {
        const result = projectGenerationTaskResult({ ...task, resultJson: undefined, previewKind: "video", previewUrl: "/api/resources/generated-video/file?variant=playback" });
        expect(result.outputs?.[0]?.providerArtifactRef).toBe("resource:generated-video");
    });

    test("缺少视频地址且资源标识无效时，不能把空地址当成已生成视频", () => {
        expect(() => projectGenerationTaskResult({ ...task, resultJson: JSON.stringify({ video: { resourceId: "bad/id" } }) })).toThrow("后端任务没有返回视频");
    });

    test("整段缓存超时不影响已持久化视频通过播放地址回填", async () => {
        playbackAdapter();
        const result = await buildGenerationTaskNodeResult(node, task);
        expect(result.metadata).toMatchObject({
            content: "https://media.example.test/playback.mp4",
            storageKey: "resource:generated-video",
            status: "success",
            taskStatus: "succeeded",
            bytes: 12345,
            durationMs: 5000,
            naturalWidth: 1920,
            naturalHeight: 1080,
        });
        expect(cacheRead).not.toHaveBeenCalled();
    });

    test("缺少字节数时保留未知值，不依赖整段下载补齐元数据", async () => {
        playbackAdapter();
        const result = await buildGenerationTaskNodeResult(node, { ...task, resultJson: JSON.stringify({ video: { storageKey: "resource:generated-video" } }) });
        expect(result.metadata).toMatchObject({ bytes: 0, mimeType: "video/mp4", status: "success" });
    });

    for (const message of ["资源不存在或已被删除", "无权访问资源"]) {
        test(`${message}时仍报告失败，不回退任务旧地址`, async () => {
            apiClient.defaults.adapter = async (config) => ({ config, headers: {}, status: 200, statusText: "OK", data: { code: 0, data: { items: [{ error: { msg: message } }] } } });
            await expect(buildGenerationTaskNodeResult(node, task)).rejects.toThrow(message);
            expect(cacheRead).not.toHaveBeenCalled();
        });
    }

    function seedVideoAsset() {
        withAssetStorePersistenceSuppressed(() =>
            useAssetStore.setState({
                assets: [
                    {
                        id: "generated-asset",
                        kind: "video",
                        title: "视频",
                        coverUrl: "",
                        tags: [],
                        createdAt: "",
                        updatedAt: "",
                        data: { url: "https://stale.invalid/video.mp4", storageKey: "resource:generated-video", width: 1920, height: 1080, bytes: 12345, mimeType: "video/mp4" },
                    },
                ],
            }),
        );
    }

    test("播放地址解析期间云端已交付同一个原件，不再改写版本或重复提交", async () => {
        const effectKey = "attach-node:video-task:video-node:0";
        const nodesRef = { current: [node] };
        seedVideoAsset();
        playbackAdapter(() => {
            nodesRef.current = [
                {
                    ...node,
                    metadata: {
                        ...node.metadata,
                        content: "/api/resources/generated-video/file",
                        storageKey: "resource:generated-video",
                        assetId: "generated-asset",
                        status: "success",
                        currentMediaVersionId: "server-version",
                        generationEffectKeys: [effectKey],
                    },
                },
            ];
        });
        await applyCanvasGenerationTaskNodeEffect({
            projectId: "canvas",
            nodeId: node.id,
            task,
            output: { outputIndex: 0, mediaType: "video", materializedAssetId: "generated-asset" },
            effectKey,
            nodesRef,
            setNodes: () => {
                throw new Error("不能重复发布同一成片");
            },
        });
        expect(nodesRef.current[0]?.metadata?.currentMediaVersionId).toBe("server-version");
    });

    test("播放地址解析期间取消后不提交画布或发布成功节点", async () => {
        const controller = new AbortController();
        playbackAdapter(() => controller.abort());
        seedVideoAsset();
        let publications = 0;
        await expect(
            applyCanvasGenerationTaskNodeEffect({
                projectId: "canvas",
                nodeId: node.id,
                task,
                output: { outputIndex: 0, mediaType: "video", materializedAssetId: "generated-asset" },
                effectKey: "attach-node:video-task:video-node:0",
                signal: controller.signal,
                nodesRef: { current: [node] },
                setNodes: () => {
                    publications += 1;
                },
            }),
        ).rejects.toMatchObject({ name: "AbortError" });
        expect(publications).toBe(0);
    });

    test("播放地址解析期间切换账号会保留AbortError", async () => {
        const values = new Map<string, string>();
        Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) } } });
        setActiveUserScope("video-owner");
        playbackAdapter(() => setActiveUserScope("other-owner"));
        await expect(buildGenerationTaskNodeResult(node, task)).rejects.toMatchObject({ name: "AbortError" });
        expect(getActiveUserScope()).toBe("other-owner");
    });
});
