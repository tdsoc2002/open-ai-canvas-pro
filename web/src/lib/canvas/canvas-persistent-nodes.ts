import { canonicalize } from "json-canonicalize";
import { attachNodeEffectKey } from "@/services/generation-task-materializer";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

// 轮询时间不会持久化，必须按真实结果和交付标记判定。
export function deliveredMedia(node: CanvasNodeData | undefined) {
    const data = node?.metadata;
    if (node?.type === "batch-table") return !!(data?.serverDelivery && data.status === "success" && data.taskId && data.taskStatus === "succeeded" && data.batchTable?.rows.length && !data.listGeneration);
    if (!node || data?.status !== "success" || !data.taskId || !data.assetId) return false;
    if (node.type === "text") {
        if (!data.serverDelivery || !data.content || (data.taskStatus && data.taskStatus !== "succeeded")) return false;
    } else if ((node.type !== "image" && node.type !== "video" && node.type !== "audio") || !data.storageKey?.startsWith("resource:")) return false;
    else if (data.taskStatus && data.taskStatus !== "succeeded") {
        // 恢复原件可以完成交付，历史生成任务仍保留失败状态。
        if (!(data.serverDelivery && data.taskStatus === "failed" && data.taskMediaStage === "completed")) return false;
    }
    const keys = data.generationEffectKeys;
    return Boolean(keys?.includes(attachNodeEffectKey(data.taskId, node.id, 0)) || (data.batchRootId && keys?.includes(attachNodeEffectKey(data.taskId, data.batchRootId, 0))));
}

const pollingFields: (keyof CanvasNodeMetadata)[] = [
    "taskStatus",
    "taskProgress",
    "taskStage",
    "taskMediaStage",
    "taskCanRecoverMedia",
    "taskProvider",
    "taskStartedAt",
    "taskCompletedAt",
    "taskDurationMs",
    "taskErrorCode",
    "taskOfficialStatus",
    "taskReceiptRecorded",
    "errorDetails",
    "generationErrorCode",
    "resourceReloadAvailable",
    "failedPromptFingerprint",
];
const projections = new WeakMap<CanvasNodeData, CanvasNodeData>();
const serialized = new WeakMap<CanvasNodeData, string>();

export function canvasPersistentNode(node: CanvasNodeData) {
    const cached = projections.get(node);
    if (cached) return cached;
    const metadata = node.metadata;
    if (!metadata) return node;
    const transient: (keyof CanvasNodeMetadata)[] = [];
    if (metadata.taskId) {
        transient.push("taskUpdatedAt");
        if (metadata.status === "loading") transient.push(...pollingFields);
    }
    if (metadata.fileUploadProgress !== undefined) transient.push("fileUploadProgress");
    if (!transient.some((key) => key in metadata)) return node;
    const nextMetadata = { ...metadata };
    for (const key of transient) delete nextMetadata[key];
    const next = { ...node, metadata: nextMetadata };
    projections.set(node, next);
    return next;
}

function serialize(node: CanvasNodeData) {
    let value = serialized.get(node);
    if (value === undefined) {
        value = canonicalize(node);
        serialized.set(node, value);
    }
    return value;
}

/** Keep task identity and edits durable; recover live progress from the task API. */
export function canvasPersistentNodes(nodes: CanvasNodeData[], previous: CanvasNodeData[] = []): CanvasNodeData[] {
    if (nodes === previous) return nodes;
    const previousById = new Map(previous.map((node) => [node.id, node]));
    const next = nodes.map((node) => {
        const projected = canvasPersistentNode(node);
        const old = previousById.get(node.id);
        return old && (old === projected || serialize(old) === serialize(projected)) ? old : projected;
    });
    return previous.length === next.length && next.every((node, index) => node === previous[index]) ? previous : next;
}
