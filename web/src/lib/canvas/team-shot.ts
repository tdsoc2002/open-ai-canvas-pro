import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

export function creationRoot(node: CanvasNodeData) {
    return node.metadata?.creationRootId || node.metadata?.versionOfNodeId || node.metadata?.batchRootId || node.id;
}

export function canvasOrderMetadata(source: CanvasNodeData | undefined, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    if (!source) return {};
    const creationRootId = creationRoot(source);
    const root = nodes.find((node) => node.id === creationRootId) ?? source;
    const shot = root.metadata?.independentCreation ? { billingShotId: creationRootId, billingShotTitle: root.title } : teamShotMetadata(root, nodes, connections);
    const frameId = root.metadata?.videoStartFrameNodeId;
    const frame = frameId && !root.metadata?.independentCreation ? nodes.find((node) => node.id === frameId) : undefined;
    const ref = root.metadata?.dramaRef;
    return {
        ...shot,
        creationRootId,
        creationTitle: root.title,
        creationRowKey: shot.billingShotId?.startsWith("row:") ? shot.billingShotId : undefined,
        creationParentRootId: frame ? creationRoot(frame) : undefined,
        creationEpisodeId: !root.metadata?.independentCreation && ref?.kind === "segment" ? ref.episodeId : undefined,
    };
}

// 分镜首帧与视频共用行标识，普通节点以发起节点归集，批量生成不按结果节点拆账。
export function teamShotMetadata(source: CanvasNodeData | undefined, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    if (!source) return {};
    const parentId = source.metadata?.versionOfNodeId || source.metadata?.batchRootId;
    const root = parentId ? (nodes.find((node) => node.id === parentId) ?? source) : source;
    const link = connections.find((c) => c.toNodeId === root.id && c.storyboardRowId && (c.relation === "storyboard-output" || c.relation === "batch-output"));
    if (link) {
        const parent = nodes.find((n) => n.id === link.fromNodeId);
        const row = parent?.metadata?.storyboard?.rows.find((r) => r.id === link.storyboardRowId);
        return { billingShotId: "row:" + JSON.stringify([link.fromNodeId, link.storyboardRowId]), billingShotTitle: row ? `镜头 ${row.shotNumber}` : root.title };
    }
    const code = root.title?.match(/^\[([A-Za-z0-9_-]{1,48})\]/)?.[1];
    return code ? { billingShotId: "code:" + code, billingShotTitle: code } : { billingShotId: root.id, billingShotTitle: root.title };
}
