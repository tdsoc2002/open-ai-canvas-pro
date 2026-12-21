import { expect, test } from "bun:test";
import { applyCanvasHistoryPatch, createCanvasHistoryPatch, type CanvasHistorySnapshot } from "../src/pages/canvas/use-canvas-history";
import { CanvasNodeType } from "../src/types/canvas";

function snapshot(...ids: string[]): CanvasHistorySnapshot {
    return {
        nodes: ids.map((id) => ({ id, title: id, type: "text", position: { x: 0, y: 0 }, width: 200, height: 120, metadata: { content: "初始" } })),
        connections: [],
        chatSessions: [],
        activeChatId: null,
        canvasAppearance: {},
        showImageInfo: false,
        backgroundMode: "dots",
    } as CanvasHistorySnapshot;
}

test("remote snapshots with equivalent values produce no history entry", () => {
    const base = snapshot("a", "b");
    expect(createCanvasHistoryPatch(base, structuredClone(base))).toBeNull();
});

test("undo and redo only change the authored fields even when another editor updates the same node", () => {
    const base = snapshot("a");
    const mine = structuredClone(base);
    mine.nodes[0]!.metadata!.content = "我的内容";
    const change = createCanvasHistoryPatch(base, mine)!;
    const incoming = structuredClone(mine);
    incoming.nodes[0]!.title = "对方标题";
    incoming.nodes[0]!.metadata!.prompt = "对方的提示词";
    incoming.nodes[0]!.position.x = 50;
    const undo = applyCanvasHistoryPatch(incoming, change, "before")!;
    expect(undo.nodes[0]).toMatchObject({ title: "对方标题", position: { x: 50 }, metadata: { content: "初始", prompt: "对方的提示词" } });
    expect(applyCanvasHistoryPatch(undo, change, "after")).toEqual(incoming);
    incoming.nodes[0]!.metadata!.content = "对方再修改";
    expect(applyCanvasHistoryPatch(incoming, change, "before")).toBeNull();
    expect(applyCanvasHistoryPatch(snapshot(), change, "before")).toBeNull();
});

test("undoing a local insertion preserves new remote objects and their order", () => {
    const change = createCanvasHistoryPatch(snapshot("a"), snapshot("a", "mine"))!;
    const undo = applyCanvasHistoryPatch(snapshot("their", "a", "mine"), change, "before")!;
    expect(undo).toEqual(snapshot("their", "a"));
    expect(applyCanvasHistoryPatch(undo, change, "after")).toEqual(snapshot("their", "a", "mine"));
    const protectedNode = snapshot("a", "mine");
    protectedNode.nodes[1]!.title = "对方改名";
    expect(applyCanvasHistoryPatch(protectedNode, change, "before")).toBeNull();
    const linked = snapshot("a", "mine");
    linked.connections = [{ id: "remote", fromNodeId: "a", toNodeId: "mine" }] as CanvasHistorySnapshot["connections"];
    expect(applyCanvasHistoryPatch(linked, change, "before")).toBeNull();
});

test("撤销本地插入不能让协作者的新图层跨过未改动的图层", () => {
    const change = createCanvasHistoryPatch(snapshot("a", "b"), snapshot("a", "mine", "b"))!;
    const undo = applyCanvasHistoryPatch(snapshot("a", "mine", "their", "b"), change, "before")!;
    expect(undo.nodes.map((node) => node.id)).toEqual(["a", "their", "b"]);
    expect(applyCanvasHistoryPatch(undo, change, "after")).toEqual(snapshot("a", "mine", "their", "b"));
});

test("撤销新增分组时保留其他人后来放入的节点与归属", () => {
    const before = snapshot("child");
    const grouped = snapshot("child", "frame");
    grouped.nodes[1]!.type = CanvasNodeType.Frame;
    const change = createCanvasHistoryPatch(before, grouped)!;
    const remote = structuredClone(grouped);
    remote.nodes[0]!.parentId = "frame";
    expect(applyCanvasHistoryPatch(remote, change, "before")).toBeNull();
    expect(applyCanvasHistoryPatch(grouped, change, "before")).toEqual(before);
});
