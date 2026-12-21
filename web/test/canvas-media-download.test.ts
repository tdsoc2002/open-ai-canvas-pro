import { describe, expect, mock, spyOn, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "antd";

import { buildImageGenerationNodeTitle } from "@/lib/canvas/canvas-generation-title";
import { buildCanvasMediaDownloadFileName, canvasMediaFileExtension, imageDownloadTaskId, preferredImageDownloadFormat, requestedImageDownload } from "@/lib/canvas/canvas-media-download";
import { taskImagePixels } from "@/lib/canvas/canvas-generation-task-sync";
import * as mediaDownload from "@/lib/canvas/canvas-media-download";
import { useCanvasNodeEditor } from "@/pages/canvas/use-canvas-node-editor";
import * as browser from "@/services/browser-download";
import { defaultConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { getActiveUserScope, setActiveUserScope } from "@/lib/user-scope";
import { ApiError, apiClient } from "@/services/api/request";
import * as taskCenter from "@/services/api/task-center";
import { clearResourceAccessCache, getResourceBlob } from "@/services/api/resources";

test("仅私有图片下载在直连被拒读时尝试一次授权原件，保留取消、权限和账号边界", async () => {
    const previous = apiClient.defaults.adapter;
    const scope = getActiveUserScope();
    setActiveUserScope("download-owner");
    let url = "https://media.example.com/one";
    let request = "cors";
    const requests: string[] = [];
    apiClient.defaults.adapter = async (config) => ({
        config,
        headers: {},
        status: 200,
        statusText: "OK",
        data: { code: 0, data: { items: [{ access: { resourceId: "one", url, delivery: "origin", actualVariant: "original" } }] } },
    });
    const get = spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
        requests.push(String(input));
        if (String(input) === url) {
            expect(options?.credentials).toBe("omit");
            if (request === "denied") return new Response(null, { status: 403 });
            if (request === "aborted") throw new DOMException("cancelled", "AbortError");
            if (request === "switch") setActiveUserScope("different-owner");
            if (request !== "success") throw new TypeError("Failed to fetch");
        } else {
            expect(options?.credentials).toBe("include");
            expect(options?.cache).toBe("no-store");
            expect(options?.redirect).toBe("error");
            if (request === "denied-backup") return new Response(null, { status: 403 });
            if (request === "missing-backup") return new Response(null, { status: 404 });
            if (request === "html-backup") return new Response("<html></html>", { headers: { "Content-Type": "text/html" } });
            if (request === "empty-backup") return new Response(null, { headers: { "Content-Type": "image/png" } });
        }
        return new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/png" } });
    });
    const download = () => getResourceBlob("resource:one", "browser-process", { imageDownload: true });
    try {
        expect((await download())?.size).toBe(3);
        expect(requests).toEqual([url, expect.stringContaining("/resources/one/file?download=1&fallback=1")]);
        request = "denied-backup";
        await expect(download()).rejects.toThrow("403");
        request = "missing-backup";
        await expect(download()).rejects.toThrow("404");
        for (request of ["html-backup", "empty-backup"]) {
            await expect(download()).rejects.toThrow("未能读取有效的图片原件");
        }
        requests.length = 0;
        request = "success";
        expect((await download())?.size).toBe(3);
        request = "denied";
        await expect(download()).rejects.toThrow("403");
        request = "aborted";
        await expect(download()).rejects.toMatchObject({ name: "AbortError" });
        request = "cors";
        await expect(getResourceBlob("resource:one")).rejects.toThrow("Failed to fetch");
        request = "switch";
        await expect(download()).rejects.toMatchObject({ name: "AbortError" });
        expect(requests).toEqual(Array(5).fill(url));
        url = "/api/public/resources/one";
        request = "cors";
        await expect(download()).rejects.toThrow("Failed to fetch");
        expect(requests.length).toBe(6);
    } finally {
        get.mockRestore();
        apiClient.defaults.adapter = previous;
        clearResourceAccessCache();
        setActiveUserScope(scope);
    }
});

function mediaNode(overrides: Partial<CanvasNodeData> = {}): CanvasNodeData {
    return {
        id: "image-1",
        type: CanvasNodeType.Image,
        title: "女明星角色三视图",
        position: { x: 0, y: 0 },
        width: 1024,
        height: 1024,
        metadata: { content: "data:image/png;base64,aW1hZ2U=", mimeType: "image/png", status: "success" },
        ...overrides,
    };
}

