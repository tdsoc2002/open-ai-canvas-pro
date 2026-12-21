import { expect, spyOn, test } from "bun:test";
import { exportCanvasProjects } from "@/lib/canvas/canvas-export";
import { captureUserSession, setActiveUserScope } from "@/lib/user-scope";
import * as files from "@/services/file-storage";
import { fingerprintCanvasImport, importUploadKey, parseCanvasImport, remapImportedProject } from "@/lib/canvas/canvas-import";
import type { CanvasProjectExportItem } from "@/types/canvas-export";

test("导入进度按整包内容识别，重排文件可续传，原件改动或替换清单可区分", async () => {
    const controller = new AbortController();
    const zip = new Map([
        ["a.png", new Blob(["123"])],
        ["projects.json", new Blob(["first"])],
    ]);
    const first = await fingerprintCanvasImport(zip, controller.signal);
    const key = (archive: typeof first) => importUploadKey(archive.files, "a.png", "source", "image/png");
    expect((await fingerprintCanvasImport(new Map([...zip].reverse()), controller.signal)).key).toBe(first.key);
    zip.set("projects.json", new Blob(["other"]));
    const changed = await fingerprintCanvasImport(zip, controller.signal);
    expect(changed.key).not.toBe(first.key);
    expect(key(changed)).toBe(key(first));
    zip.set("a.png", new Blob(["456"]));
    const different = await fingerprintCanvasImport(zip, controller.signal);
    expect(different.key).not.toBe(changed.key);
    expect(key(different)).not.toBe(key(first));
    controller.abort();
    await expect(fingerprintCanvasImport(zip, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
});

test("写入原件前检查整包，按去掉重复提示词后的画布体积判断", () => {
    const content = "x".repeat(2 << 20);
    const zip = new Map([["a.txt", new Blob([content])]]);
    const item = {
        project: { id: "source", nodes: [{ id: "n", type: "text", metadata: { storageKey: "resource:doc", content, prompt: content } }], connections: [] },
        files: [{ storageKey: "resource:doc", path: "a.txt", bytes: content.length, mimeType: "text/plain" }],
    };
    const read = (...projects: unknown[]) => parseCanvasImport(JSON.stringify({ projects }), zip);
    expect(read(item).projects).toHaveLength(1);
    expect(() => read(item, { ...item, project: { ...item.project, nodes: [{ id: "large", type: "text", metadata: { content: content + content } }] } })).toThrow("4 MiB");
    expect(() => read({ ...item, files: [] })).toThrow("缺少画布引用");
    expect(() => read({ ...item, files: [...item.files, ...item.files] })).toThrow("重复");
});

test("重建跨账号导入文件、封面、历史和时间线，保留文本原文和连线", () => {
    const text = "  第一行\n第二行 🌊\r\n";
    const preview = { storageKey: "resource:poster", content: "/api/resources/poster/file" };
    const video = { storageKey: "resource:source", assetId: "old", content: "/api/resources/source/file", videoPreview: preview };
    const input = {
        project: {
            id: "old-canvas",
            nodes: [
                { id: "text", type: "text", metadata: { content: text, prompt: text, storageKey: "resource:doc", assetId: "old-text", taskId: "task", fileUploadId: "old-upload" } },
                { id: "movie", type: "video", metadata: { ...video, taskId: "old-task", assetVersionId: "version", mediaVersions: [{ media: video, generation: { taskId: "old-task" } }] } },
            ],
            timeline: { clips: [{ directMedia: { ...video, kind: "video", url: video.content } }] },
            connections: [{ fromNodeId: "text", toNodeId: "movie" }],
        },
    } as unknown as CanvasProjectExportItem;
    const resources = new Map(["poster", "doc", "source"].map((id) => ["resource:" + id, { storageKey: "resource:new-" + id, url: "/api/resources/new-" + id + "/file" }]));
    const result = remapImportedProject(input, resources);
    const meta = result.nodes[0].metadata;
    expect(meta).toMatchObject({ content: text, storageKey: "resource:new-doc" });
    expect(meta?.prompt).toBeUndefined();
    expect(meta?.fileUploadId).toBeUndefined();
    expect(result.nodes[1].metadata?.videoPreview?.storageKey).toBe("resource:new-poster");
    expect(result.nodes[1].metadata?.mediaVersions?.[0].media.storageKey).toBe("resource:new-source");
    expect(result.timeline?.clips[0].directMedia?.url).toBe("/api/resources/new-source/file");
    expect(result.connections).toEqual(input.project.connections);
    for (const key of ["taskId", "assetId", "assetVersionId", "resource:source", "resource:poster", "resource:doc"]) expect(JSON.stringify(result)).not.toContain(key);
    expect(input.project.nodes[1].metadata?.assetId).toBe("old");
});

test("导入为时间线直连媒体重建存储键，清理源账号素材和失效预览，保留正文", () => {
    const url = "/api/resources/old/file";
    const input = {
        project: {
            nodes: [
                { id: "i", type: "image", metadata: { storageKey: "resource:old", content: url, previewContent: "blob:dead" } },
                { id: "d", type: "drawing", metadata: { drawingPreviewStorageKey: "resource:old", drawingPreviewUrl: url } },
                { id: "t", type: "text", metadata: { content: url, prompt: url } },
            ],
            connections: [],
            timeline: { clips: [{ directMedia: { kind: "image", url, assetId: "old-image" } }, { directMedia: { kind: "text", content: url, assetId: "old-text" } }] },
        },
    } as unknown as CanvasProjectExportItem;
    const target = { storageKey: "resource:fresh", url: "/api/resources/fresh/file" };
    const project = remapImportedProject(input, new Map([["resource:old", target]]));
    expect(project.timeline?.clips[0].directMedia).toEqual({ kind: "image", ...target });
    expect(project.timeline?.clips[1].directMedia).toEqual({ kind: "text", content: url });
    expect(project.nodes[0].metadata?.previewContent).toBeUndefined();
    expect(project.nodes[1].metadata).toMatchObject({ drawingPreviewStorageKey: target.storageKey, drawingPreviewUrl: target.url });
    expect(project.nodes[2].metadata).toEqual({ content: url, prompt: url });
});

test("整包预检拒绝遗漏的时间线原件和重复绘图，不能把失效的上传占位当作可恢复任务", () => {
    const project = { id: "source", nodes: [], connections: [] };
    const read = (patch: object) => parseCanvasImport(JSON.stringify({ projects: [{ project, files: [], ...patch }] }), new Map());
    expect(() => read({ project: { ...project, timeline: { clips: [{ directMedia: { kind: "video", url: "/api/resources/only/file" } }] } } })).toThrow("缺少画布引用");
    expect(() => read({ drawingDocuments: [{ drawingId: "a" }, { drawingId: "a" }] })).toThrow("绘图");
    const item = read({ project: { ...project, nodes: [{ id: "image", type: "image", metadata: { fileUploadId: "old", fileUpload: "uploading", fileUploadProgress: 42 } }] } }).projects[0];
    const meta = remapImportedProject(item, new Map()).nodes[0].metadata;
    expect(meta?.fileUpload).toBeUndefined();
    expect(meta?.fileUploadId).toBeUndefined();
    expect(meta?.fileUploadProgress).toBeUndefined();
});

test("画布导出缺失原件时明确失败，避免生成无法再导入的压缩包", async () => {
    const read = spyOn(files, "getMediaBlob").mockResolvedValue(null);
    try {
        const project = { id: "source", title: "测试", nodes: [{ id: "v", type: "video", metadata: { storageKey: "resource:lost" } }] } as CanvasProjectExportItem["project"];
        await expect(exportCanvasProjects([project])).rejects.toThrow("缺少画布引用");
    } finally {
        read.mockRestore();
    }
});

test("导出读取原件时切换账号，中止旧画布下载", async () => {
    const previous = captureUserSession();
    const read = spyOn(files, "getMediaBlob").mockImplementation(async () => {
        setActiveUserScope("other-export-user");
        return new Blob(["sample"]);
    });
    try {
        const project = { id: "before-switch", nodes: [{ id: "v", type: "video", metadata: { storageKey: "resource:clip" } }] } as CanvasProjectExportItem["project"];
        await expect(exportCanvasProjects([project])).rejects.toMatchObject({ name: "AbortError" });
    } finally {
        read.mockRestore();
        setActiveUserScope(previous.userId);
    }
});

test("后续画布的重复节点或媒体类型错误在整包预检时报错", () => {
    const node = { id: "n", type: "image" };
    const item = { project: { id: "first", nodes: [node], connections: [] }, files: [] };
    const read = (last: object) => parseCanvasImport(JSON.stringify({ projects: [item, { ...item, ...last }] }), new Map([["a", new Blob(["x"])]]));
    expect(() => read({ project: { ...item.project, id: "second", nodes: [node, node] } })).toThrow("节点");
    expect(() => read({ files: [{ path: "a", bytes: 1, storageKey: "resource:x", mimeType: {} }] })).toThrow("媒体清单");
});
