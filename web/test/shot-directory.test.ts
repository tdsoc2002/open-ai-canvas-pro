import { expect, test } from "bun:test";
import { drawReport, nextShotCode, shotDirectory } from "../src/lib/canvas/shot-directory";
import { canvasOrderMetadata } from "../src/lib/canvas/team-shot";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

const first = { id: "s", canvasId: "c", title: "雨窗", episode: 1, number: 1, supplement: 0, code: "E01-S001" };
const node: CanvasNodeData = { id: "a", title: "首帧", type: CanvasNodeType.Image, width: 200, height: 100, position: { x: 0, y: 0 } };

test("按集分号，补镜不占主镜号", () => {
    const shots = [first, { ...first, id: "b", supplement: 26 }];
    expect(nextShotCode(shots, 1)).toBe("E01-S002");
    expect(nextShotCode(shots, 2)).toBe("E02-S001");
    expect(nextShotCode(shots, 1, first)).toBe("E01-S001AA");
});

test("批量、版本与微调不重复汇总，独立副本和视频各自计数", () => {
    const nodes = [
        node,
        { ...node, id: "batch", metadata: { batchRootId: "a" } },
        { ...node, id: "v", metadata: { creationRootId: "a", prompt: "调整光线" } },
        { ...node, id: "copy", metadata: { independentCreation: true } },
        { ...node, id: "video", type: CanvasNodeType.Video, metadata: { videoStartFrameNodeId: "a" } },
    ];
    const report = shotDirectory(
        { shots: [first], mineOnly: false, targets: [{ id: "t", rootId: "a", kind: "image", title: "首帧", shotId: "s", canvasId: "c", number: 1 }], totals: [{ creationId: "t", draws: 5, settled: 4, refunded: 1, charged: 40 }] },
        "c",
        nodes,
        [],
        new Set(["a", "batch", "v"]),
    );
    expect(report.selectedItems).toHaveLength(1);
    expect(report.groups).toHaveLength(3);
    expect(report.groups[0].images).toBe(5);
    expect(canvasOrderMetadata(nodes[2], nodes, []).creationRootId).toBe("a");
    expect(canvasOrderMetadata(nodes[3], nodes, []).creationRootId).toBe("copy");
    expect(canvasOrderMetadata(nodes[4], nodes, []).creationParentRootId).toBe("a");
});

test("未建镜按素材排序，建镜后切换视图不重复计入抽数和积分", () => {
    const nodes: CanvasNodeData[] = [node, { ...node, id: "v", metadata: { creationRootId: "a", prompt: "调整光线" } }, { ...node, id: "reference" }, { ...node, id: "clip", type: CanvasNodeType.Video }];
    const directory = (shotId: string) =>
        shotDirectory(
            {
                shots: shotId ? [first] : [],
                mineOnly: false,
                targets: [
                    { id: "t1", rootId: "clip", kind: "video", title: "视频", shotId, canvasId: "c", number: 1 },
                    { id: "t2", rootId: "a", kind: "image", title: "首帧", shotId, canvasId: "c", number: 2 },
                ],
                totals: [
                    { creationId: "t1", draws: 2, settled: 1, refunded: 0, charged: 80 },
                    { creationId: "t2", draws: 3, settled: 2, refunded: 1, charged: 20 },
                ],
            },
            "c",
            nodes,
            [],
            new Set(),
        ).groups;
    const ungrouped = drawReport(directory(""), false);
    const grouped = directory(first.id);
    const shots = drawReport(grouped, false);
    const items = drawReport(grouped, true);
    for (const report of [ungrouped, shots, items]) {
        expect(report).toMatchObject({ draws: 5, images: 3, videos: 2, charged: 100 });
        expect(report.rows.reduce((sum, row) => sum + row.draws, 0)).toBe(5);
    }
    expect(ungrouped.independent).toBe(3);
    expect(shots.independent).toBe(1);
    expect(shots.rows).toHaveLength(2);
    expect(shots.rows[0]).toMatchObject({ draws: 5, settled: 3, refunded: 1, charged: 100 });
    for (const report of [ungrouped, items]) {
        expect(report.rows.map((r) => [r.item?.ref.rootId, r.draws])).toEqual([
            ["a", 3],
            ["clip", 2],
            ["reference", 0],
        ]);
    }
});