function renderDownloadEditor(node: CanvasNodeData, confirm: (options: { onOk: () => void }) => void) {
    const scope = getActiveUserScope();
    const client = new QueryClient();
    const message = { success: mock(() => {}), error: mock(() => {}), warning: mock(() => {}) };
    const app = spyOn(App, "useApp").mockReturnValue({ message, modal: { confirm } } as unknown as ReturnType<typeof App.useApp>);
    let editor!: ReturnType<typeof useCanvasNodeEditor>;
    function Editor() {
        editor = useCanvasNodeEditor({
            config: defaultConfig,
            canvasId: "canvas",
            canvasTitle: "画布",
            nodesRef: { current: [node] },
            setNodes: () => {},
            setSelectedNodeIds: () => {},
            setSelectedConnectionId: () => {},
            setDialogNodeId: () => {},
            setToolbarNodeId: () => {},
            setHoveredNodeId: () => {},
        });
        return null;
    }
    renderToString(createElement(QueryClientProvider, { client }, createElement(Editor)));
    return {
        editor,
        message,
        cleanup() {
            app.mockRestore();
            client.clear();
            setActiveUserScope(scope);
        },
    };
}

test("下载确认或批量签名期间切换账号，不能继续下载旧画布文件", async () => {
    const node = mediaNode({
        metadata: {
            storageKey: "resource:original",
            naturalWidth: 2048,
            naturalHeight: 2048,
            mimeType: "image/png",
            mediaVersions: [{ id: "v1", number: 1, source: "generate", createdAt: "2026-01-01", media: { storageKey: "resource:original" }, generation: { size: "1024x1024" } }],
        },
    });
    let switchAccount = true;
    const confirm = mock(({ onOk }: { onOk: () => void }) => {
        if (switchAccount) setActiveUserScope("new-owner");
        onOk();
    });
    const { editor, message, cleanup } = renderDownloadEditor(node, confirm);
    const convert = spyOn(mediaDownload, "downloadImageConvertedToFormat").mockResolvedValue(undefined);
    const resolve = spyOn(browser, "resolveBrowserMediaDownloadHref").mockImplementation(async () => {
        if (switchAccount) setActiveUserScope("new-owner");
        return "https://media.example.com/private";
    });
    const start = spyOn(browser, "startBrowserDownload").mockImplementation(() => {});
    try {
        setActiveUserScope("old-owner");
        await editor.downloadNodeImage(node);
        expect(confirm).toHaveBeenCalledTimes(1);
        setActiveUserScope("old-owner");
        await editor.downloadNodesMedia([node]);
        expect(resolve).toHaveBeenCalledTimes(1);
        expect([convert.mock.calls.length, start.mock.calls.length]).toEqual([0, 0]);
        expect(message.success).not.toHaveBeenCalled();
        expect(message.error).not.toHaveBeenCalled();
        switchAccount = false;
        setActiveUserScope("old-owner");
        await editor.downloadNodeImage(node);
        expect(convert).toHaveBeenCalledWith(expect.objectContaining({ fileName: expect.stringMatching(/_1024x1024\.png$/), format: "png", size: [1024, 1024] }));
        await editor.downloadNodesMedia([node]);
        expect(start).toHaveBeenCalledWith("https://media.example.com/private", expect.stringMatching(/\.png$/));
        expect(message.success).toHaveBeenCalledTimes(1);
    } finally {
        start.mockRestore();
        resolve.mockRestore();
        convert.mockRestore();
        cleanup();
    }
});

