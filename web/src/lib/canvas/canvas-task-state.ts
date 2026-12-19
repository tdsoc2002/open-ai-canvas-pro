import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";
import { clearPendingTaskCanvasMutation, type GenerationTask } from "@/services/api/task-center";
import type { GenerationFailureMetadata } from "@/lib/generation-error";
import { batchOutputResultPending } from "@/lib/canvas/canvas-batch-references";

/** 恢复期间换任务、改用旧版本或重新提交后，旧回复失效。 */
export function canvasTaskRecoveryMatches(before: CanvasNodeData, current: CanvasNodeData, taskId: string) {
    if (before.id !== current.id) return false;
    if (current.metadata?.taskId) return current.metadata.taskId === taskId;
    return !before.metadata?.taskId && current.metadata?.status === before.metadata?.status && current.metadata?.taskClientOperationId === before.metadata?.taskClientOperationId;
}

export function ownsCanvasTaskUpdate(node: CanvasNodeData, task: Pick<GenerationTask, "id" | "clientOperationId" | "serverDelivery">) {
    if (!node.metadata?.serverDelivery || !task.serverDelivery) return !node.metadata?.serverDelivery && !task.serverDelivery;
    const { taskId, taskClientOperationId, status } = node.metadata;
    if (!taskClientOperationId || task.clientOperationId !== taskClientOperationId || status === "success") return false;
    return taskId ? taskId === task.id : status === "loading";
}

/** 迟到的轮询失败只能标记原尝试，不能取消后台交付或修改后续生成。 */
export function markCanvasDeliveryFailure(node: CanvasNodeData, operationId: string, failure: GenerationFailureMetadata, cancelled: boolean): CanvasNodeData {
    const meta = node.metadata;
    if (!meta || meta.taskClientOperationId !== operationId || meta.status === "success") return node;
    clearPendingTaskCanvasMutation(operationId);
    if (cancelled) return meta.taskId ? node : { ...node, metadata: resetGenerationTaskMetadata(meta) };
    const submissionFailed = !meta.taskId && meta.taskStage !== "submission_unknown" && failure.taskStage !== "submission_unknown";
    return {
        ...node,
        metadata: {
            ...meta,
            status: "error",
            ...(submissionFailed ? { submissionFailed: true } : {}),
            ...failure,
            resourceReloadAvailable: meta.taskStatus === "succeeded" || undefined,
        },
    };
}

/** 重新生成时仍保留旧图或旧视频，只有当前任务回填后才能显示成功。 */
export function canvasTaskBindingStatus(node: CanvasNodeData, task: Pick<GenerationTask, "id" | "status">): CanvasNodeMetadata["status"] {
    const extraction = node.metadata?.layerExtraction;
    if (task.status === "failed" || task.status === "cancelled" || extraction?.rejectedTaskId === task.id) return "error";
    if (batchOutputResultPending(node.metadata)) return "loading";
    if (task.status === "succeeded" && Boolean(node.metadata?.content || node.metadata?.storageKey)) {
        if (node.type === CanvasNodeType.Video || (!extraction && (node.metadata?.serverDelivery || node.type === CanvasNodeType.Image))) return node.metadata?.status === "success" && node.metadata.taskId === task.id ? "success" : "loading";
        if (!extraction || (extraction.phase === "complete" && node.metadata?.taskId === task.id)) return "success";
        if (extraction.phase === "background-removal-required" && extraction.extractionTaskId === task.id) return "idle";
    }
    return "loading";
}

/**
 * 节点显示失败，但后端任务并没有被确认失败：页面轮询中断时最后一次看到的任务仍在排队或生成，
 * 或任务已成功、只是结果回写失败。这类节点只需重新获取原任务结果，不能引导用户重新付费生成。
 */
export function canvasNodeCanResyncTask(metadata: CanvasNodeMetadata | undefined) {
    if (metadata?.status !== "error" || !metadata.taskId || metadata.isBatchRoot) return false;
    if (metadata.taskStage === "submission_unknown" || metadata.layerExtraction?.rejectedTaskId === metadata.taskId) return false;
    if (metadata.resourceReloadAvailable) return true;
    return metadata.taskStatus === "queued" || metadata.taskStatus === "running";
}

export function unconfirmedCanvasOperationId(metadata: CanvasNodeMetadata | undefined) {
    return metadata?.taskStage === "submission_unknown" && !metadata.taskId ? metadata.taskClientOperationId : undefined;
}

export function restoreVideoDraftAfterUpgradeFailure(metadata: CanvasNodeMetadata, details: string): CanvasNodeMetadata {
    return {
        ...metadata,
        status: "success",
        videoDraftStage: "draft_ready",
        videoDraftError: details,
        vquality: metadata.videoDraftResolution ?? metadata.vquality,
        taskStage: "样片已保留，可重试生成成片",
        errorDetails: undefined,
    };
}

/** 查询/消费异常不是任务终态。只标记恢复诊断，不覆盖成功结果或新的任务绑定。 */
export function markCanvasTaskRecoveryUnconfirmed(node: CanvasNodeData, expectedTaskId: string | undefined, detail: string): CanvasNodeData {
    if (node.metadata?.status === "success" || node.metadata?.taskId !== expectedTaskId) return node;
    if (expectedTaskId === undefined) {
        if (node.metadata?.status !== "loading") return node;
        if (node.metadata.serverDelivery && node.metadata.taskClientOperationId) return { ...node, metadata: { ...node.metadata, status: "error", errorDetails: detail } };
        return { ...node, metadata: { ...resetGenerationTaskMetadata(node.metadata, "error"), errorDetails: detail } };
    }
    return { ...node, metadata: { ...node.metadata, errorDetails: detail } };
}

// 失败节点再次提交前必须移除旧任务绑定，否则批次调度会把它误判为仍在处理。
export function resetGenerationTaskMetadata(metadata: CanvasNodeMetadata | undefined, status: CanvasNodeMetadata["status"] = "idle"): CanvasNodeMetadata {
    const next = {
        ...(metadata || {}),
        status,
        errorDetails: undefined,
        generationErrorCode: undefined,
        resourceReloadAvailable: undefined,
        failedPromptFingerprint: undefined,
    };
    delete next.taskId;
    delete next.taskClientOperationId;
    delete next.serverDelivery;
    delete next.retryOf;
    delete next.attemptGroupId;
    delete next.taskStatus;
    delete next.taskProgress;
    delete next.taskStage;
    delete next.taskMediaStage;
    delete next.taskCanRecoverMedia;
    delete next.taskProvider;
    delete next.taskStartedAt;
    delete next.taskCompletedAt;
    delete next.taskDurationMs;
    delete next.taskErrorCode;
    delete next.taskOfficialStatus;
    delete next.taskReceiptRecorded;
    delete next.taskCreatedAt;
    delete next.taskUpdatedAt;
    delete next.generationOutputCount;
    delete next.submissionFailed;
    return next;
}
