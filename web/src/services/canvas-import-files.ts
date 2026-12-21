import { nanoid } from "nanoid";
import { canvasNodeToAsset } from "@/lib/canvas/canvas-node-asset";
import { ensureCanvasNodeAsset } from "@/services/project-asset-sync";
import { useAssetStore } from "@/stores/use-asset-store";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { importUploadKey, type ImportedResource } from "@/lib/canvas/canvas-import";
import { assertCurrentUserSession, type UserSessionSnapshot } from "@/lib/user-scope";
import { resourceFileUrl, resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import { setMediaBlob } from "@/services/file-storage";
import { setImageBlob } from "@/services/image-storage";
import { primeResourceBlobCache } from "@/services/resource-blob-cache";
import type { CanvasExportAsset } from "@/types/canvas-export";

export async function importCanvasFiles(files: CanvasExportAsset[], zip: ReadonlyMap<string, Blob>, session: UserSessionSnapshot, fileHashes: ReadonlyMap<string, string> | undefined, completed: () => void) {
    const resources = new Map<string, ImportedResource>();
    let index = 0;
    let failure: unknown;
    const worker = async () => {
        while (index < files.length && !failure) {
            const entry = files[index++];
            try {
                assertCurrentUserSession(session);
                const raw = zip.get(entry.path)!;
                const mime = entry.mimeType || raw.type || "application/octet-stream";
                const blob = raw.slice(0, raw.size, mime);
                const kind = mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "file";
                if (fileHashes) {
                    const idempotencyKey = importUploadKey(fileHashes, entry.path, entry.storageKey, mime);
                    const resource = await uploadResourceFile(blob, kind, { fileName: entry.path.split("/").pop(), idempotencyKey, expectedUserId: session.scope, signal: session.signal });
                    assertCurrentUserSession(session);
                    const storageKey = resourceStorageKey(resource.id);
                    resources.set(entry.storageKey, { storageKey, url: resourceFileUrl(resource.id) });
                    await primeResourceBlobCache(storageKey, blob).catch((error) => console.warn("导入原件已保存，预热本地缓存失败", error));
                } else {
                    const storageKey = `${kind}:import:${nanoid()}`;
                    const url = await (kind === "image" ? setImageBlob : setMediaBlob)(storageKey, blob);
                    resources.set(entry.storageKey, { storageKey, url });
                }
                assertCurrentUserSession(session);
                completed();
            } catch (error) {
                failure ??= error;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(files.length, 4) }, worker));
    if (failure) throw failure;
    return resources;
}

export async function registerImportedCanvasAssets(prepared: CanvasProject, importedProjectId: string, domainProjectId: string | undefined, session: UserSessionSnapshot) {
    let linksPending = false;
    const remappedNodes = prepared.nodes.slice();
    let remappedTimeline = prepared.timeline;
    const assetIdByStorageKey = new Map<string, string>();
    const registerAsset = async (node: CanvasNodeData) => {
        assertCurrentUserSession(session);
        if (!domainProjectId) {
            // 首次保存画布时会批量确认引用。逐条远程保存会把同一次故障累计成多轮退避。
            const asset = canvasNodeToAsset(node, { canvasId: importedProjectId, source: "canvas-upload" });
            if (!asset) throw new Error("导入节点缺少素材内容");
            return useAssetStore.getState().addAsset(asset);
        }
        const result = await ensureCanvasNodeAsset({ canvasId: importedProjectId, domainProjectId, node, source: "canvas-upload", signal: session.signal });
        assertCurrentUserSession(session);
        // 暂时离线时保留已登记的本机素材 ID，统一同步会在写画布前确认每个引用。
        if (result.syncPending) linksPending = true;
        return result.assetId;
    };
    for (let index = 0; index < remappedNodes.length; index += 1) {
        const node = remappedNodes[index];
        const isMedia = node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio;
        const storageKey = node.metadata?.storageKey || "";
        if (isMedia ? !storageKey && !node.metadata?.content : node.type !== CanvasNodeType.Text || !storageKey || !node.metadata?.content) continue;
        let assetId = storageKey ? assetIdByStorageKey.get(storageKey) : undefined;
        if (!assetId) {
            assetId = await registerAsset(node);
            if (storageKey) assetIdByStorageKey.set(storageKey, assetId);
        }
        remappedNodes[index] = { ...node, metadata: { ...node.metadata, assetId } };
    }
    if (remappedTimeline) {
        const clips: typeof remappedTimeline.clips = [];
        for (const clip of remappedTimeline.clips) {
            const media = clip.directMedia;
            const content = media?.url || media?.dataUrl || media?.content || "";
            if (!media || media.assetId || !media.storageKey || !content || media.kind === "text") {
                clips.push(clip);
                continue;
            }
            let assetId = assetIdByStorageKey.get(media.storageKey);
            if (!assetId) {
                const type = media.kind === "audio" ? CanvasNodeType.Audio : media.kind === "video" ? CanvasNodeType.Video : CanvasNodeType.Image;
                const node: CanvasNodeData = {
                    id: media.id,
                    type,
                    title: media.title,
                    position: { x: 0, y: 0 },
                    width: media.width || 320,
                    height: media.height || (type === CanvasNodeType.Audio ? 120 : 240),
                    metadata: { content, storageKey: media.storageKey, naturalWidth: media.width, naturalHeight: media.height, durationMs: media.durationMs, bytes: media.bytes, mimeType: media.mimeType },
                };
                assetId = await registerAsset(node);
                assetIdByStorageKey.set(media.storageKey, assetId);
            }
            clips.push({ ...clip, directMedia: { ...media, assetId } });
        }
        remappedTimeline = { ...remappedTimeline, clips };
    }
    return { nodes: remappedNodes, timeline: remappedTimeline, linksPending };
}