test("下载仅回查当前版本任务，切换账号停止，任务失效后只走原件鉴权", async () => {
    const node = mediaNode({
        metadata: {
            taskId: "next",
            size: "256x256",
            storageKey: "resource:original",
            naturalWidth: 2048,
            naturalHeight: 2048,
            mimeType: "image/png",
            mediaVersions: [{ id: "v1", number: 1, source: "generate", createdAt: "", media: { storageKey: "resource:original" }, generation: { taskId: "first" } }],
        },
    });
    const task = {
        id: "first",
        type: "canvas_image",
        status: "succeeded" as const,
        prompt: "",
        attempts: 1,
        createdAt: "",
        updatedAt: "",
        inputJson: JSON.stringify({ generationParameters: { size: "1024x1024" } }),
        resultJson: JSON.stringify({ images: [{ storageKey: "resource:original" }] }),
    };
    const confirm = mock(({ onOk }: { onOk: () => void }) => onOk());
    const { editor, message, cleanup } = renderDownloadEditor(node, confirm);
    const lookup = spyOn(taskCenter, "queryGenerationTask").mockResolvedValue(task);
    const original = spyOn(browser, "downloadBrowserMedia").mockResolvedValue(undefined);
    const convert = spyOn(mediaDownload, "downloadImageConvertedToFormat").mockResolvedValue(undefined);
    try {
        setActiveUserScope("old-owner");
        lookup.mockImplementationOnce(async () => {
            setActiveUserScope("new-owner");
            return task;
        });
        await editor.downloadNodeImage(node);
        expect([confirm.mock.calls.length, original.mock.calls.length, convert.mock.calls.length]).toEqual([0, 0, 0]);
        expect(message.error).not.toHaveBeenCalled();
        setActiveUserScope("old-owner");
        await editor.downloadNodeImage(node);
        expect(lookup).toHaveBeenCalledWith("first", expect.objectContaining({ signal: expect.any(AbortSignal) }));
        expect(convert).toHaveBeenCalledWith(expect.objectContaining({ storageKey: "resource:original", size: [1024, 1024] }));
        for (const reason of ["not_found", "forbidden"]) {
            lookup.mockRejectedValueOnce(new ApiError("任务已失效", { reason }));
            await editor.downloadNodeImage(node);
        }
        expect(message.warning).toHaveBeenCalledTimes(2);
        expect(original).toHaveBeenCalledWith(expect.objectContaining({ storageKey: "resource:original" }));
        lookup.mockRejectedValueOnce(new ApiError("任务读取失败", { status: 500 }));
        await editor.downloadNodeImage(node);
        expect(message.error).toHaveBeenCalledWith("任务读取失败");
        expect([confirm.mock.calls.length, original.mock.calls.length, convert.mock.calls.length]).toEqual([1, 2, 1]);
    } finally {
        lookup.mockRestore();
        original.mockRestore();
        convert.mockRestore();
        cleanup();
    }
});

