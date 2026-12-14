import { expect, test } from "bun:test";
import { canvasTaskBindingStatus, canvasTaskRecoveryMatches } from "@/lib/canvas/canvas-task-state";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
const node: CanvasNodeData = {
    id: "layer",
    type: CanvasNodeType.Image,
    position: { x: 0, y: 0 },
    width: 20,
    height: 20,
    metadata: { taskId: "extract", content: "/opaque.png", status: "idle", layerExtraction: { sourceNodeId: "source", groupId: "group", index: 1, phase: "background-removal-required", extractionTaskId: "extract" } },
};
test("待去背景的原始提取成功仅为中间结果", () => {
    expect(canvasTaskBindingStatus(node, { id: "extract", status: "succeeded" })).toBe("idle");
});

test("旧任务回调不重绑已换任务、已解除绑定或已重新提交的图片", () => {
    const unbound = { ...node, metadata: { status: "error" as const, taskClientOperationId: "first" } };
    expect(canvasTaskRecoveryMatches(unbound, unbound, "extract")).toBe(true);
    expect(canvasTaskRecoveryMatches(unbound, node, "extract")).toBe(true);
    expect(canvasTaskRecoveryMatches(unbound, { ...unbound, metadata: { ...unbound.metadata, taskClientOperationId: "next" } }, "extract")).toBe(false);
    expect(canvasTaskRecoveryMatches(node, unbound, "extract")).toBe(false);
    expect(canvasTaskRecoveryMatches(node, { ...node, metadata: { taskId: "next" } }, "extract")).toBe(false);
});
test("去背景任务上游成功而未验收时，旧图不能充当新结果", () => {
    const candidate = { ...node, metadata: { ...node.metadata, taskId: "remove", layerExtraction: { ...node.metadata!.layerExtraction!, phase: "remove-background" as const } } };
    expect(canvasTaskBindingStatus(candidate, { id: "remove", status: "succeeded" })).toBe("loading");
});
test("被本地透明度验收拒绝的成功任务不能抹掉失败状态", () => {
    const candidate = { ...node, metadata: { ...node.metadata, status: "error" as const, layerExtraction: { ...node.metadata!.layerExtraction!, rejectedTaskId: "remove" } } };
    expect(canvasTaskBindingStatus(candidate, { id: "remove", status: "succeeded" })).toBe("error");
});
test("验收完成须与同一任务绑定", () => {
    const validated = { ...node, metadata: { ...node.metadata, taskId: "remove", layerExtraction: { ...node.metadata!.layerExtraction!, phase: "complete" as const } } };
    expect(canvasTaskBindingStatus(validated, { id: "remove", status: "succeeded" })).toBe("success");
    expect(canvasTaskBindingStatus(validated, { id: "older", status: "succeeded" })).toBe("loading");
    expect(canvasTaskBindingStatus(validated, { id: "remove", status: "failed" })).toBe("error");
});

test("普通图片保留上一次原图时，收到任务成功不代表新图已经回填", () => {
    const task = { id: "ordinary", status: "succeeded" as const };
    expect(canvasTaskBindingStatus({ ...node, metadata: { content: "/old.png", taskId: "previous", status: "success" } }, task)).toBe("loading");
    expect(canvasTaskBindingStatus({ ...node, metadata: { content: "/old.png", taskId: task.id, status: "loading" } }, task)).toBe("loading");
    expect(canvasTaskBindingStatus({ ...node, metadata: { content: "/new.png", taskId: task.id, status: "success" } }, task)).toBe("success");
});
