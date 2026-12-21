import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { rebaseCanvasBatchInputSignatures } from "@/lib/canvas/canvas-batch-input-signature";
import { assertCanvasPayloadFits } from "@/lib/canvas/canvas-payload-size";
import { migrateCanvasNodeModel } from "@/lib/canvas/migrate-canvas-node-model";
import { resetGenerationTaskMetadata } from "@/lib/canvas/canvas-task-state";
import { archiveMediaStorageKey, archiveReferenceKeyFields, referencedStorageKeys } from "@/lib/media-package";
import { resourceIdFromFileUrl, resourceStorageKey } from "@/services/api/resources";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { CanvasExportFile, CanvasProjectExportItem } from "@/types/canvas-export";

export type ImportedResource = { storageKey: string; url: string };

// 逐块读取，避免并行复制大文件。把清单、绘图和原件一起计入包标识，文件名或源账号的 ID 不能证明内容相同。
export async function fingerprintCanvasImport(zip: ReadonlyMap<string, Blob>, signal: AbortSignal) {
    const files = new Map<string, string>();
    for (const path of [...zip.keys()].sort()) {
        const hash = sha256.create();
        const reader = zip.get(path)!.stream().getReader();
        try {
            for (;;) {
                signal.throwIfAborted();
                const { done, value } = await reader.read();
                if (done) break;
                hash.update(value);
            }
        } finally {
            reader.releaseLock();
        }
        files.set(path, bytesToHex(hash.digest()));
    }
    const key = "yingce:canvas-import-pending:" + bytesToHex(sha256(JSON.stringify([...files])));
    return { key, files };
}

export function importUploadKey(files: ReadonlyMap<string, string>, path: string, storageKey: string, mime: string) {
    const digest = files.get(path);
    if (!digest) throw new Error("缺少导入原件指纹");
    return "canvas-import:" + bytesToHex(sha256(JSON.stringify([storageKey, mime, digest])));
}

// 整包预检先于任何外部写入。旧包里上传文本的重复 prompt 在计量前去掉。
export function parseCanvasImport(json: string, zip: ReadonlyMap<string, Blob>): CanvasExportFile {
    const data = JSON.parse(json) as CanvasExportFile;
    if (!Array.isArray(data?.projects) || !data.projects.length) throw new Error("projects.json 中缺少画布列表");
    for (const item of data.projects) {
        if (!Array.isArray(item?.project?.nodes) || !Array.isArray(item.project.connections)) throw new Error("画布缺少有效的节点或连线列表");
        const nodeIds = new Set<string>();
        for (const node of item.project.nodes) {
            if (typeof node?.id !== "string" || !node.id.trim() || nodeIds.has(node.id)) throw new Error("画布节点标识缺失或重复，请重新导出");
            nodeIds.add(node.id);
        }
        item.project = migrateCanvasNodeModel(item.project);
        if (!Array.isArray(item.files)) throw new Error(`画布「${item.project.title || "未命名画布"}」的媒体清单无效`);
        const keys = new Set<string>();
        for (const entry of item.files) {
            const blob = zip.get(entry?.path);
            if (!blob) throw new Error(`压缩包缺少媒体文件：${entry?.path || "未知文件"}`);
            if (typeof entry.storageKey !== "string" || !entry.storageKey.trim() || keys.has(entry.storageKey) || (entry.mimeType != null && typeof entry.mimeType !== "string") || blob.size !== entry.bytes)
                throw new Error("压缩包媒体清单重复、格式错误或文件大小不符，请重新导出");
            keys.add(entry.storageKey);
        }
        if ([...referencedStorageKeys(item.project)].some((key) => !keys.has(key))) throw new Error("压缩包缺少画布引用的原件，请在源账号补齐后重新导出");
        const drawingIds = new Set<string>();
        for (const doc of item.drawingDocuments ?? []) {
            if (!doc?.drawingId || drawingIds.has(doc.drawingId)) throw new Error("压缩包绘图标识缺失或重复，请重新导出");
            drawingIds.add(doc.drawingId);
            if ((doc.previewPath && !zip.has(doc.previewPath)) || (doc.generationRender && !zip.has(doc.generationRender.path))) throw new Error("压缩包缺少绘图预览或渲染文件");
        }
        assertCanvasPayloadFits(remapImportedProject(item, new Map()));
    }
    return data;
}

// ZIP 内的原件、视频封面、历史版本、时间线和引用可能共用资源。只改资源字段，不能替换用户正文或提示词。
export function remapImportedProject(item: CanvasProjectExportItem, resources: ReadonlyMap<string, ImportedResource>): CanvasProject {
    const project = structuredClone(item.project);
    const engines = new Map(item.drawingDocuments?.map((doc) => [doc.drawingId, doc.engine ?? "tldraw"]));
    for (const node of project.nodes) {
        let meta = node.metadata;
        if (!meta) continue;
        if (node.type === "drawing" && meta.drawingId) meta.drawingEngine = engines.get(meta.drawingId) ?? meta.drawingEngine ?? "tldraw";
        if (meta.taskId || meta.taskClientOperationId || meta.storageKey || meta.fileUpload || meta.fileUploadId) {
            meta = resetGenerationTaskMetadata(meta, meta.storageKey || meta.content ? "success" : "idle");
            delete meta.generationEffectKeys;
            delete meta.fileUploadId;
            delete meta.fileUploadBindingPending;
            delete meta.fileUpload;
            delete meta.fileUploadErrorCode;
            delete meta.fileUploadProgress;
            delete meta.fileUploadName;
        }
        delete meta.assetId;
        delete meta.assetVersionId;
        if (node.type === "text" && meta.storageKey && meta.prompt === meta.content) delete meta.prompt;
        for (const version of meta.mediaVersions ?? []) {
            delete version.media.assetId;
            if (version.generation) delete version.generation.taskId;
        }
        node.metadata = meta;
    }
    for (const clip of project.timeline?.clips ?? []) if (clip.directMedia) delete clip.directMedia.assetId;
    const visit = (value: unknown, text = false) => {
        if (!value || typeof value !== "object") return;
        const record = value as Record<string, unknown>;
        const isText = text || record.kind === "text";
        const key = archiveMediaStorageKey(record);
        const mapped = key && resources.get(key);
        if (mapped) {
            record.storageKey = mapped.storageKey;
            delete record.assetId;
            delete record.assetVersionId;
            if (!isText && "content" in record) record.content = mapped.url;
            if ("url" in record) record.url = mapped.url;
            if ("dataUrl" in record) record.dataUrl = mapped.url;
        }
        for (const [field, child] of Object.entries(record)) {
            if (child && typeof child === "object") {
                visit(child, field === "metadata" && record.type === "text");
                continue;
            }
            if (typeof child !== "string") continue;
            if (archiveReferenceKeyFields.has(field)) {
                record[field] = resources.get(child)?.storageKey ?? child;
            } else if (["url", "dataUrl", "previewContent", "coverUrl", "previewUrl", "drawingPreviewUrl"].includes(field) || (field === "content" && !isText)) {
                const id = resourceIdFromFileUrl(child);
                const target = id ? resources.get(resourceStorageKey(id)) : undefined;
                if (target) record[field] = target.url;
                else if (child.startsWith("blob:") && (!mapped || child !== mapped.url)) delete record[field];
            }
        }
    };
    visit(project);
    const keys = new Map(Array.from(resources, ([key, target]) => [key, target.storageKey]));
    return rebaseCanvasBatchInputSignatures(item.project, project, keys);
}