describe("canvas media download", () => {
    test("批次封面跟随当前主图，只接受同组且原件相同的任务", () => {
        const a = mediaNode({ id: "a", metadata: { storageKey: "resource:a", batchRootId: "root", taskId: "task-a" } });
        const b = mediaNode({ id: "b", metadata: { storageKey: "resource:b", batchRootId: "root", taskId: "task-b" } });
        const root = mediaNode({ id: "root", metadata: { isBatchRoot: true, primaryImageId: "a", storageKey: "resource:a" } });
        expect(imageDownloadTaskId(a, [])).toBe("task-a");
        expect(imageDownloadTaskId(root, [b, a])).toBe("task-a");
        root.metadata!.primaryImageId = "b";
        expect(imageDownloadTaskId(root, [a, b])).toBeUndefined();
        root.metadata!.storageKey = "resource:b";
        expect(imageDownloadTaskId(root, [a, b])).toBe("task-b");
        b.metadata!.batchRootId = "other";
        expect(imageDownloadTaskId(root, [a, b])).toBeUndefined();
    });

    test("批次封面与旧版本原件相同时也不能复用旧尺寸", () => {
        const root = mediaNode({
            metadata: {
                isBatchRoot: true,
                primaryImageId: "a",
                storageKey: "resource:a",
                naturalWidth: 2048,
                naturalHeight: 2048,
                mimeType: "image/png",
                mediaVersions: [{ id: "old", number: 1, source: "generate", createdAt: "", media: { storageKey: "resource:a" }, generation: { size: "256x256" } }],
            },
        });
        expect(requestedImageDownload(root)).toBeUndefined();
        expect(requestedImageDownload(root, [1024, 1024])?.requested).toBe("1024×1024");
    });

    test("只为缺失尺寸的当前生成版本回查任务，不使用节点最近一次任务或上传图设置", () => {
        const node = mediaNode({
            metadata: {
                taskId: "next",
                storageKey: "resource:a",
                mediaVersions: [{ id: "v", number: 1, source: "generate", createdAt: "", media: { storageKey: "resource:a" }, generation: { taskId: "original" } }],
            },
        });
        const version = node.metadata!.mediaVersions![0]!;
        expect(imageDownloadTaskId(node, [])).toBe("original");
        version.generation!.size = "1024x1024";
        expect(imageDownloadTaskId(node, [])).toBeUndefined();
        delete version.generation!.size;
        version.source = "upload";
        expect(imageDownloadTaskId(node, [])).toBeUndefined();
        version.source = "generate";
        node.metadata!.storageKey = "resource:b";
        expect(imageDownloadTaskId(node, [])).toBeUndefined();
    });

    test("回查尺寸必须有成功任务和匹配的产物，只接受明确像素", () => {
        const task = {
            id: "task-a",
            type: "canvas_image",
            status: "succeeded" as const,
            prompt: "",
            attempts: 1,
            createdAt: "",
            updatedAt: "",
            inputJson: JSON.stringify({ generationParameters: { size: "1024x1024" } }),
            resultJson: JSON.stringify({ images: [{ storageKey: "resource:a" }, { storageKey: "resource:b" }] }),
        };
        const node = mediaNode({ metadata: { storageKey: "resource:b", naturalWidth: 1254, naturalHeight: 1254, size: "512x512" } });
        expect(requestedImageDownload(node, taskImagePixels(task, "resource:b"))?.requested).toBe("1024×1024");
        const archivedOutputs = [{ outputIndex: 0, mediaType: "image" as const, resourceId: "a" }];
        expect(taskImagePixels({ ...task, archivedOutputs, resultJson: JSON.stringify({ image: "resource:a" }) }, "resource:a")).toEqual([1024, 1024]);
        expect(taskImagePixels({ ...task, archivedOutputs }, "resource:b")).toBeUndefined();
        expect(taskImagePixels(task, "resource:other")).toBeUndefined();
        expect(taskImagePixels({ ...task, status: "failed" }, "resource:a")).toBeUndefined();
        expect(taskImagePixels({ ...task, type: "canvas_video" }, "resource:a")).toBeUndefined();
        for (const size of ["1:1", "1K", 1024, "0x0"]) {
            expect(taskImagePixels({ ...task, inputJson: JSON.stringify({ generationParameters: { size } }) }, "resource:a")).toBeUndefined();
        }
    });

    test("只允许按当前生成版本的真实请求等比缩小，不用后来修改的生成设置", () => {
        const node = mediaNode({
            metadata: {
                storageKey: "resource:original",
                size: "2048x2048",
                naturalWidth: 1254,
                naturalHeight: 1254,
                mimeType: "image/png",
                mediaVersions: [{ id: "v1", number: 1, source: "generate", createdAt: "2026-01-01", media: { storageKey: "resource:original" }, generation: { size: "1024x1024" } }],
            },
        });
        expect(requestedImageDownload(node)).toEqual({ size: [1024, 1024], actual: "1254×1254", requested: "1024×1024" });
        const version = node.metadata!.mediaVersions![0]!;
        for (const size of ["1254x1254", "1024x768", "2048x2048", "0x0", "auto", "1:1", "1K"]) {
            version.generation!.size = size;
            expect(requestedImageDownload(node)).toBeUndefined();
        }
        version.generation!.size = "1024x1024";
        for (const patch of [{ storageKey: "resource:changed" }, { mimeType: "image/gif" }, { naturalWidth: undefined }, { mediaVersions: [{ ...version, source: "upload" as const }] }]) {
            expect(requestedImageDownload({ ...node, metadata: { ...node.metadata, ...patch } })).toBeUndefined();
        }
        expect(requestedImageDownload({ ...node, type: CanvasNodeType.Video })).toBeUndefined();
    });

    test("GIF 使用原文件扩展名且不经过静态画布转码", () => {
        const node = mediaNode({ metadata: { content: "data:image/gif;base64,R0lGODlh", mimeType: "image/gif", imageParameters: JSON.stringify({ outputFormat: "gif" }) } });
        expect(buildCanvasMediaDownloadFileName("画布", node, new Date(2026, 10, 17, 12))).toBe("画布_女明星角色三视图_20261117.gif");
        expect(preferredImageDownloadFormat(node)).toBeUndefined();
    });
    test("按画布名、节点名和本地日期生成文件名", () => {
        expect(buildCanvasMediaDownloadFileName("写给阿妈的情书", mediaNode(), new Date(2026, 7, 28, 12))).toBe("写给阿妈的情书_女明星角色三视图_20260828.png");
    });

    test("清理跨平台非法字符且保留中文可读名称", () => {
        const node = mediaNode({ title: "女明星/角色:三视图?" });
        expect(buildCanvasMediaDownloadFileName("写给阿妈的情书|终稿", node, new Date(2026, 7, 28, 12))).toBe("写给阿妈的情书_终稿_女明星_角色_三视图_20260828.png");
    });

    test("截断长名称后不会留下 Windows 不接受的结尾句点", () => {
        const node = mediaNode({ title: `${"a".repeat(79)}.extra` });
        expect(buildCanvasMediaDownloadFileName("画布", node, new Date(2026, 7, 28, 12))).toBe(`画布_${"a".repeat(79)}_20260828.png`);
    });

    test("优先按媒体 MIME 类型确定视频扩展名", () => {
        expect(canvasMediaFileExtension(mediaNode({ type: CanvasNodeType.Video, metadata: { content: "https://example.com/video", mimeType: "video/webm" } }))).toBe("webm");
        expect(canvasMediaFileExtension(mediaNode({ type: CanvasNodeType.Video, metadata: { content: "https://example.com/video", mimeType: "video/quicktime" } }))).toBe("mov");
        expect(canvasMediaFileExtension(mediaNode({ type: CanvasNodeType.Video, metadata: { mimeType: "video/ogg" } }))).toBe("ogv");
        expect(canvasMediaFileExtension(mediaNode({ type: CanvasNodeType.Video, metadata: { mimeType: "video/x-matroska" } }))).toBe("mkv");
    });

    test("音频下载文件名跟随原件 MIME，保留 PCM、WebM 与 M4A 的真实格式", () => {
        for (const [mimeType, extension] of [
            ["audio/pcm", "pcm"],
            ["AUDIO/WEBM; codecs=opus", "webm"],
            ["audio/x-m4a", "m4a"],
            ["audio/vnd.wave", "wav"],
            ["audio/x-flac", "flac"],
        ]) {
            const node = mediaNode({ type: CanvasNodeType.Audio, metadata: { storageKey: "resource:voice", mimeType } });
            expect(buildCanvasMediaDownloadFileName("画布", node).endsWith("." + extension)).toBe(true);
        }
    });

    test("MIME 类型不明确时从远程资源 URL 识别扩展名", () => {
        expect(canvasMediaFileExtension(mediaNode({ metadata: { content: "https://example.com/result.jpeg?token=hidden", mimeType: "image/*" } }))).toBe("jpg");
    });
});

