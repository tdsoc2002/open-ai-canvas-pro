import { http } from "./request";

export type CanvasShot = {
    id: string;
    code: string;
    episode: number;
    number: number;
    supplement: number;
    title: string;
    canvasId: string;
    rowKey?: string;
};
export type TargetRef = { rootId: string; kind: "image" | "video"; title: string; rowKey?: string };
export type CreationTarget = TargetRef & { id: string; canvasId: string; shotId: string; number: number };
export type DrawTotals = { creationId: string; draws: number; settled: number; refunded: number; charged: number };
export type ShotReport = { shots: CanvasShot[]; targets: CreationTarget[]; totals: DrawTotals[]; mineOnly: boolean };
export type DrawRecord = { id: string; member: string; model: string; status: string; createdAt: string; charged: number };
export type ShotAction = "create" | "insert" | "assign" | "detach" | "rename" | "table";
export type ShotChange = { action: ShotAction; episode?: number; title?: string; shotId?: string; tableId?: string; targets?: TargetRef[] };

const path = (canvasId: string) => `/canvas-projects/${encodeURIComponent(canvasId)}/shots`;
export function getCanvasShots(canvasId: string, signal: AbortSignal) {
    return http.get<ShotReport>(path(canvasId), { signal });
}
export function getCanvasDraws(canvasId: string, creationId: string, page: number, signal: AbortSignal) {
    return http.get<DrawRecord[]>(path(canvasId), { params: { creationId, page }, signal });
}
export function changeCanvasShots(canvasId: string, change: ShotChange) {
    return http.post<CanvasShot>(path(canvasId), change);
}
