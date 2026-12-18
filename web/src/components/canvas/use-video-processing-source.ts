import { useEffect, useMemo, useRef, useState } from "react";
import { videoProcessingSourceReference } from "@/lib/canvas/canvas-video-processing";
import { generationErrorMessage } from "@/lib/generation-error";
import { prepareBackendMediaReference } from "@/services/api/generation-task";
import { resourceIdFromFileUrl, resourceIdFromStorageKey, resourceStorageKey } from "@/services/api/resources";
import type { CanvasNodeData } from "@/types/canvas";
import type { ReferenceVideo } from "@/types/media";

export function useVideoProcessingSource(node: CanvasNodeData, required: boolean) {
    const source = useMemo(() => videoProcessingSourceReference(node), [node]);
    const resourceId = resourceIdFromStorageKey(source.storageKey) || resourceIdFromFileUrl(source.url);
    const [sourceResult, setSourceResult] = useState<{ source: ReferenceVideo; prepared?: ReferenceVideo; error?: string } | null>(null);
    const sourceRequest = useRef<{ source: ReferenceVideo; promise: Promise<ReferenceVideo> } | null>(null);
    const preparedSource = resourceId ? { ...source, storageKey: resourceStorageKey(resourceId) } : sourceResult?.source === source ? sourceResult.prepared : undefined;
    const preparedResourceId = resourceIdFromStorageKey(preparedSource?.storageKey);

    const sourcePrepError = required && sourceResult?.source === source ? sourceResult.error : undefined;
    const needsSourcePreparation = required && !resourceId;

    useEffect(() => {
        if (!needsSourcePreparation) return;
        const controller = new AbortController();
        if (sourceRequest.current?.source !== source) {
            sourceRequest.current = { source, promise: prepareBackendMediaReference(source) };
        }
        sourceRequest.current.promise
            .then((prepared) => {
                if (controller.signal.aborted) return;
                if (!resourceIdFromStorageKey(prepared.storageKey)) throw new Error("源视频需先保存到资源库后再处理");
                setSourceResult({ source, prepared });
            })
            .catch((error) => {
                if (!controller.signal.aborted) setSourceResult({ source, error: generationErrorMessage(error) });
            });
        return () => controller.abort();
    }, [needsSourcePreparation, source]);

    return { source, preparedSource, preparedResourceId, sourcePrepError };
}
