import { translate } from "@/i18n";
import { canvasUploadStorageKey } from "@/lib/canvas/canvas-file-upload";
import { recordReplacedMediaVersion } from "@/lib/canvas/canvas-media-versions";
import { getResourceBlob, resourceFileUrl, resourceStorageKey, type CanvasUploadRecoveryResult } from "@/services/api/resources";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export async function restoreCanvasUploadResource(canvasId: string, original: CanvasNodeData, result: Extract<CanvasUploadRecoveryResult, { state: "ready" }>): Promise<CanvasNodeData> {
    const { resource, assetId } = result;
    const key = resourceStorageKey(resource.id);
    const metadata = original.metadata;
    const alreadyApplied = metadata?.storageKey === key;
    if (alreadyApplied && !metadata.fileUpload && metadata.status === "success" && metadata.content) {
        return assetId && assetId !== metadata.assetId ? { ...original, metadata: { ...metadata, assetId } } : original;
    }
    const localKey = metadata?.fileUploadId ? canvasUploadStorageKey(canvasId, original.id, original.type, metadata.fileUploadId) : undefined;
    const sameFile = alreadyApplied || (localKey && metadata?.storageKey === localKey);
    const replacesMedia = !sameFile && Boolean(metadata?.content || metadata?.storageKey);
    let content = sameFile ? metadata?.content : undefined;
    if (original.type === CanvasNodeType.Text && content === undefined) {
        const blob = await getResourceBlob(key);
        if (!blob) throw new Error(translate("canvasPage.upload.uploadFailed"));
        content = await blob.text();
    }

    const node: CanvasNodeData = {
        ...original,
        metadata: {
            ...metadata,
            assetId: assetId ?? (sameFile ? metadata?.assetId : undefined),
            content: original.type === CanvasNodeType.Text ? content : resourceFileUrl(resource.id),
            storageKey: key,
            bytes: resource.size,
            mimeType: resource.mimeType,
            naturalWidth: (replacesMedia ? resource.width : metadata?.naturalWidth) || resource.width,
            naturalHeight: (replacesMedia ? resource.height : metadata?.naturalHeight) || resource.height,
            durationMs: resource.durationMs ?? (sameFile ? metadata?.durationMs : undefined),
            originalFileName: metadata?.fileUploadName ?? metadata?.originalFileName,
            fileUploadName: undefined,
            status: "success",
            fileUpload: undefined,
            fileUploadErrorCode: undefined,
            fileUploadBindingPending: true,
            fileUploadProgress: undefined,
            errorDetails: undefined,
            ...(original.type === CanvasNodeType.Text && !sameFile ? { prompt: undefined } : {}),
            ...(sameFile ? {} : { taskId: undefined, taskClientOperationId: undefined, serverDelivery: undefined, previewContent: undefined, videoPreview: undefined, waveform: undefined, waveformVersion: undefined }),
        },
    };
    return sameFile || !metadata?.content ? node : recordReplacedMediaVersion(original, node, "upload");
}