describe("generated image title", () => {
    test("普通节点使用图片编号", () => {
        expect(buildImageGenerationNodeTitle(1, mediaNode({ title: "原图" }))).toBe("图片1");
    });

    test("快捷键复制节点生成后保留 copy 序号", () => {
        const source = mediaNode({ title: "未来城市_copy2", metadata: { copiedFromNodeId: "source" } });
        expect(buildImageGenerationNodeTitle(1, source)).toBe("图片1_copy2");
    });

    test("参数变体生成后保留版本字母", () => {
        const source = mediaNode({ title: "未来城市 · C", metadata: { versionOfNodeId: "source", versionLabel: "C" } });
        expect(buildImageGenerationNodeTitle(1, source)).toBe("图片1 · C");
    });

    test("复制变体和批量输出使用互不重复的标题", () => {
        const source = mediaNode({ title: "未来城市_copy1 · B", metadata: { copiedFromNodeId: "source", versionOfNodeId: "source", versionLabel: "B" } });
        expect([1, 2].map((number) => buildImageGenerationNodeTitle(number, source))).toEqual(["图片1_copy1 · B", "图片2_copy1 · B"]);
    });

    test("下载文件名继承 copy 和版本标识，不再互相重复", () => {
        const now = new Date(2026, 7, 29, 12);
        const copy = mediaNode({ title: buildImageGenerationNodeTitle(1, mediaNode({ title: "未来城市_copy1", metadata: { copiedFromNodeId: "source" } })) });
        const variant = mediaNode({ title: buildImageGenerationNodeTitle(2, mediaNode({ title: "未来城市 · C", metadata: { versionOfNodeId: "source", versionLabel: "C" } })) });
        expect(buildCanvasMediaDownloadFileName("自由画布", copy, now)).toBe("自由画布_图片1_copy1_20260829.png");
        expect(buildCanvasMediaDownloadFileName("自由画布", variant, now)).toBe("自由画布_图片2 · C_20260829.png");
    });
});
