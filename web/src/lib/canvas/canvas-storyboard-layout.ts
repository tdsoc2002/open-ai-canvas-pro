import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export const STORYBOARD_ROW_HEIGHT = 48;
export const STORYBOARD_HEADER_HEIGHT = 112;
export const STORYBOARD_FOOTER_HEIGHT = 36;

export function storyboardNodeHeight(rowCount: number) {
    const visibleRows = Math.min(Math.max(rowCount, 1), 4);
    return STORYBOARD_HEADER_HEIGHT + visibleRows * STORYBOARD_ROW_HEIGHT + STORYBOARD_FOOTER_HEIGHT;
}

export const STORYBOARD_MIN_NODE_HEIGHT = storyboardNodeHeight(1);

export function storyboardTableHeight(nodeHeight: number) {
    return Math.max(STORYBOARD_ROW_HEIGHT, nodeHeight - STORYBOARD_HEADER_HEIGHT - STORYBOARD_FOOTER_HEIGHT);
}

export function storyboardHandleAtY(node: CanvasNodeData, worldY: number, scrollTop = 0) {
    const rows = node.metadata?.storyboard?.rows || [];
    const localY = worldY - node.position.y;
    if (localY >= node.height - STORYBOARD_FOOTER_HEIGHT && localY <= node.height) return "storyboard:context";
    const rowY = localY - STORYBOARD_HEADER_HEIGHT;
    if (rows.length && rowY >= 0 && rowY <= storyboardTableHeight(node.height)) {
        const index = Math.max(0, Math.min(rows.length - 1, Math.floor((rowY + scrollTop) / STORYBOARD_ROW_HEIGHT)));
        return `row:${rows[index].id}`;
    }
    return undefined;
}

export function storyboardHandleY(node: CanvasNodeData, handleId?: string, scrollTop = 0) {
    if (node.type !== CanvasNodeType.Script) return undefined;
    if (handleId === "storyboard:context") return node.position.y + node.height - STORYBOARD_FOOTER_HEIGHT / 2;
    if (!handleId?.startsWith("row:")) return undefined;
    const rowId = handleId.slice(4);
    const index = (node.metadata?.storyboard?.rows || []).findIndex((row) => row.id === rowId);
    if (index < 0) return undefined;
    const localY = Math.min(Math.max(index * STORYBOARD_ROW_HEIGHT + STORYBOARD_ROW_HEIGHT / 2 - scrollTop, 4), storyboardTableHeight(node.height) - 4);
    return node.position.y + STORYBOARD_HEADER_HEIGHT + localY;
}
