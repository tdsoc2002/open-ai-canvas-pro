import { ApiError, compactApiParams, http, serializeApiParams } from "./request";

export type CostView = "members" | "canvases" | "matrix" | "shots" | "models" | "days" | "orders" | "folders";
export type TeamCostFilter = {
    timeBasis?: "created";
    spaceId?: string;
    folderId?: string;
    noFolder?: "true";
    noShot?: "true";
    from?: string;
    to?: string;
    userId?: string;
    canvasId?: string;
    shotId?: string;
    source?: string;
    status?: string;
    model?: string;
    capability?: string;
    includeGroups?: "true";
};
export type TeamCostTotals = {
    orders: number;
    draws: number;
    settledDraws: number;
    imageDraws: number;
    videoDraws: number;
    settledImages: number;
    settledVideos: number;
    refunds: number;
    pending: number;
    charged: number;
    held: number;
    released: number;
    reserved: number;
    images: number;
    videos: number;
    texts: number;
    audios: number;
};
export type TeamCostGroup = TeamCostTotals & {
    teamId?: string;
    teamName?: string;
    userId?: string;
    member?: string;
    canvasId?: string;
    canvas?: string;
    source?: string;
    folderId?: string;
    folder?: string;
    shotId?: string;
    shot?: string;
    model?: string;
    day?: string;
};
export type TeamCostOrder = {
    canvasAvailable: boolean;
    id: string;
    taskId: string;
    taskStatus: string;
    teamId: string;
    teamName: string;
    userId: string;
    member: string;
    membershipId: string;
    canvasId: string;
    canvas: string;
    folder: string;
    nodeId: string;
    creationId?: string;
    shotId: string;
    shot: string;
    model: string;
    capability: string;
    status: string;
    reserved: number;
    charged: number;
    held: number;
    released: number;
    createdAt: string;
    settledAt: string | null;
    refundedAt: string | null;
};
type CostReport = { summary: TeamCostTotals; groups: TeamCostGroup[]; orders: TeamCostOrder[] };
const path = (teamId: string) => `/teams/${encodeURIComponent(teamId)}/consumption`;
export function getTeamCosts(teamId: string, query: TeamCostFilter & { view: CostView | "cards"; canvasIds?: string[]; page?: number }, signal?: AbortSignal) {
    return http.get<CostReport>(path(teamId), { params: serializeApiParams(compactApiParams({ ...query, pageSize: 20 })), signal });
}
export async function downloadTeamCosts(teamId: string, view: CostView | "workbook", filter: TeamCostFilter) {
    const workbook = view === "workbook";
    const ext = workbook ? "xlsx" : "csv";
    const contentType = workbook ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv";
    try {
        const response = await http.raw<Blob>({ method: "get", url: path(teamId) + "/export." + ext, params: compactApiParams({ ...filter, view: workbook ? undefined : view }), responseType: "blob", timeout: 120000 });
        if (!response.data.type.startsWith(contentType)) throw new Error("未取得有效的消费报表");
        return response.data;
    } catch (error) {
        const body = error instanceof ApiError ? (error.cause as { response?: { data?: unknown } } | undefined)?.response?.data : undefined;
        if (error instanceof ApiError && body instanceof Blob && body.type.startsWith("application/json")) {
            const envelope = JSON.parse(await body.text());
            if (envelope.msg) throw new ApiError(envelope.msg, { status: error.status, code: envelope.code, reason: envelope.reason, cause: error });
        }
        throw error;
    }
}
