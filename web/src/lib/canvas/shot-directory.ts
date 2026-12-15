import type { CanvasShot, CreationTarget, DrawTotals, ShotReport, TargetRef } from "@/services/api/canvas-shots";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import { creationRoot } from "./team-shot";

export function nextShotCode(shots: CanvasShot[], episode: number, after?: CanvasShot) {
    let last = 0;
    for (const shot of shots) {
        if (shot.episode !== episode) continue;
        if (!after) last = Math.max(last, shot.number);
        else if (after.number === shot.number) last = Math.max(last, shot.supplement);
    }
    let suffix = "";
    if (after) {
        for (let n = last + 1; n > 0; n = Math.floor((n - 1) / 26)) suffix = String.fromCharCode(65 + ((n - 1) % 26)) + suffix;
    }
    return "E" + String(episode).padStart(2, "0") + "-S" + String(after?.number ?? last + 1).padStart(3, "0") + suffix;
}

export type ShotItem = {
    key: string;
    ref: TargetRef;
    saved?: CreationTarget;
    node?: CanvasNodeData;
    totals?: DrawTotals;
    shotId: string;
    selected: boolean;
};
export type ShotGroup = { key: string; name: string; shot?: CanvasShot; items: ShotItem[]; images: number; videos: number; charged: number };

export function shotDirectory(report: ShotReport, canvasId: string, nodes: CanvasNodeData[], links: CanvasConnection[], selected: Set<string>) {
    const groups = new Map<string, ShotGroup>();
    const items = new Map<string, ShotItem>();
    const rowShots = new Map<string, string>();
    const origins = new Map<string, string>();
    const totals = new Map(report.totals.map((t) => [t.creationId, t]));
    for (const shot of report.shots) {
        groups.set(shot.id, { key: shot.id, name: shot.title, shot, items: [], images: 0, videos: 0, charged: 0 });
        if (shot.canvasId === canvasId && shot.rowKey) rowShots.set(shot.rowKey, shot.id);
    }
    for (const link of links) {
        if (link.storyboardRowId && (link.relation === "storyboard-output" || link.relation === "batch-output")) origins.set(link.toNodeId, "row:" + JSON.stringify([link.fromNodeId, link.storyboardRowId]));
    }
    const keyOf = (cid: string, kind: string, root: string) => JSON.stringify([cid, kind, root]);
    for (const saved of report.targets) {
        const key = keyOf(saved.canvasId, saved.kind, saved.rootId);
        const { rootId, kind, title, rowKey } = saved;
        items.set(key, { key, saved, ref: { rootId, kind, title, rowKey }, shotId: saved.shotId, totals: totals.get(saved.id), selected: false });
    }
    for (const node of nodes) {
        if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video) continue;
        const rootId = creationRoot(node);
        const key = keyOf(canvasId, node.type, rootId);
        let item = items.get(key);
        if (!item) {
            const rowKey = node.metadata?.independentCreation ? undefined : origins.get(rootId);
            item = { key, ref: { rootId, kind: node.type === CanvasNodeType.Image ? "image" : "video", title: node.title, rowKey }, shotId: rowKey ? rowShots.get(rowKey) || "" : "", selected: false };
            items.set(key, item);
        }
        if (!item.node || selected.has(node.id) || (!item.selected && node.id === rootId)) item.node = node;
        item.selected ||= selected.has(node.id);
    }
    for (const item of items.values()) {
        let group = groups.get(item.shotId);
        if (!group) {
            group = { key: item.key, name: item.node?.title || item.ref.title, items: [], images: 0, videos: 0, charged: 0 };
            groups.set(group.key, group);
        }
        group.items.push(item);
        group[item.ref.kind === "image" ? "images" : "videos"] += item.totals?.draws ?? 0;
        group.charged += item.totals?.charged ?? 0;
    }
    return { groups: [...groups.values()], selectedItems: [...items.values()].filter((item) => item.selected) };
}

export function drawReport(groups: ShotGroup[], byItem: boolean) {
    const rows: { group: ShotGroup; item?: ShotItem; draws: number; settled: number; refunded: number; charged: number }[] = [];
    let images = 0;
    let videos = 0;
    let charged = 0;
    let independent = 0;
    for (const group of groups) {
        images += group.images;
        videos += group.videos;
        charged += group.charged;
        if (!group.shot) independent++;
        if (group.shot && !byItem) {
            let settled = 0;
            let refunded = 0;
            for (const item of group.items) {
                settled += item.totals?.settled ?? 0;
                refunded += item.totals?.refunded ?? 0;
            }
            rows.push({ group, draws: group.images + group.videos, settled, refunded, charged: group.charged });
        } else {
            for (const item of group.items) {
                const { draws = 0, settled = 0, refunded = 0, charged = 0 } = item.totals ?? {};
                rows.push({ group, item, draws, settled, refunded, charged });
            }
        }
    }
    rows.sort((a, b) => b.draws - a.draws);
    return { rows, independent, images, videos, charged, draws: images + videos };
}
