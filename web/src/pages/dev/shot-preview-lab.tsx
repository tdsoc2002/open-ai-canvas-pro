import { useState } from "react";
import { Button } from "antd";
import { useSearchParams } from "react-router";
import { CanvasShotPanel } from "@/pages/canvas/canvas-shot-panel";
import type { CanvasShot, DrawRecord, ShotReport } from "@/services/api/canvas-shots";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const canvasId = "local-shot-preview";
const shots: CanvasShot[] = [
    { canvasId, id: "dawn", code: "E01-S001", episode: 1, number: 1, supplement: 0, title: "海岸初醒" },
    { canvasId, id: "city", code: "E01-S002", episode: 1, number: 2, supplement: 0, title: "霓虹追踪" },
    { canvasId, id: "return", code: "E02-S001", episode: 2, number: 1, supplement: 0, title: "故人归来" },
];

const media = [
    { shotId: "dawn", title: "海岸晨光 · 首帧", src: "/images/creation-home-coast-dawn.webp", draws: 23, refunds: 2, running: 1 },
    { shotId: "dawn", title: "沿海岸线缓慢推进", src: "/images/creation-home-coast-dusk.webp", video: true, draws: 5, refunds: 0, running: 1 },
    { shotId: "city", title: "雨夜街口 · 首帧", src: "/short-drama-styles/cyberpunk-neon.jpg", draws: 4, refunds: 0, running: 0 },
    { shotId: "city", title: "穿过霓虹街区", src: "/short-drama-styles/cyber-anime.jpg", video: true, draws: 8, refunds: 1, running: 0 },
    { shotId: "return", title: "庭院重逢", src: "/short-drama-styles/period-live-action.jpg", draws: 6, refunds: 1, running: 0 },
    { shotId: "return", title: "人物回眸", src: "/short-drama-styles/palace-hanfu.jpg", video: true, draws: 3, refunds: 0, running: 0 },
    { shotId: "", title: "图片", prompt: "青山入雾，远处一叶小舟", src: "/short-drama-styles/ink-narrative.jpg", draws: 9, refunds: 0, running: 0 },
    { shotId: "", title: "视频", prompt: "镜头跟随侠客穿过竹林", src: "/short-drama-styles/wuxia-swordsman.jpg", video: true, draws: 2, refunds: 1, running: 1 },
    { shotId: "", title: "色调参考.jpg", src: "/short-drama-styles/watercolor.jpg", draws: 0, refunds: 0, running: 0 },
    { shotId: "", title: "独立副本", src: "/short-drama-styles/ink-narrative.jpg", copy: true, draws: 0, refunds: 0, running: 0 },
];

const nodes: CanvasNodeData[] = [];
const records: Record<string, DrawRecord[]> = {};
const report: ShotReport = { shots, mineOnly: false, targets: [], totals: [] };
for (const [index, asset] of media.entries()) {
    const id = "sample-" + (index + 1);
    const kind = asset.video ? CanvasNodeType.Video : CanvasNodeType.Image;
    nodes.push({
        id,
        type: kind,
        title: asset.title,
        width: 320,
        height: 180,
        position: { x: 0, y: 0 },
        metadata: {
            ...(asset.video ? { previewContent: asset.src } : { content: asset.src }),
            prompt: asset.prompt,
            independentCreation: asset.copy,
        },
    });
    if (!asset.draws) continue;
    report.targets.push({ canvasId, id, rootId: id, kind, title: asset.title, number: index + 1, shotId: asset.shotId });
    const orders = Array.from({ length: asset.draws }, (_, i): DrawRecord => {
        const status = i < asset.running ? "running" : i < asset.running + asset.refunds ? "refunded" : "settled";
        return {
            id: id + "-" + i,
            status,
            member: ["小林", "阿南", "小周"][(index + i) % 3],
            model: asset.video ? "视频样例 · 5 秒" : "图片样例 · 2K",
            createdAt: new Date(Date.UTC(2026, 11, 13, 9, 30 - index - i * 5)).toISOString(),
            charged: status === "settled" ? (asset.video ? 12 : 1.5) * 1_000_000 : 0,
        };
    });
    records[id] = orders;
    report.totals.push({
        creationId: id,
        draws: orders.length,
        settled: orders.filter((o) => o.status === "settled").length,
        refunded: orders.filter((o) => o.status === "refunded").length,
        charged: orders.reduce((sum, o) => sum + o.charged, 0),
    });
}

const independent = { ...report, shots: [], targets: report.targets.map((target) => ({ ...target, shotId: "" })) };

export default function ShotPreviewLab() {
    const [params, setParams] = useSearchParams();
    const grouped = params.get("mode") === "grouped";
    const [open, setOpen] = useState(true);
    return (
        <main className="grid min-h-dvh place-items-center bg-background">
            {open ? (
                <CanvasShotPanel
                    key={String(grouped)}
                    canvasId={canvasId}
                    scope="dev-shot-preview"
                    nodes={nodes}
                    connections={[]}
                    selected={new Set()}
                    onClose={() => setOpen(false)}
                    preview={{
                        report: grouped ? report : independent,
                        records,
                        tools: (
                            <>
                                <span className="text-caption text-muted-foreground">本地样例 · 只读</span>
                                <div className="shot-tabs" role="group" aria-label="样例场景">
                                    <button type="button" aria-pressed={!grouped} onClick={() => setParams({})}>
                                        未建镜
                                    </button>
                                    <button type="button" aria-pressed={grouped} onClick={() => setParams({ mode: "grouped" })}>
                                        已建镜
                                    </button>
                                </div>
                            </>
                        ),
                    }}
                />
            ) : (
                <Button onClick={() => setOpen(true)}>打开抽卡统计样例</Button>
            )}
        </main>
    );
}
