import { canvasAssetHandoffPayloads } from "@/lib/canvas/canvas-asset-handoff";
import { resourceFileUrl, resourceIdFromFileUrl, resourceIdFromStorageKey } from "@/services/api/resources";
import type { ArchivedTaskOutput, GenerationTask } from "@/services/api/task-center";
import type { Asset } from "@/stores/use-asset-store";
import type { CanvasMediaVersionMedia, CanvasNodeData } from "@/types/canvas";

export function canvasMediaResourceIds(nodes: CanvasNodeData[]) {
    const seen = new Set<string>();
    const include = (media?: CanvasMediaVersionMedia) => {
        const id = resourceIdFromStorageKey(media?.storageKey) || resourceIdFromFileUrl(media?.content);
        if (id) seen.add(id);
    };
    for (const node of nodes) {
        if (node.type !== "video" && node.type !== "image" && node.type !== "audio") continue;
        include(node.metadata);
        for (const version of node.metadata?.mediaVersions || []) include(version.media);
    }
    return seen;
}

/** 预览只代表一张图，且可能仍指向已删除的素材。找回仅使用服务端核实的原始输出。 */
export function unlinkedCanvasMedia(projectId: string, nodes: CanvasNodeData[], tasks: GenerationTask[]) {
    const results = new Map<string, ArchivedTaskOutput[]>();
    if (!projectId || !tasks.length) return results;
    const seen = canvasMediaResourceIds(nodes);
    for (const task of tasks) {
        if (task.projectId !== projectId || !task.archivedOutputs?.length) continue;
        const partial = task.status === "failed" && (task.mediaStage === "partial" || task.canRecoverMedia);
        const saving = (task.status === "running" || task.status === "queued") && task.mediaStage;
        if (task.status !== "succeeded" && !partial && !saving) continue;
        const available = task.archivedOutputs.filter(({ mediaType, resourceId }) => {
            if (task.type !== `canvas_${mediaType}` || !resourceId || seen.has(resourceId)) return false;
            seen.add(resourceId);
            return true;
        });
        if (available.length) results.set(task.id, available);
    }
    return results;
}

export type RecoveredMediaPayload = NonNullable<ReturnType<typeof recoveredMediaPayload>>;

export function recoveredMediaPayload(asset: Asset, resourceId: string) {
    if ((asset.kind !== "video" && asset.kind !== "image" && asset.kind !== "audio") || asset.status === "archived" || !resourceId || resourceIdFromStorageKey(asset.data.storageKey) !== resourceId) return;
    if (asset.kind === "audio") {
        return { ...asset.data, kind: "audio" as const, url: resourceFileUrl(resourceId), assetId: asset.id, title: asset.title };
    }
    if (asset.kind === "image") {
        return {
            kind: "image" as const,
            dataUrl: resourceFileUrl(resourceId),
            storageKey: asset.data.storageKey,
            assetId: asset.id,
            title: asset.title,
            width: asset.data.width,
            height: asset.data.height,
            bytes: asset.data.bytes,
            mimeType: asset.data.mimeType,
        };
    }
    const [payload] = canvasAssetHandoffPayloads([asset], [asset.id]).payloads;
    if (payload?.kind === "video") return { ...payload, url: resourceFileUrl(resourceId) };
}
