import type { Dispatch, SetStateAction } from "react";
import { createClientUUID } from "@/lib/client-id";
import { canvasPersistentNodes } from "@/lib/canvas/canvas-persistent-nodes";
import { runCanvasGenerationTaskToConsumer } from "@/lib/canvas/canvas-project-generation";
import { ownsCanvasTaskUpdate } from "@/lib/canvas/canvas-task-state";
import { capturePendingTaskCanvasMutation, clearPendingTaskCanvasMutation, registerPendingTaskCanvasMutation, waitForCanvasTaskDelivery, type GenerationTask } from "@/services/api/task-center";
import { prepareTaskCanvasMutations, refreshCanvasAfterAgent } from "@/services/user-data-sync";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

export type CanvasDeliveryEditor = {
    projectId: string;
    nodesRef: { current: CanvasNodeData[] };
    connectionsRef: { current: CanvasConnection[] };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
};

/** 每个目标独立提交必要的占位节点和旧媒体版本，由服务端接单时绑定任务。 */
export async function prepareCanvasMediaDelivery({ projectId, nodesRef, connectionsRef, setNodes }: CanvasDeliveryEditor, nodeIds: readonly string[], retryOperationId?: string) {
    const targets = nodeIds.map((nodeId) => ({ nodeId, clientOperationId: nodeIds.length === 1 && retryOperationId ? retryOperationId : createClientUUID() }));
    const operations = new Map(targets.map(({ nodeId, clientOperationId }) => [nodeId, clientOperationId]));
    const placeholders = nodesRef.current.map((node) => {
        const operation = operations.get(node.id);
        if (!operation) return node;
        if (node.metadata?.taskId || node.metadata?.status !== "loading") throw new DOMException("画布节点已切换，请确认后重新提交", "AbortError");
        return { ...node, metadata: { ...node.metadata, serverDelivery: true, taskClientOperationId: operation } };
    });
    setNodes(placeholders);
    // 编辑器同步写入 ref。这里不能等待 React effect，下一个请求就需要云端可见的节点和连线。
    const store = useCanvasStore.getState();
    store.updateProject(projectId, { nodes: canvasPersistentNodes(nodesRef.current, store.openProject(projectId)?.nodes), connections: connectionsRef.current });
    store.materializeDraft(projectId);
    for (const { clientOperationId } of targets) clearPendingTaskCanvasMutation(clientOperationId);
    const mutations = await prepareTaskCanvasMutations(projectId, targets);
    for (const [clientOperationId, { onAccepted, onReleased, ...mutation }] of mutations) {
        registerPendingTaskCanvasMutation(clientOperationId, mutation, onAccepted, onReleased);
    }
    const live = new Map(nodesRef.current.map((node) => [node.id, node.metadata]));
    if (targets.some(({ nodeId, clientOperationId }) => live.get(nodeId)?.taskClientOperationId !== clientOperationId || live.get(nodeId)?.status !== "loading")) {
        for (const { clientOperationId } of targets) clearPendingTaskCanvasMutation(clientOperationId);
        throw new DOMException("画布节点已切换，请确认后重新提交", "AbortError");
    }
    return targets.map(({ clientOperationId }) => clientOperationId);
}

export async function runBoundCanvasTask(editor: CanvasDeliveryEditor, ...[input, consumer]: Parameters<typeof runCanvasGenerationTaskToConsumer>) {
    const [clientOperationId] = await prepareCanvasMediaDelivery(editor, [input.nodeId], input.clientOperationId);
    const pending = capturePendingTaskCanvasMutation(clientOperationId);
    try {
        if (input.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        return await runCanvasGenerationTaskToConsumer({ ...input, clientOperationId, metadata: { ...input.metadata, serverDelivery: true } }, consumer);
    } finally {
        // 参考媒体准备和报价确认都可能在发出创建任务请求前结束。
        pending?.release();
    }
}

/** 只同步云端节点，迟到的完成回执不能在浏览器重新创建已删除的节点。 */
export async function observeCanvasMediaDelivery(projectId: string, nodeId: string, task: GenerationTask, nodesRef: CanvasDeliveryEditor["nodesRef"], signal: AbortSignal) {
    const ownsTask = () => nodesRef.current.some((node) => node.id === nodeId && ownsCanvasTaskUpdate(node, task));
    if (!ownsTask()) return;
    const delivery = await waitForCanvasTaskDelivery(task, signal);
    if (!ownsTask()) return;
    if (delivery?.state === "unavailable") throw new Error("生成已完成，原件暂不可用，请查看任务详情");
    if (delivery?.state === "pending") return "生成结果已保存，画布还在同步，可在任务详情查看";
    if (delivery?.state !== "confirmed") throw new Error("画布未确认交付，请在任务详情中查看原件");
    await refreshCanvasAfterAgent(projectId, "sync");
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    if (ownsTask()) return "服务端已交付，正在同步当前页面，可在任务详情查看";
}
