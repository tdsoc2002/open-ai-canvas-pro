import { test, expect } from "bun:test";
import { teamShotMetadata } from "../src/lib/canvas/team-shot";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

function node(id: string, title: string): CanvasNodeData {
    return { id, title, type: CanvasNodeType.Image, position: { x: 0, y: 0 }, width: 100, height: 100 };
}
test("分镜表的首帧、视频与版本按同一行归集，独立同名节点不合并", () => {
    const a = node("a", "镜头一"),
        b = node("b", "镜头一");
    const v = { ...node("v", "版本二"), metadata: { versionOfNodeId: "b" } };
    const nodes = [a, b, v];
    const links = [a, b].map((n) => ({ id: n.id, fromNodeId: "script", toNodeId: n.id, relation: "storyboard-output" as const, storyboardRowId: "r1" }));
    expect(teamShotMetadata(a, nodes, links).billingShotId).toBe(teamShotMetadata(v, nodes, links).billingShotId);
    expect(teamShotMetadata(a, nodes, []).billingShotId).not.toBe(teamShotMetadata(b, nodes, []).billingShotId);
    expect(teamShotMetadata(node("x", "[S01] 首帧"), [], [])).toEqual(teamShotMetadata(node("y", "[S01] 视频"), [], []));
});

test("批量结果沿用发起镜头，同名行跨分镜表不串账", () => {
    const a = node("a", "[S01] 图");
    const batch = { ...node("b", "第二张"), metadata: { batchRootId: "a" } };
    const links = [{ id: "link", fromNodeId: "script", toNodeId: "a", relation: "batch-output" as const, storyboardRowId: "r1" }];
    const shot = teamShotMetadata(batch, [a, batch], links);
    expect(shot.billingShotId).toBe('row:["script","r1"]');
    expect(shot.billingShotId).not.toBe(teamShotMetadata(a, [a], [{ ...links[0], fromNodeId: "other" }]).billingShotId);
    expect(teamShotMetadata(batch, [a, batch], []).billingShotId).toBe("code:S01");
    expect(teamShotMetadata(node("x", "[s01] 首帧"), [], []).billingShotId).toBe("code:s01");
});
