import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useOutletContext, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Checkbox, DatePicker, Dropdown, Select, Space, Table, Tabs, Tag, type TableColumnsType } from "antd";
import dayjs from "dayjs";
import {
    ArrowRight,
    AudioLines,
    BarChart3,
    CalendarDays,
    ChartNoAxesCombined,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Clapperboard,
    Coins,
    Cpu,
    Download,
    FileText,
    Film,
    Folder,
    Grid2x2,
    Image,
    Layers,
    LockKeyhole,
    ReceiptText,
    RefreshCw,
    SlidersHorizontal,
    Sparkles,
    Users,
    Video,
    type IconComponent,
} from "@/components/ui/icons";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { StatusBadge } from "@/components/ui/base/badges";
import { EmptyState } from "@/components/ui/product/empty-state";
import { WorkspacePage } from "@/components/layout/workspace-page";
import { teamKeys } from "@/lib/team-query-keys";
import { workspacePath } from "@/lib/workspace-routes";
import { useUserStore } from "@/stores/use-user-store";
import { startBrowserDownload } from "@/services/browser-download";
import type { TeamSummary } from "@/services/api/teams";
import { downloadTeamCosts, getTeamCosts, type CostView, type TeamCostFilter, type TeamCostGroup, type TeamCostOrder, type TeamCostTotals } from "@/services/api/team-cost";
import { TeamIconTile, TeamMemberAvatar, TeamTableSection, TeamTableSkeleton } from "./team-management-page";
import "./consumption.css";

const views: Record<CostView, string> = { canvases: "画布", shots: "镜头成本", members: "成员", matrix: "成员 × 画布", folders: "文件夹", models: "模型", days: "每日消费", orders: "订单明细" };
const viewIcons: Record<CostView, IconComponent> = {
    canvases: Layers,
    shots: Clapperboard,
    members: Users,
    matrix: Grid2x2,
    folders: Folder,
    models: Cpu,
    days: CalendarDays,
    orders: ReceiptText,
};
const capabilities: Record<string, string> = { image: "图片", video: "视频", text: "文本", audio: "音频" };
const statuses: Record<string, string> = { settled: "已结算", refunded: "已退回", running: "生成中", reserved: "已冻结", uncertain: "待核对" };
const tasks: Record<string, string> = { succeeded: "成功", failed: "失败", cancelled: "已取消", queued: "排队中", running: "生成中" };
const dateFormat = "YYYY-MM-DD";
const clearShot = { shotId: undefined, shot: undefined, noShot: undefined };
const clearCanvas = { ...clearShot, canvasId: undefined, canvas: undefined, source: undefined };
const clearFolder = { folderId: undefined, folder: undefined, noFolder: undefined };
const clearSpace = { spaceId: undefined, space: undefined };
const clearMember = { userId: undefined, member: undefined };
const clearGroups = { ...clearSpace, ...clearMember, ...clearFolder, ...clearCanvas, model: undefined };

const points = (micro: number) => (micro / 1_000_000).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const compactPoints = (micro: number) => (micro / 1_000_000).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sharePercent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));
const clock = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

function shotLabel(row: TeamCostOrder | TeamCostGroup) {
    return row.shotId ? row.shot || row.shotId : "未关联镜头";
}

function formatShare(ratio: number) {
    if (ratio <= 0) return "0%";
    if (ratio < 0.001) return "<0.1%";
    return sharePercent.format(ratio);
}

/* =========================================================================
   1A. 消费分析页：核心 KPI 四卡矩阵（带图标徽章 + 比例微图）
   ========================================================================= */
function ConsumptionSummary({ summary }: { summary: TeamCostTotals }) {
    const settledOrders = Math.max(0, summary.orders - summary.refunds - summary.pending);
    const avgPerDraw = summary.draws > 0 ? (summary.images + summary.videos) / summary.draws : 0;
    const settlementRate = summary.orders > 0 ? settledOrders / summary.orders : 0;
    const heldRatio = summary.reserved > 0 ? Math.min(1, summary.held / summary.reserved) : 0;

    const breakdown = [
        { key: "images" as const, label: "图片", amount: summary.images },
        { key: "videos" as const, label: "视频", amount: summary.videos },
        { key: "texts" as const, label: "文本", amount: summary.texts },
        { key: "audios" as const, label: "音频", amount: summary.audios },
    ];

    return (
        <section aria-label="消费概览" className="team-kpi-grid tabular-nums">
            <article className="team-kpi-card" data-featured="true">
                <div className="team-kpi-head">
                    <h2 className="team-kpi-label">
                        <TeamIconTile icon={Coins} tone="brand" />
                        已结算积分
                    </h2>
                    <span className="team-kpi-badge" data-tone="brand">
                        {settledOrders > 0 ? `${settledOrders.toLocaleString("zh-CN")} 笔实扣` : "实扣汇总"}
                    </span>
                </div>
                <div className="team-kpi-value-row">
                    <strong className="team-kpi-value">{points(summary.charged)}</strong>
                    <span className="team-kpi-unit">积分</span>
                </div>
                <div className="team-kpi-foot">
                    <div className="team-seg-bar" aria-hidden="true">
                        {summary.charged > 0 && breakdown.map(({ key, amount }) => (amount > 0 ? <span key={key} className="team-seg-fill" data-kind={key} style={{ width: `${(amount / summary.charged) * 100}%` }} /> : null))}
                    </div>
                    <ul className="team-kpi-meta" aria-label="实扣积分构成">
                        {breakdown.map(({ key, label, amount }) => (
                            <li key={key} className="inline-flex items-center gap-1">
                                <i className="team-dot" data-kind={key} aria-hidden="true" />
                                {label} <b>{compactPoints(amount)}</b>
                            </li>
                        ))}
                    </ul>
                </div>
            </article>

            <article className="team-kpi-card">
                <div className="team-kpi-head">
                    <h2 className="team-kpi-label">
                        <TeamIconTile icon={Clapperboard} tone="images" />
                        抽卡次数
                    </h2>
                    <span className="team-kpi-badge" data-tone={summary.draws > 0 ? "brand" : undefined}>
                        {summary.draws > 0 ? `每抽 ${compactPoints(avgPerDraw)}` : "均价 —"}
                    </span>
                </div>
                <div className="team-kpi-value-row">
                    <strong className="team-kpi-value">{summary.draws.toLocaleString("zh-CN")}</strong>
                    <span className="team-kpi-unit">次生成</span>
                </div>
                <div className="team-kpi-foot">
                    <div className="team-seg-bar" aria-hidden="true">
                        {summary.draws > 0 && (
                            <>
                                {summary.imageDraws > 0 && <span className="team-seg-fill" data-kind="images" style={{ width: `${(summary.imageDraws / summary.draws) * 100}%` }} />}
                                {summary.videoDraws > 0 && <span className="team-seg-fill" data-kind="videos" style={{ width: `${(summary.videoDraws / summary.draws) * 100}%` }} />}
                            </>
                        )}
                    </div>
                    <p className="team-kpi-meta">
                        <span>
                            图片 <b>{summary.imageDraws}</b> · 视频 <b>{summary.videoDraws}</b>
                        </span>
                        <span>
                            已结算 <b>{summary.settledDraws}</b>
                        </span>
                    </p>
                </div>
            </article>

            <article className="team-kpi-card">
                <div className="team-kpi-head">
                    <h2 className="team-kpi-label">
                        <TeamIconTile icon={ReceiptText} tone="success" />
                        生成订单
                    </h2>
                    <span className="team-kpi-badge" data-tone={summary.orders > 0 ? "success" : undefined}>
                        {summary.orders > 0 ? `结算 ${formatShare(settlementRate)}` : "无订单"}
                    </span>
                </div>
                <div className="team-kpi-value-row">
                    <strong className="team-kpi-value">{summary.orders.toLocaleString("zh-CN")}</strong>
                    <span className="team-kpi-unit">笔记录</span>
                </div>
                <div className="team-kpi-foot">
                    <div className="team-seg-bar" aria-hidden="true">
                        {summary.orders > 0 && (
                            <>
                                {settledOrders > 0 && <span className="team-seg-fill" data-kind="success" style={{ width: `${(settledOrders / summary.orders) * 100}%` }} />}
                                {summary.pending > 0 && <span className="team-seg-fill" data-kind="warning" style={{ width: `${(summary.pending / summary.orders) * 100}%` }} />}
                                {summary.refunds > 0 && <span className="team-seg-fill" data-kind="muted" style={{ width: `${(summary.refunds / summary.orders) * 100}%` }} />}
                            </>
                        )}
                    </div>
                    <p className="team-kpi-meta">
                        <span>
                            全退 <b>{summary.refunds}</b> 单
                        </span>
                        <span>
                            共退 <b>{compactPoints(summary.released)}</b> 积分
                        </span>
                    </p>
                </div>
            </article>

            <article className="team-kpi-card">
                <div className="team-kpi-head">
                    <h2 className="team-kpi-label">
                        <TeamIconTile icon={LockKeyhole} tone={summary.pending > 0 ? "warning" : "info"} />
                        仍冻结积分
                    </h2>
                    <span className="team-kpi-badge" data-tone={summary.pending > 0 ? "warning" : "success"}>
                        {summary.pending > 0 ? `${summary.pending} 笔待结算` : "暂无在途订单"}
                    </span>
                </div>
                <div className="team-kpi-value-row">
                    <strong className="team-kpi-value">{points(summary.held)}</strong>
                    <span className="team-kpi-unit">积分</span>
                </div>
                <div className="team-kpi-foot">
                    <div className="team-seg-bar" aria-hidden="true">
                        {summary.held > 0 && <span className="team-seg-fill" data-kind="warning" style={{ width: `${Math.max(6, heldRatio * 100)}%` }} />}
                    </div>
                    <p className="team-kpi-meta">
                        <span>预冻结累计</span>
                        <b>{compactPoints(summary.reserved)} 积分</b>
                    </p>
                </div>
            </article>
        </section>
    );
}

/* =========================================================================
   1B. 账单明细页：紧凑单行财务汇总条（把屏幕空间留给多维对账表格）
   ========================================================================= */
function LedgerSummaryStrip({ summary }: { summary: TeamCostTotals }) {
    const avgPerDraw = summary.draws > 0 ? (summary.images + summary.videos) / summary.draws : 0;
    return (
        <section aria-label="对账汇总" className="team-ledger-summary-strip tabular-nums">
            <div className="team-ledger-stat" data-featured="true">
                <div className="team-ledger-stat-head">
                    <span>已结算积分</span>
                    <strong>{points(summary.charged)}</strong>
                </div>
                <div className="team-ledger-stat-sub">
                    <span className="inline-flex items-center gap-1">
                        <i className="team-dot" data-kind="images" aria-hidden="true" />图 {compactPoints(summary.images)}
                    </span>
                    <span className="inline-flex items-center gap-1">
                        <i className="team-dot" data-kind="videos" aria-hidden="true" />视 {compactPoints(summary.videos)}
                    </span>
                    <span className="inline-flex items-center gap-1">
                        <i className="team-dot" data-kind="texts" aria-hidden="true" />文 {compactPoints(summary.texts)}
                    </span>
                    {summary.audios > 0 && (
                        <span className="inline-flex items-center gap-1">
                            <i className="team-dot" data-kind="audios" aria-hidden="true" />音 {compactPoints(summary.audios)}
                        </span>
                    )}
                </div>
            </div>
            <div className="team-ledger-stat">
                <div className="team-ledger-stat-head">
                    <span>抽卡次数</span>
                    <strong>{summary.draws.toLocaleString("zh-CN")}</strong>
                </div>
                <div className="team-ledger-stat-sub">
                    <span>
                        图 {summary.imageDraws} · 视 {summary.videoDraws}
                    </span>
                    <span>{summary.draws > 0 ? `均价 ${compactPoints(avgPerDraw)}/抽` : "均价 —"}</span>
                </div>
            </div>
            <div className="team-ledger-stat">
                <div className="team-ledger-stat-head">
                    <span>生成订单</span>
                    <strong>{summary.orders.toLocaleString("zh-CN")}</strong>
                </div>
                <div className="team-ledger-stat-sub">
                    <span>全退 {summary.refunds} 单</span>
                    <span>退回 {compactPoints(summary.released)} 积分</span>
                </div>
            </div>
            <div className="team-ledger-stat">
                <div className="team-ledger-stat-head">
                    <span>仍冻结积分</span>
                    <strong>{points(summary.held)}</strong>
                </div>
                <div className="team-ledger-stat-sub">
                    <span>{summary.pending > 0 ? `${summary.pending} 笔订单待结算` : "暂无在途订单"}</span>
                </div>
            </div>
        </section>
    );
}

/* =========================================================================
   1C. 结构化冷启动骨架（与真实卡片和图表版式 1:1 对齐，杜绝突兀大灰条）
   ========================================================================= */
function LedgerSummarySkeleton() {
    return (
        <section aria-label="正在加载对账汇总" className="team-ledger-summary-strip">
            {[0, 1, 2, 3].map((index) => (
                <div key={index} className="team-ledger-stat">
                    <div className="team-ledger-stat-head">
                        <i className="team-shimmer h-3 w-16" />
                        <i className="team-shimmer h-5 w-16" />
                    </div>
                    <div className="team-ledger-stat-sub">
                        <i className="team-shimmer h-2.5 w-32" />
                    </div>
                </div>
            ))}
        </section>
    );
}

function OverviewDashboardSkeleton() {
    const barHeights = [28, 46, 22, 68, 54, 34, 82, 44, 62, 38, 74, 52, 30, 48];
    return (
        <>
            <section aria-label="正在加载消费概览" className="team-kpi-grid">
                {[0, 1, 2, 3].map((index) => (
                    <article key={index} className="team-kpi-card">
                        <div className="team-kpi-head">
                            <span className="inline-flex items-center gap-2">
                                <i className="team-shimmer size-9" data-box="true" />
                                <i className="team-shimmer h-3.5 w-20" />
                            </span>
                            <i className="team-shimmer h-5 w-16" data-pill="true" />
                        </div>
                        <i className="team-shimmer h-7 w-28" />
                        <div className="team-kpi-foot">
                            <i className="team-shimmer h-1.5 w-full" data-pill="true" />
                            <div className="flex justify-between">
                                <i className="team-shimmer h-2.5 w-20" />
                                <i className="team-shimmer h-2.5 w-16" />
                            </div>
                        </div>
                    </article>
                ))}
            </section>
            <div className="team-charts-board">
                <section className="team-chart-card">
                    <div className="team-chart-head">
                        <div className="team-chart-title-group">
                            <i className="team-shimmer size-7" data-box="true" />
                            <i className="team-shimmer h-4 w-28" />
                        </div>
                        <i className="team-shimmer h-7 w-32" data-box="true" />
                    </div>
                    <i className="team-shimmer h-8 w-full" data-box="true" />
                    <div className="team-chart-skeleton-bars" aria-hidden="true">
                        {barHeights.map((h, i) => (
                            <i key={i} className="team-shimmer mx-auto w-3" style={{ height: `${h}%` }} />
                        ))}
                    </div>
                </section>
                <section className="team-chart-card">
                    <div className="team-chart-head">
                        <div className="team-chart-title-group">
                            <i className="team-shimmer size-7" data-box="true" />
                            <i className="team-shimmer h-4 w-28" />
                        </div>
                    </div>
                    <div className="team-donut-layout" aria-hidden="true">
                        <div className="team-donut-skeleton-ring" />
                        <div className="team-modality-list">
                            {[0, 1, 2].map((i) => (
                                <div key={i} className="flex items-center justify-between gap-3 rounded-lg border border-border/60 p-2.5">
                                    <div className="flex items-center gap-2.5">
                                        <i className="team-shimmer size-7" data-box="true" />
                                        <div className="grid gap-1.5">
                                            <i className="team-shimmer h-3.5 w-16" />
                                            <i className="team-shimmer h-2.5 w-20" />
                                        </div>
                                    </div>
                                    <i className="team-shimmer h-4 w-12" />
                                </div>
                            ))}
                        </div>
                    </div>
                </section>
            </div>
            <div className="team-charts-rankings">
                {[0, 1].map((panel) => (
                    <section key={panel} className="team-chart-card" aria-hidden="true">
                        <div className="team-chart-head">
                            <div className="team-chart-title-group">
                                <i className="team-shimmer size-7" data-box="true" />
                                <i className="team-shimmer h-4 w-32" />
                            </div>
                        </div>
                        <div className="grid gap-2.5">
                            {[72, 50, 32].map((w, idx) => (
                                <div key={idx} className="grid gap-2 rounded-lg bg-muted/40 p-2.5">
                                    <div className="flex justify-between">
                                        <i className="team-shimmer h-3.5" style={{ width: `${w}%` }} />
                                        <i className="team-shimmer h-3.5 w-14" />
                                    </div>
                                    <i className="team-shimmer h-1.5 w-full" data-pill="true" />
                                </div>
                            ))}
                        </div>
                    </section>
                ))}
            </div>
        </>
    );
}

/* =========================================================================
   2. 每日消费与抽卡堆叠柱状趋势图
   ========================================================================= */
type DailyBucket = {
    day: string;
    label: string;
    charged: number;
    images: number;
    videos: number;
    texts: number;
    audios: number;
    draws: number;
    orders: number;
};

function buildDailySeries(daysGroups: TeamCostGroup[], from: string | undefined, to: string | undefined, todayStr: string): DailyBucket[] {
    const byDay = new Map<string, TeamCostGroup>();
    for (const row of daysGroups) {
        if (row.day) byDay.set(row.day, row);
    }

    const toBucket = (day: string, showMonth: boolean): DailyBucket => {
        const hit = byDay.get(day);
        return {
            day,
            label: showMonth ? day.slice(5) : day.slice(8),
            charged: hit?.charged ?? 0,
            images: hit?.images ?? 0,
            videos: hit?.videos ?? 0,
            texts: hit?.texts ?? 0,
            audios: hit?.audios ?? 0,
            draws: hit?.draws ?? 0,
            orders: hit?.orders ?? 0,
        };
    };

    if (from && to) {
        const start = dayjs(from);
        const end = dayjs(to);
        const span = end.diff(start, "day") + 1;
        if (span >= 1 && span <= 42) {
            const crossMonth = start.month() !== end.month();
            return Array.from({ length: span }, (_, index) => toBucket(start.add(index, "day").format(dateFormat), crossMonth || span <= 14));
        }
    }

    const activeDays = [...byDay.keys()].sort((a, b) => a.localeCompare(b));
    if (activeDays.length > 0) {
        return activeDays.slice(-31).map((day) => toBucket(day, true));
    }

    const fallbackStart = dayjs(todayStr).subtract(13, "day");
    return Array.from({ length: 14 }, (_, index) => toBucket(fallbackStart.add(index, "day").format(dateFormat), true));
}

function DailyTrendPanel({ series, onSelectDay }: { series: DailyBucket[]; onSelectDay: (day: string) => void }) {
    const [metric, setMetric] = useState<"charged" | "draws">("charged");
    const [hoverDay, setHoverDay] = useState<string | null>(null);

    const maxValue = useMemo(() => {
        const raw = Math.max(0, ...series.map((item) => (metric === "charged" ? item.charged : item.draws)));
        return raw > 0 ? raw : 1;
    }, [metric, series]);

    const peakBucket = useMemo(() => {
        let best: DailyBucket | undefined;
        for (const item of series) {
            const score = metric === "charged" ? item.charged : item.draws;
            const bestScore = best ? (metric === "charged" ? best.charged : best.draws) : 0;
            if (score > bestScore) best = item;
        }
        return best;
    }, [metric, series]);

    const inspected = (hoverDay ? series.find((item) => item.day === hoverDay) : undefined) ?? peakBucket;
    const hasAnyValue = series.some((item) => item.orders > 0 || item.charged > 0 || item.draws > 0);
    const labelStride = series.length > 24 ? 3 : series.length > 14 ? 2 : 1;

    return (
        <section className="team-chart-card tabular-nums" aria-label="每日消费趋势">
            <div className="team-chart-head">
                <div className="team-chart-title-group">
                    <TeamIconTile icon={ChartNoAxesCombined} tone="brand" />
                    <h2>每日消费趋势</h2>
                </div>
                <div className="team-chart-switch" role="group" aria-label="趋势指标切换">
                    <button type="button" aria-pressed={metric === "charged"} onClick={() => setMetric("charged")}>
                        <Coins aria-hidden="true" />
                        积分消耗
                    </button>
                    <button type="button" aria-pressed={metric === "draws"} onClick={() => setMetric("draws")}>
                        <Clapperboard aria-hidden="true" />
                        每日抽卡次数
                    </button>
                </div>
            </div>

            <div className="team-trend-stage">
                <div className="team-trend-inspector" aria-live="polite">
                    {inspected && hasAnyValue ? (
                        <>
                            <span className="team-trend-inspector-date">
                                <CalendarDays className="size-3.5 text-[color:var(--team-ink-muted)]" aria-hidden="true" />
                                {hoverDay ? inspected.day : `峰值 ${inspected.day}`}
                            </span>
                            <div className="team-trend-inspector-values">
                                <span>
                                    实扣 <b>{compactPoints(inspected.charged)}</b>
                                </span>
                                <span>
                                    <i className="team-dot" data-kind="images" aria-hidden="true" />图 <b>{compactPoints(inspected.images)}</b>
                                </span>
                                <span>
                                    <i className="team-dot" data-kind="videos" aria-hidden="true" />视 <b>{compactPoints(inspected.videos)}</b>
                                </span>
                                {inspected.texts > 0 && (
                                    <span>
                                        <i className="team-dot" data-kind="texts" aria-hidden="true" />文 <b>{compactPoints(inspected.texts)}</b>
                                    </span>
                                )}
                                {inspected.audios > 0 && (
                                    <span>
                                        <i className="team-dot" data-kind="audios" aria-hidden="true" />音 <b>{compactPoints(inspected.audios)}</b>
                                    </span>
                                )}
                                <span>
                                    抽卡 <b>{inspected.draws}</b> 次
                                </span>
                            </div>
                        </>
                    ) : (
                        <>
                            <span className="team-trend-inspector-date">
                                <CalendarDays className="size-3.5 text-[color:var(--team-ink-muted)]" aria-hidden="true" />
                                所选周期暂无日消费峰值
                            </span>
                            <div className="team-trend-inspector-values">
                                <span>产生图片、视频或文本结算后自动绘制每日分模态柱状图</span>
                            </div>
                        </>
                    )}
                </div>

                <div className="team-trend-plot" onMouseLeave={() => setHoverDay(null)}>
                    <div className="team-trend-yaxis" aria-hidden="true">
                        <span>{hasAnyValue ? (metric === "charged" ? compactPoints(maxValue) : maxValue) : metric === "charged" ? "0.00" : "0"}</span>
                        <span>{hasAnyValue ? (metric === "charged" ? compactPoints(maxValue / 2) : Math.round(maxValue / 2)) : "—"}</span>
                        <span>0</span>
                    </div>
                    <div className="team-trend-canvas">
                        <div className="team-trend-gridlines" aria-hidden="true">
                            <i />
                            <i />
                            <i />
                        </div>
                        <div className="team-trend-bars" role="list" aria-label="每日柱状序列">
                            {series.map((item, index) => {
                                const val = metric === "charged" ? item.charged : item.draws;
                                const ratio = hasAnyValue && val > 0 ? Math.max(0.06, val / maxValue) : 0;
                                const active = inspected?.day === item.day && hasAnyValue;
                                const showTick = index === 0 || index === series.length - 1 || index % labelStride === 0;
                                return (
                                    <button
                                        key={item.day}
                                        type="button"
                                        className="team-trend-col"
                                        data-active={active || undefined}
                                        disabled={item.orders === 0}
                                        aria-label={`${item.day} 实扣 ${compactPoints(item.charged)} 积分，抽卡 ${item.draws} 次`}
                                        onMouseEnter={() => setHoverDay(item.day)}
                                        onFocus={() => setHoverDay(item.day)}
                                        onClick={() => item.orders > 0 && onSelectDay(item.day)}
                                    >
                                        <span className="team-trend-stack" style={{ height: ratio > 0 ? `calc((100% - 24px) * ${ratio})` : "3px" }}>
                                            {metric === "charged" && item.charged > 0 ? (
                                                <>
                                                    {item.images > 0 && <i className="team-trend-seg" data-kind="images" style={{ height: `${(item.images / item.charged) * 100}%` }} />}
                                                    {item.videos > 0 && <i className="team-trend-seg" data-kind="videos" style={{ height: `${(item.videos / item.charged) * 100}%` }} />}
                                                    {item.texts > 0 && <i className="team-trend-seg" data-kind="texts" style={{ height: `${(item.texts / item.charged) * 100}%` }} />}
                                                    {item.audios > 0 && <i className="team-trend-seg" data-kind="audios" style={{ height: `${(item.audios / item.charged) * 100}%` }} />}
                                                </>
                                            ) : metric === "draws" && item.draws > 0 ? (
                                                <i className="team-trend-seg" data-kind="draws" style={{ height: "100%" }} />
                                            ) : null}
                                        </span>
                                        <span className="team-trend-x" data-dense={!showTick || undefined}>
                                            {showTick ? item.label : ""}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>
            </div>
        </section>
    );
}

/* =========================================================================
   3. 创作模态成本构成环图 + 模态单抽效率卡
   ========================================================================= */
function ModalityDonutPanel({ summary, activeCapability, onToggleCapability }: { summary: TeamCostTotals; activeCapability?: string; onToggleCapability: (capability: string | undefined) => void }) {
    const [hovered, setHovered] = useState<string | null>(null);

    const modalities = [
        {
            capability: "image",
            tone: "images" as const,
            label: "图片生成",
            icon: Image,
            amount: summary.images,
            draws: summary.imageDraws,
            color: "var(--team-kind-images)",
            offset: 0,
        },
        {
            capability: "video",
            tone: "videos" as const,
            label: "视频生成",
            icon: Video,
            amount: summary.videos,
            draws: summary.videoDraws,
            color: "var(--team-kind-videos)",
            offset: summary.images,
        },
        {
            capability: "text",
            tone: "texts" as const,
            label: "文本推理",
            icon: FileText,
            amount: summary.texts,
            draws: 0,
            color: "var(--team-kind-texts)",
            offset: summary.images + summary.videos,
        },
        {
            capability: "audio",
            tone: "audios" as const,
            label: "音频生成",
            icon: AudioLines,
            amount: summary.audios,
            draws: 0,
            color: "var(--team-kind-audios)",
            offset: summary.images + summary.videos + summary.texts,
        },
    ];

    const activeModalities = modalities.filter((m) => m.amount > 0);
    const arcGap = activeModalities.length > 1 ? 0.9 : 0;
    const focused = modalities.find((m) => m.capability === (hovered || activeCapability));

    return (
        <section className="team-chart-card tabular-nums" aria-label="创作模态构成">
            <div className="team-chart-head">
                <div className="team-chart-title-group">
                    <TeamIconTile icon={Sparkles} tone="videos" />
                    <h2>创作模态构成</h2>
                </div>
            </div>

            <div className="team-donut-layout" onMouseLeave={() => setHovered(null)}>
                <div className="team-donut-figure" aria-hidden="true">
                    <svg viewBox="0 0 120 120" fill="none">
                        {summary.charged <= 0 && <circle cx="60" cy="60" r="46" stroke="var(--team-track)" strokeWidth="13" />}
                        {summary.charged > 0 &&
                            modalities.map(({ capability, amount, offset, color }) => {
                                if (amount <= 0) return null;
                                const pct = (amount / summary.charged) * 100;
                                const gap = Math.min(arcGap, pct * 0.45);
                                const arc = Math.max(0.35, pct - gap);
                                const start = (offset / summary.charged) * 100 + gap / 2;
                                const isFocused = focused?.capability === capability;
                                const dimmed = Boolean(focused && !isFocused);
                                return (
                                    <circle
                                        key={capability}
                                        className="team-donut-arc"
                                        data-dimmed={dimmed || undefined}
                                        cx="60"
                                        cy="60"
                                        r="46"
                                        pathLength={100}
                                        transform="rotate(-90 60 60)"
                                        stroke={color}
                                        strokeWidth={isFocused ? 14.5 : 12.5}
                                        strokeDasharray={`${arc} ${100 - arc}`}
                                        strokeDashoffset={-start}
                                    />
                                );
                            })}
                    </svg>
                    <div className="team-donut-center">
                        <span>{focused ? focused.label : "总实扣积分"}</span>
                        <strong>{compactPoints(focused ? focused.amount : summary.charged)}</strong>
                        {summary.charged > 0 && <small>{focused ? formatShare(focused.amount / summary.charged) : "100%"}</small>}
                    </div>
                </div>

                <div className="team-modality-list">
                    {modalities.map(({ capability, tone, label, icon, amount, draws }) => {
                        const share = summary.charged > 0 ? amount / summary.charged : 0;
                        const selected = activeCapability === capability;
                        const avg = draws > 0 ? `${compactPoints(amount / draws)}/抽` : capability === "text" || capability === "audio" ? "按请求或 Token 计费" : "暂无抽卡";
                        return (
                            <button
                                key={capability}
                                type="button"
                                className="team-modality-row"
                                aria-pressed={selected}
                                onMouseEnter={() => setHovered(capability)}
                                onFocus={() => setHovered(capability)}
                                onClick={() => onToggleCapability(selected ? undefined : capability)}
                            >
                                <TeamIconTile icon={icon} tone={tone} size="sm" />
                                <div className="team-modality-main">
                                    <div className="team-modality-name">
                                        <i className="team-dot" data-kind={tone} aria-hidden="true" />
                                        {label}
                                    </div>
                                    <div className="team-modality-sub">{draws > 0 ? `${draws} 抽 · 均价 ${avg}` : avg}</div>
                                </div>
                                <div className="team-modality-stats">
                                    <strong>{compactPoints(amount)}</strong>
                                    <span>{formatShare(share)}</span>
                                </div>
                            </button>
                        );
                    })}
                </div>
            </div>
        </section>
    );
}

/* =========================================================================
   4. 项目画布消耗排行 + 成员/模型消耗分布图（含零数据视觉占位）
   ========================================================================= */
function RankPlaceholder({ caption, action }: { caption: string; action?: ReactNode }) {
    return (
        <div className="team-rank-placeholder">
            <div className="team-rank-ghost-list" aria-hidden="true">
                {[74, 48, 28].map((width, index) => (
                    <div key={index} className="team-rank-ghost-item">
                        <span className="team-rank-index">{String(index + 1).padStart(2, "0")}</span>
                        <span className="team-rank-ghost-bar">
                            <i style={{ width: `${width}%` }} />
                        </span>
                        <span className="text-xs text-muted-foreground">0.00</span>
                    </div>
                ))}
            </div>
            <div className="team-rank-placeholder-foot">
                <span>{caption}</span>
                {action}
            </div>
        </div>
    );
}

function formatRankCostDetail(row: TeamCostGroup) {
    const parts: string[] = [];
    if (row.images > 0) parts.push(`图片 ${compactPoints(row.images)}`);
    if (row.videos > 0) parts.push(`视频 ${compactPoints(row.videos)}`);
    if (row.texts > 0) parts.push(`文本 ${compactPoints(row.texts)}`);
    if (row.audios > 0) parts.push(`音频 ${compactPoints(row.audios)}`);
    if (parts.length > 0) return parts.join(" · ");
    if (row.held > 0) return `冻结 ${compactPoints(row.held)}`;
    return "实扣 0.00";
}

function formatRankOrderDetail(row: TeamCostGroup) {
    if (row.pending > 0) return `订单 ${row.orders} 笔 · 待结算 ${row.pending} 笔`;
    if (row.refunds > 0) return `订单 ${row.orders} 笔 · 退回 ${row.refunds} 笔`;
    return `订单 ${row.orders} 笔`;
}

function TopCanvasesPanel({
    rows,
    totalCharged,
    hasOrders,
    allTime,
    teamId,
    onChooseAllTime,
    onDrill,
}: {
    rows: TeamCostGroup[];
    totalCharged: number;
    hasOrders: boolean;
    allTime: boolean;
    teamId: string;
    onChooseAllTime: () => void;
    onDrill: (row: TeamCostGroup) => void;
}) {
    const topRows = rows.slice(0, 5);
    const maxCharged = Math.max(1, topRows[0]?.charged ?? 0);

    return (
        <section className="team-chart-card tabular-nums" aria-label="项目画布消耗排行">
            <div className="team-chart-head">
                <div className="team-chart-title-group">
                    <TeamIconTile icon={Film} tone="images" />
                    <h2>项目画布消耗排行</h2>
                </div>
                {hasOrders && rows.length > 0 && <span className="team-kpi-badge">共 {rows.length} 个归属项</span>}
            </div>

            {hasOrders && topRows.length > 0 ? (
                <div className="team-rank-list" role="list">
                    {topRows.map((row, index) => {
                        const share = totalCharged > 0 ? row.charged / totalCharged : 0;
                        const barScale = row.charged > 0 ? Math.max(0.05, row.charged / maxCharged) : 0;
                        const name = [row.teamName, row.canvas || "未关联画布"].filter(Boolean).join(" · ");
                        return (
                            <button key={`${row.teamId || ""}:${row.canvasId || row.source || index}`} type="button" className="team-rank-row" data-top={index < 3 || undefined} onClick={() => onDrill(row)}>
                                <div className="team-rank-top">
                                    <div className="team-rank-identity">
                                        <span className="team-rank-index">{String(index + 1).padStart(2, "0")}</span>
                                        <span className="team-rank-name" title={name}>
                                            {name}
                                        </span>
                                    </div>
                                    <div className="team-rank-numbers">
                                        <strong>{compactPoints(row.charged)}</strong>
                                        <span>{formatShare(share)}</span>
                                    </div>
                                </div>
                                <div className="team-seg-bar" aria-hidden="true">
                                    {row.charged > 0 && (
                                        <>
                                            {row.images > 0 && <span className="team-seg-fill" data-kind="images" style={{ width: `${(row.images / row.charged) * barScale * 100}%` }} />}
                                            {row.videos > 0 && <span className="team-seg-fill" data-kind="videos" style={{ width: `${(row.videos / row.charged) * barScale * 100}%` }} />}
                                            {row.texts > 0 && <span className="team-seg-fill" data-kind="texts" style={{ width: `${(row.texts / row.charged) * barScale * 100}%` }} />}
                                            {row.audios > 0 && <span className="team-seg-fill" data-kind="audios" style={{ width: `${(row.audios / row.charged) * barScale * 100}%` }} />}
                                        </>
                                    )}
                                </div>
                                <div className="team-rank-meta">
                                    <span>{formatRankCostDetail(row)}</span>
                                    <span>{formatRankOrderDetail(row)}</span>
                                </div>
                            </button>
                        );
                    })}
                </div>
            ) : (
                <RankPlaceholder
                    caption="当前周期暂无画布项目产生消耗"
                    action={
                        !allTime ? (
                            <Button size="small" onClick={onChooseAllTime}>
                                查看全部时间
                            </Button>
                        ) : (
                            <Link className="team-cost-canvas-link" to={workspacePath("/canvas", teamId)}>
                                前往画布
                                <ChevronRight className="size-3.5" />
                            </Link>
                        )
                    }
                />
            )}
        </section>
    );
}

function MemberAndModelPanel({
    owner,
    mode,
    onModeChange,
    memberRows,
    modelRows,
    totalCharged,
    hasOrders,
    billingHref,
    onSelectMember,
    onSelectModel,
}: {
    owner: boolean;
    mode: "members" | "models";
    onModeChange: (mode: "members" | "models") => void;
    memberRows: TeamCostGroup[];
    modelRows: TeamCostGroup[];
    totalCharged: number;
    hasOrders: boolean;
    billingHref: string;
    onSelectMember: (row: TeamCostGroup) => void;
    onSelectModel: (row: TeamCostGroup) => void;
}) {
    const activeMode = owner ? mode : "models";
    const rows = (activeMode === "members" ? memberRows : modelRows).slice(0, 5);
    const maxCharged = Math.max(1, rows[0]?.charged ?? 0);

    return (
        <section className="team-chart-card tabular-nums" aria-label={activeMode === "members" ? "成员消耗排行" : "模型消耗排行"}>
            <div className="team-chart-head">
                <div className="team-chart-title-group">
                    <TeamIconTile icon={activeMode === "members" ? Users : Cpu} tone={activeMode === "members" ? "brand" : "info"} />
                    <h2>{owner ? "成员与模型消耗分布" : "模型消耗分布"}</h2>
                </div>
                {owner && (
                    <div className="team-chart-switch" role="group" aria-label="排行维度切换">
                        <button type="button" aria-pressed={activeMode === "members"} onClick={() => onModeChange("members")}>
                            <Users aria-hidden="true" />
                            按成员
                        </button>
                        <button type="button" aria-pressed={activeMode === "models"} onClick={() => onModeChange("models")}>
                            <Cpu aria-hidden="true" />
                            按模型
                        </button>
                    </div>
                )}
            </div>

            {hasOrders && rows.length > 0 ? (
                <div className="team-rank-list" role="list">
                    {rows.map((row, index) => {
                        const share = totalCharged > 0 ? row.charged / totalCharged : 0;
                        const barWidth = row.charged > 0 ? Math.max(5, (row.charged / maxCharged) * 100) : 0;
                        const label = activeMode === "members" ? row.member || row.userId || "成员" : row.model || "未知模型";
                        const catSlot = (index % 10) + 1;
                        return (
                            <button key={`${activeMode}:${row.userId || row.model || index}`} type="button" className="team-rank-row" data-top={index < 3 || undefined} onClick={() => (activeMode === "members" ? onSelectMember(row) : onSelectModel(row))}>
                                <div className="team-rank-top">
                                    <div className="team-rank-identity">
                                        <span className="team-rank-index">{String(index + 1).padStart(2, "0")}</span>
                                        {activeMode === "members" ? <TeamMemberAvatar name={label} seed={row.userId || label} hue={index} size="sm" /> : <i className="team-dot" data-cat={catSlot} aria-hidden="true" />}
                                        <span className="team-rank-name" title={label}>
                                            {label}
                                        </span>
                                    </div>
                                    <div className="team-rank-numbers">
                                        <strong>{compactPoints(row.charged)}</strong>
                                        <span>{formatShare(share)}</span>
                                    </div>
                                </div>
                                <div className="team-seg-bar" aria-hidden="true">
                                    {barWidth > 0 && <span className="team-seg-fill" data-cat={catSlot} style={{ width: `${barWidth}%` }} />}
                                </div>
                                <div className="team-rank-meta">
                                    <span>{formatRankCostDetail(row)}</span>
                                    <span>{formatRankOrderDetail(row)}</span>
                                </div>
                            </button>
                        );
                    })}
                </div>
            ) : hasOrders ? (
                <div className="team-chart-empty-inline">正在汇总分布数据…</div>
            ) : (
                <RankPlaceholder
                    caption={activeMode === "members" ? "当前周期暂无成员消耗排行" : "当前周期暂无模型调用记录"}
                    action={
                        <Link className="inline-flex items-center gap-1 text-xs font-medium text-[color:var(--team-accent)]" to={billingHref}>
                            打开账单明细
                            <ArrowRight className="size-3.5" aria-hidden="true" />
                        </Link>
                    }
                />
            )}
        </section>
    );
}

function orderColumns(filter: TeamCostFilter): TableColumnsType<TeamCostOrder> {
    return [
        {
            title: filter.timeBasis === "created" ? "下单时间" : "记账时间",
            width: 120,
            render: (_, r) => {
                const date = new Date(filter.timeBasis === "created" ? r.createdAt : r.settledAt || r.refundedAt || r.createdAt);
                const [day, time] = clock.format(date).split(" ");
                return (
                    <time dateTime={date.toISOString()}>
                        {day}
                        <span className="block text-caption text-muted-foreground">{time}</span>
                    </time>
                );
            },
        },
        {
            title: "成员",
            width: 140,
            render: (_, r) => (
                <div className="flex items-center gap-2" title={r.userId}>
                    <TeamMemberAvatar name={r.member || "U"} seed={r.userId || r.member} size="sm" />
                    <span className="truncate font-medium">{r.member}</span>
                </div>
            ),
        },
        {
            title: "画布 / 镜头",
            width: 190,
            render: (_, r) => (
                <div className="break-all">
                    <span className="font-medium">
                        {filter.includeGroups && r.teamName + " · "}
                        {r.canvas}
                    </span>
                    <div className="text-xs text-muted-foreground">{shotLabel(r)}</div>
                </div>
            ),
        },
        {
            title: "类型 / 模型",
            width: 164,
            render: (_, r) => {
                const dotKind = r.capability === "image" ? "images" : r.capability === "video" ? "videos" : r.capability === "audio" ? "audios" : "texts";
                return (
                    <div className="break-all">
                        <span className="inline-flex items-center gap-1.5 font-medium">
                            <i className="team-dot" data-kind={dotKind} aria-hidden="true" />
                            {capabilities[r.capability]}
                        </span>
                        <div className="text-xs text-muted-foreground">{r.model}</div>
                    </div>
                );
            },
        },
        {
            title: "结算",
            width: 108,
            render: (_, r) => (
                <StatusBadge variant="filled" tone={r.status === "settled" ? "success" : r.status === "uncertain" ? "warning" : r.status === "running" || r.status === "reserved" ? "loading" : "neutral"} label={statuses[r.status] || r.status} />
            ),
        },
        ...(["reserved", "released", "held"] as const).map((key, i) => ({ title: ["预冻结", "退回", "仍冻结"][i], width: 94, align: "right" as const, dataIndex: key, render: points })),
        { title: "实扣积分", align: "right", width: 110, render: (_, r) => <strong>{points(r.charged)}</strong> },
        {
            title: "定位",
            width: 94,
            render: (_, r) =>
                r.canvasAvailable ? (
                    <Link className="underline underline-offset-4" to={workspacePath("/canvas/" + encodeURIComponent(r.canvasId) + (r.nodeId ? "?" + new URLSearchParams({ costNode: r.nodeId }) : ""), r.teamId)} target="_blank" rel="noopener">
                        {r.nodeId ? "看节点" : "看画布"}
                    </Link>
                ) : r.canvasId ? (
                    "已删除"
                ) : (
                    "—"
                ),
        },
    ];
}

export function TeamBillingPage() {
    return <TeamConsumptionPage mode="details" />;
}

export default function TeamConsumptionPage({ mode }: { mode?: "overview" | "details" } = {}) {
    const team = useOutletContext<TeamSummary>();
    const owner = team.role === "owner" || team.role === "leader";
    const userId = useUserStore((s) => s.user?.id) || "";
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const { message } = App.useApp();
    const [params, setParams] = useSearchParams();
    const [filtersOpen, setFiltersOpen] = useState(false);
    const [rankMode, setRankMode] = useState<"members" | "models">(owner ? "members" : "models");
    const requestedPage = Number(params.get("page"));
    const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const todayStr = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    const today = dayjs(todayStr);
    const all = params.get("period") === "all";
    const from = all ? undefined : params.get("from") || today.startOf("month").format(dateFormat);
    const to = all ? undefined : params.get("to") || today.endOf("month").format(dateFormat);
    const viewParam = params.get("view") || "";
    const view: CostView = Object.hasOwn(views, viewParam) ? (viewParam as CostView) : params.has("canvasId") ? "shots" : "canvases";
    const filter: TeamCostFilter = { from, to, includeGroups: team.role === "owner" && !team.parentId && params.get("includeGroups") === "true" ? "true" : undefined };
    if (params.get("timeBasis") === "created") filter.timeBasis = "created";
    if (params.get("noFolder") === "true") filter.noFolder = "true";
    if (params.get("noShot") === "true") filter.noShot = "true";
    for (const key of ["canvasId", "source", "shotId", "userId", "model", "status", "capability", "spaceId", "folderId"] as const) if (params.get(key)) filter[key] = params.get(key)!;

    const showGroups = !!(filter.userId || filter.source || filter.canvasId || filter.shotId || filter.model || filter.spaceId || filter.folderId || filter.noFolder || filter.noShot);
    /* 路由显式传入 mode 时严格按单页渲染；测试独立挂载未传 mode 时，若携带 view 或分组参数自动进入明细视图 */
    const resolvedMode: "overview" | "details" = mode ?? (params.has("view") || showGroups ? "details" : "overview");
    const isOverview = resolvedMode === "overview";

    const buildNextParams = (patch: Record<string, string | undefined>) => {
        const next = new URLSearchParams(params);
        next.delete("page");
        for (const [key, value] of Object.entries(patch)) value ? next.set(key, value) : next.delete(key);
        return next;
    };

    const update = (patch: Record<string, string | undefined>) => {
        setParams(buildNextParams(patch));
    };

    const navigateToBilling = (patch: Record<string, string | undefined>) => {
        const next = buildNextParams(patch);
        const search = next.toString();
        navigate(workspacePath("/billing" + (search ? `?${search}` : ""), team.id));
    };

    const setPage = (next: number) => update({ page: next > 1 ? String(next) : undefined });
    const primaryView: CostView = isOverview ? "canvases" : view;
    const orderPage = !isOverview && view === "orders" ? page : 1;
    const spaceKey = [...teamKeys.space(userId, team.id), team.role];
    const report = useQuery({
        queryKey: [...spaceKey, "consumption", filter, primaryView, orderPage],
        queryFn: ({ signal }) => getTeamCosts(team.id, { ...filter, view: primaryView, page: orderPage }, signal),
        placeholderData: (previousData, previousQuery) =>
            previousQuery?.queryKey[1] === userId && previousQuery?.queryKey[3] === team.id && previousQuery?.queryKey[4] === team.role && previousQuery?.queryKey[7] === primaryView ? previousData : undefined,
    });
    const data = report.data;
    const summary = data?.summary;
    /* 同一筛选条件下切换维度标签时，汇总金额完全一致，直接复用已缓存的 summary 避免顶部汇总条闪烁消失 */
    const cachedFilterSummary = useMemo(() => {
        if (summary) return summary;
        const hits = queryClient.getQueriesData<{ summary: TeamCostTotals }>({ queryKey: [...spaceKey, "consumption", filter] });
        return hits.find(([, cached]) => cached?.summary)?.[1]?.summary;
    }, [filter, queryClient, spaceKey, summary]);
    const displaySummary = summary ?? cachedFilterSummary;
    const hasOrders = Boolean(summary && summary.orders > 0 && !report.isError);
    const isRefreshingWithData = report.isFetching && !report.isPending;

    /* 仅在「消费分析（图表看板）」且存在订单时并发拉取趋势与成员/模型排行；「账单明细」页零额外请求 */
    const daysReport = useQuery({
        queryKey: [...spaceKey, "consumption", filter, "days", 1],
        queryFn: ({ signal }) => getTeamCosts(team.id, { ...filter, view: "days" }, signal),
        enabled: isOverview && hasOrders,
        placeholderData: (previousData, previousQuery) => (previousQuery?.queryKey[1] === userId && previousQuery?.queryKey[3] === team.id ? previousData : undefined),
    });
    const activeRankView = owner ? rankMode : "models";
    const rankReport = useQuery({
        queryKey: [...spaceKey, "consumption", filter, activeRankView, 1],
        queryFn: ({ signal }) => getTeamCosts(team.id, { ...filter, view: activeRankView }, signal),
        enabled: isOverview && hasOrders,
        placeholderData: (previousData, previousQuery) => (previousQuery?.queryKey[1] === userId && previousQuery?.queryKey[3] === team.id && previousQuery?.queryKey[6] === activeRankView ? previousData : undefined),
    });

    const daysGroups = daysReport.data?.groups ?? [];
    const canvasGroups = data?.groups ?? [];
    const memberGroups = activeRankView === "members" ? (rankReport.data?.groups ?? []) : [];
    const modelGroups = activeRankView === "models" ? (rankReport.data?.groups ?? []) : [];

    const dailySeries = useMemo(() => buildDailySeries(daysGroups, from, to, todayStr), [daysGroups, from, to, todayStr]);

    const canvasName = params.get("canvas") || data?.groups[0]?.canvas || data?.orders[0]?.canvas || filter.canvasId;
    const exporter = useMutation({
        mutationFn: async (exportMode: CostView | "workbook") => {
            const blob = await downloadTeamCosts(team.id, exportMode, filter);
            const url = URL.createObjectURL(blob);
            try {
                const period = all ? "全部时间" : from + "至" + to;
                const file = [
                    team.name,
                    filter.canvasId ? canvasName : undefined,
                    params.get("shot"),
                    params.get("member"),
                    exportMode === "workbook" ? (summary?.orders ? "项目账单" : "镜头预算模板") : views[exportMode],
                    filter.timeBasis ? "下单日" : "记账日",
                    period,
                ]
                    .filter(Boolean)
                    .map((value) => value!.replace(/[\\/:*?"<>|]/g, "_").slice(0, 24))
                    .join("-");
                startBrowserDownload(url, file + (exportMode === "workbook" ? ".xlsx" : ".csv"));
            } finally {
                window.setTimeout(() => URL.revokeObjectURL(url), 30000);
            }
        },
        onError: (err) => void message.error(err.message),
    });
    const canExport = !!summary && !report.isFetching && !report.isError;
    const csvDisabled = !canExport || exporter.isPending;
    const filterCount = [filter.capability, filter.status, filter.includeGroups].filter(Boolean).length;
    const hasFilters = showGroups || filterCount > 0;
    const resetFilters = () => update({ ...clearGroups, status: undefined, capability: undefined, includeGroups: undefined });

    const buildDrillPatch = (sourceView: CostView, row: TeamCostGroup): Record<string, string | undefined> => {
        const patch: Record<string, string | undefined> = { view: "orders" };
        if (filter.includeGroups && row.teamId) {
            patch.spaceId = row.teamId;
            patch.space = row.teamName;
        }
        if (sourceView === "folders") {
            patch.folderId = row.folderId;
            patch.noFolder = row.folderId ? undefined : "true";
            patch.folder = row.folder;
            patch.view = "canvases";
        }
        if (row.userId) {
            patch.userId = row.userId;
            patch.member = row.member;
        }
        if (row.canvasId) {
            patch.canvasId = row.canvasId;
            patch.canvas = row.canvas;
            patch.source = undefined;
        } else if (row.canvas) {
            patch.source = row.source || "unknown";
            patch.canvas = row.canvas;
        }
        if (row.shotId) {
            patch.shotId = row.shotId;
            patch.shot = shotLabel(row);
        } else if (sourceView === "shots") {
            patch.noShot = "true";
        }
        if (row.model) patch.model = row.model;
        if (row.day) {
            patch.period = undefined;
            patch.from = row.day;
            patch.to = row.day;
        }
        if (sourceView === "members") patch.view = "canvases";
        if ((sourceView === "canvases" || sourceView === "matrix") && row.canvasId) patch.view = "shots";
        return patch;
    };

    const drillInTable = (row: TeamCostGroup) => update(buildDrillPatch(view, row));
    const drillFromChart = (sourceView: CostView, row: TeamCostGroup) => navigateToBilling(buildDrillPatch(sourceView, row));

    const groups: TableColumnsType<TeamCostGroup> = [];
    if (filter.includeGroups && ["matrix", "canvases", "shots", "folders"].includes(view)) groups.push({ title: "空间", dataIndex: "teamName", width: 140 });
    if (view === "members" || view === "matrix")
        groups.push({
            title: "成员",
            width: 156,
            render: (_, r) => (
                <div className="flex items-center gap-2.5" title={r.userId}>
                    <TeamMemberAvatar name={r.member || "U"} seed={r.userId || r.member} size="sm" />
                    <div className="min-w-0">
                        <div className="truncate font-medium">{r.member}</div>
                        <div className="text-xs text-muted-foreground">{r.userId?.slice(-8)}</div>
                    </div>
                </div>
            ),
        });
    if (["canvases", "matrix", "shots"].includes(view))
        groups.push({
            title: "画布",
            width: 172,
            render: (_, r) => (
                <div className="break-all" title={r.canvasId}>
                    {r.canvas}
                    <div className="text-xs text-muted-foreground">{r.canvasId?.slice(-8)}</div>
                </div>
            ),
        });
    if (view === "shots")
        groups.push({
            title: "镜头 / 发起节点（下单时）",
            width: 160,
            render: (_, r) => (
                <div className="break-all" title={r.shotId}>
                    {shotLabel(r)}
                    <div className="text-xs text-muted-foreground">{r.shotId?.slice(-8)}</div>
                </div>
            ),
        });
    if (view === "days") groups.push({ title: "日期", dataIndex: "day", width: 132 });
    if (view === "models") groups.push({ title: "模型", dataIndex: "model", width: 180 });
    if (view === "folders") groups.push({ title: "当前文件夹", dataIndex: "folder", width: 180 });
    groups.push(
        {
            title: "实扣积分",
            width: 132,
            align: "right",
            sorter: (a, b) => a.charged - b.charged,
            render: (_, r) => {
                const share = data && data.groups.length > 1 && data.summary.charged > 0 ? r.charged / data.summary.charged : null;
                return (
                    <>
                        <strong>{points(r.charged)}</strong>
                        {share !== null && (
                            <span className="team-cost-share" title="占当前筛选范围实扣积分的比例">
                                <span aria-hidden="true">
                                    <i style={{ width: `${share * 100}%` }} />
                                </span>
                                {share > 0 && share < 0.001 ? "<0.1%" : sharePercent.format(share)}
                            </span>
                        )}
                    </>
                );
            },
        },
        {
            title: "抽卡次数",
            width: 124,
            align: "right",
            render: (_, r) => (
                <div>
                    {r.draws}
                    <div className="text-xs text-muted-foreground">
                        图 {r.imageDraws} · 视频 {r.videoDraws}
                    </div>
                </div>
            ),
            sorter: (a, b) => a.draws - b.draws,
        },
        { title: "每抽实扣", width: 94, align: "right", render: (_, r) => (r.draws ? points((r.images + r.videos) / r.draws) : "—") },
        ...(["images", "videos", "texts", "audios", "held"] as const).map((key, i) => ({ title: ["图片", "视频", "文本", "音频", "仍冻结"][i], dataIndex: key, align: "right" as const, width: 88, render: points })),
        {
            title: "订单数",
            width: 122,
            align: "right",
            render: (_, r) => (
                <div>
                    {r.orders}
                    <div className="text-xs text-muted-foreground">
                        全退 {r.refunds} · 在途 {r.pending}
                    </div>
                </div>
            ),
        },
    );
    groups.push({
        title: "查看",
        width: 88,
        fixed: "right",
        render: (_, r) => (
            <Button type="link" size="small" onClick={() => drillInTable(r)} icon={<ChevronRight className="size-3.5" />} iconPlacement="end">
                {view === "members" || view === "folders" ? "画布" : (view === "canvases" || view === "matrix") && r.canvasId ? "镜头" : "订单"}
            </Button>
        ),
    });
    const jumpOptions =
        !isOverview && view !== "orders" && data && data.groups.length > 10
            ? data.groups.map((row, i) => ({
                  value: i,
                  label: [row.teamName, row.folder, row.member, row.canvas, view === "shots" ? shotLabel(row) : undefined, row.model, row.day, (row.shotId || row.canvasId || row.userId || row.folderId)?.slice(-8)].filter(Boolean).join(" · "),
              }))
            : [];
    const month = from ? dayjs(from) : today;
    const fullMonth = month.startOf("month").format(dateFormat) === from && month.endOf("month").format(dateFormat) === to;
    const period = all ? "all" : params.get("period") === "range" || !fullMonth ? "range" : "month";
    const chooseMonth = (value: dayjs.Dayjs) => update({ period: undefined, from: value.startOf("month").format(dateFormat), to: value.endOf("month").format(dateFormat) });
    const chooseAllTime = () => update({ period: "all", from: undefined, to: undefined });

    const refreshAll = () => {
        void report.refetch();
        if (isOverview && hasOrders) {
            void daysReport.refetch();
            void rankReport.refetch();
        }
    };

    const currentQuerySuffix = params.toString() ? `?${params.toString()}` : "";
    const billingHref = workspacePath("/billing" + currentQuerySuffix, team.id);
    const overviewPeriodParams = new URLSearchParams();
    for (const key of ["period", "from", "to", "timeBasis", "capability", "status", "includeGroups"] as const) {
        const val = params.get(key);
        if (val) overviewPeriodParams.set(key, val);
    }
    const overviewHref = workspacePath("/consumption" + (overviewPeriodParams.toString() ? `?${overviewPeriodParams.toString()}` : ""), team.id);

    return (
        <WorkspacePage className="team-full-page *:flex *:min-h-full *:flex-col">
            <div className="team-cost-report">
                <h1 className="sr-only">{isOverview ? "消费分析" : "账单明细"}</h1>

                {/* 单行一体化控制台：周期、模态筛选与导出/跳转操作全部收敛到同一栏 */}
                <div className="team-cost-control-bar">
                    <div className="team-cost-toolbar">
                        <div className="team-cost-period">
                            <SegmentedControl<"month" | "range" | "all">
                                ariaLabel="统计周期"
                                options={[
                                    { value: "month", label: "按月" },
                                    { value: "range", label: "自定义" },
                                    { value: "all", label: "全部时间" },
                                ]}
                                value={period}
                                onChange={(value) => {
                                    if (value === "all") chooseAllTime();
                                    else if (value === "month") chooseMonth(month);
                                    else update({ period: "range" });
                                }}
                            />
                            {period === "month" && (
                                <Space.Compact>
                                    <Button aria-label="上个月" icon={<ChevronLeft className="size-4" />} onClick={() => chooseMonth(month.subtract(1, "month"))} />
                                    <DatePicker className="team-cost-month" picker="month" format="YYYY年M月" allowClear={false} aria-label="选择月份" value={month} onChange={(v) => v && chooseMonth(v)} />
                                    <Button aria-label="下个月" icon={<ChevronRight className="size-4" />} onClick={() => chooseMonth(month.add(1, "month"))} />
                                </Space.Compact>
                            )}
                            {period === "range" && (
                                <DatePicker.RangePicker allowClear={false} value={from && to ? [dayjs(from), dayjs(to)] : null} onChange={(v) => v?.[0] && v[1] && update({ period: "range", from: v[0].format(dateFormat), to: v[1].format(dateFormat) })} />
                            )}
                            {period !== "month" || !month.isSame(today, "month") ? (
                                <Button type="link" size="small" onClick={() => chooseMonth(today)}>
                                    返回本月
                                </Button>
                            ) : null}

                            <div className="team-modality-pills" role="group" aria-label="模态快捷筛选">
                                {(
                                    [
                                        { value: undefined, label: "全部", icon: Layers },
                                        { value: "image", label: "图片", icon: Image },
                                        { value: "video", label: "视频", icon: Video },
                                        { value: "text", label: "文本", icon: FileText },
                                    ] as const
                                ).map(({ value, label, icon: Icon }) => {
                                    const active = (filter.capability || undefined) === value;
                                    return (
                                        <button key={label} type="button" className="team-modality-pill" data-kind={value} aria-pressed={active} onClick={() => update({ capability: active && value ? undefined : value })}>
                                            <Icon aria-hidden="true" />
                                            {label}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        <div className="team-cost-actions">
                            <Select
                                aria-label="统计时间口径"
                                value={filter.timeBasis || "booked"}
                                options={[
                                    { value: "booked", label: "按记账日" },
                                    { value: "created", label: "按下单日" },
                                ]}
                                onChange={(value) => update({ timeBasis: value === "created" ? value : undefined })}
                            />
                            <Button aria-expanded={filtersOpen} aria-controls="team-cost-filters" icon={<SlidersHorizontal className="size-4" />} onClick={() => setFiltersOpen((open) => !open)}>
                                筛选{filterCount > 0 ? ` (${filterCount})` : null}
                            </Button>
                            <span className="team-control-divider" aria-hidden="true" />
                            <Button aria-label="刷新消费" icon={<RefreshCw className="size-4" />} loading={report.isFetching} onClick={refreshAll} />
                            {isOverview ? (
                                <Link className="team-cross-page-link" to={billingHref}>
                                    <ReceiptText className="size-4" aria-hidden="true" />
                                    账单明细
                                    <ArrowRight className="size-3.5" aria-hidden="true" />
                                </Link>
                            ) : (
                                <>
                                    <Link className="team-cross-page-link" to={overviewHref}>
                                        <BarChart3 className="size-4" aria-hidden="true" />
                                        消费看板
                                    </Link>
                                    {!!summary?.orders && (
                                        <Dropdown
                                            disabled={csvDisabled}
                                            trigger={["click"]}
                                            menu={{ items: [{ key: "orders", label: "导出订单明细" }, ...(view === "orders" ? [] : [{ key: view, label: "导出" + views[view] + "汇总" }])], onClick: ({ key }) => exporter.mutate(key as CostView) }}
                                        >
                                            <Button disabled={csvDisabled}>
                                                导出 CSV <ChevronDown className="size-4" />
                                            </Button>
                                        </Dropdown>
                                    )}
                                </>
                            )}
                            <Button type="primary" disabled={!canExport || exporter.isPending} loading={exporter.isPending && exporter.variables === "workbook"} icon={<Download className="size-4" />} onClick={() => exporter.mutate("workbook")}>
                                {summary?.orders === 0 ? "下载镜头预算模板" : "导出 Excel 账单"}
                            </Button>
                        </div>
                    </div>

                    {filtersOpen && (
                        <div className="team-cost-filters" id="team-cost-filters">
                            <Select aria-label="生成类型" placeholder="全部类型" allowClear value={filter.capability} options={options(capabilities)} onChange={(value) => update({ capability: value })} />
                            <Select aria-label="结算状态" placeholder="全部状态" allowClear value={filter.status} options={options(statuses)} onChange={(value) => update({ status: value })} />
                            {team.role === "owner" && !team.parentId && (
                                <Checkbox checked={!!filter.includeGroups} onChange={(e) => update({ includeGroups: e.target.checked ? "true" : undefined, ...clearSpace, ...clearFolder, ...clearCanvas })}>
                                    含公司所有小组
                                </Checkbox>
                            )}
                            {hasFilters && (
                                <Button type="link" size="small" onClick={resetFilters}>
                                    重置筛选
                                </Button>
                            )}
                        </div>
                    )}

                    {(showGroups || (!filtersOpen && filterCount > 0)) && (
                        <div className="team-cost-tags">
                            {!filtersOpen && filter.includeGroups && (
                                <Tag closable onClose={() => update({ includeGroups: undefined, ...clearSpace, ...clearFolder, ...clearCanvas })}>
                                    含公司所有小组
                                </Tag>
                            )}
                            {!filtersOpen && filter.capability && (
                                <Tag closable onClose={() => update({ capability: undefined })}>
                                    {capabilities[filter.capability]}
                                </Tag>
                            )}
                            {!filtersOpen && filter.status && (
                                <Tag closable onClose={() => update({ status: undefined })}>
                                    {statuses[filter.status]}
                                </Tag>
                            )}
                            {filter.spaceId && (
                                <Tag closable onClose={() => update(clearSpace)}>
                                    空间 · {params.get("space") || filter.spaceId}
                                </Tag>
                            )}
                            {(filter.folderId || filter.noFolder) && (
                                <Tag closable onClose={() => update(clearFolder)}>
                                    文件夹 · {params.get("folder") || filter.folderId || "无当前文件夹"}
                                </Tag>
                            )}
                            {filter.userId && (
                                <Tag closable onClose={() => update(clearMember)}>
                                    成员 · {params.get("member") || filter.userId}
                                </Tag>
                            )}
                            {(filter.canvasId || filter.source) && (
                                <Tag closable onClose={() => update(clearCanvas)}>
                                    画布 · {canvasName}
                                </Tag>
                            )}
                            {(filter.shotId || filter.noShot) && (
                                <Tag closable onClose={() => update(clearShot)}>
                                    镜头 · {params.get("shot") || filter.shotId || "未关联镜头"}
                                </Tag>
                            )}
                            {filter.model && (
                                <Tag closable onClose={() => update({ model: undefined })}>
                                    模型 · {filter.model}
                                </Tag>
                            )}
                            {showGroups && (
                                <Button type="link" size="small" onClick={() => update(clearGroups)}>
                                    清除分组筛选
                                </Button>
                            )}
                        </div>
                    )}
                </div>

                {report.isError && (
                    <Alert
                        type="error"
                        showIcon
                        title={report.error.message}
                        action={
                            <Button size="small" onClick={() => void report.refetch()}>
                                重试
                            </Button>
                        }
                    />
                )}

                {/* ==================== 页面一：消费分析（纯 KPI + 2×2 可视化图表看板） ==================== */}
                {isOverview ? (
                    report.isPending && !displaySummary ? (
                        <OverviewDashboardSkeleton />
                    ) : displaySummary && !report.isError ? (
                        <div className="team-refreshing-surface flex grow flex-col gap-3" data-refreshing={report.isPlaceholderData || undefined}>
                            {isRefreshingWithData ? <div className="team-loading-bar -mb-2 rounded-full" aria-hidden="true" /> : null}
                            <ConsumptionSummary summary={displaySummary} />

                            <div className="team-charts-board">
                                <DailyTrendPanel series={dailySeries} onSelectDay={(day) => navigateToBilling({ period: "range", from: day, to: day, view: "orders" })} />
                                <ModalityDonutPanel summary={displaySummary} activeCapability={filter.capability} onToggleCapability={(capability) => update({ capability })} />
                            </div>

                            <div className="team-charts-rankings">
                                <TopCanvasesPanel
                                    rows={canvasGroups}
                                    totalCharged={displaySummary.charged}
                                    hasOrders={displaySummary.orders > 0}
                                    allTime={all}
                                    teamId={team.id}
                                    onChooseAllTime={chooseAllTime}
                                    onDrill={(row) => drillFromChart("canvases", row)}
                                />
                                <MemberAndModelPanel
                                    owner={owner}
                                    mode={rankMode}
                                    onModeChange={setRankMode}
                                    memberRows={memberGroups}
                                    modelRows={modelGroups}
                                    totalCharged={displaySummary.charged}
                                    hasOrders={displaySummary.orders > 0}
                                    billingHref={billingHref}
                                    onSelectMember={(row) => drillFromChart("members", row)}
                                    onSelectModel={(row) => drillFromChart("models", row)}
                                />
                            </div>
                        </div>
                    ) : null
                ) : (
                    /* ==================== 页面二：账单明细（紧凑财务汇总条 + 全高度多维核算表） ==================== */
                    <>
                        {displaySummary && !report.isError ? <LedgerSummaryStrip summary={displaySummary} /> : report.isPending ? <LedgerSummarySkeleton /> : null}

                        <TeamTableSection className="team-cost-table">
                            <div className="team-cost-tabs">
                                <Tabs
                                    aria-label="消费明细维度"
                                    activeKey={view}
                                    items={(Object.entries(views) as [CostView, string][]).map(([key, label]) => {
                                        const Icon = viewIcons[key];
                                        return {
                                            key,
                                            label: (
                                                <span className="team-tab-label">
                                                    <Icon aria-hidden="true" />
                                                    {label}
                                                </span>
                                            ),
                                        };
                                    })}
                                    onChange={(key) => update({ view: key })}
                                />
                                {data && !report.isError && jumpOptions.length > 0 && (
                                    <Select<number>
                                        className="team-cost-find"
                                        aria-label="搜索分组"
                                        placeholder={"搜索" + views[view] + "并查看明细"}
                                        value={null}
                                        showSearch={{ optionFilterProp: "label" }}
                                        options={jumpOptions}
                                        onSelect={(i) => drillInTable(data.groups[i])}
                                    />
                                )}
                            </div>
                            {report.isFetching ? <div className="team-loading-bar" aria-hidden="true" /> : null}
                            {view === "shots" && !report.isError && (
                                <div className="team-cost-shot-hint">
                                    <Clapperboard className="size-4 shrink-0" aria-hidden="true" />
                                    <span>
                                        同一分镜行自动合并。自由画布可用 <b>[S01] 首帧</b> 和 <b>[S01] 视频</b> 这样的同号前缀，合并后续生成费用。
                                    </span>
                                </div>
                            )}
                            {report.isPending && (!displaySummary || displaySummary.orders > 0) ? (
                                <TeamTableSkeleton rows={6} />
                            ) : (
                                displaySummary &&
                                !report.isError &&
                                (displaySummary.orders === 0 ? (
                                    <EmptyState
                                        className="team-cost-empty"
                                        icon={ReceiptText}
                                        title="当前范围内没有生成订单"
                                        action={
                                            <div className="flex flex-wrap justify-center gap-2">
                                                {!all && <Button onClick={chooseAllTime}>查看全部时间</Button>}
                                                {hasFilters && <Button onClick={resetFilters}>清除筛选</Button>}
                                                {all && !filter.capability && !filter.status && (
                                                    <Link className="team-cost-canvas-link" to={workspacePath("/canvas", team.id)}>
                                                        前往画布
                                                        <ChevronRight className="size-4" />
                                                    </Link>
                                                )}
                                            </div>
                                        }
                                    />
                                ) : view === "orders" ? (
                                    <div className="team-refreshing-surface" data-refreshing={report.isPlaceholderData || undefined}>
                                        <Table<TeamCostOrder>
                                            rowKey="id"
                                            className="tabular-nums"
                                            size="middle"
                                            tableLayout="fixed"
                                            columns={orderColumns(filter)}
                                            dataSource={data?.orders}
                                            scroll={{ x: 1250 }}
                                            expandable={{
                                                expandedRowRender: (r) => (
                                                    <div className="grid gap-2 break-all text-xs text-muted-foreground sm:grid-cols-2">
                                                        <span>订单 {r.id}</span>
                                                        <span>
                                                            任务 {r.taskId} · {tasks[r.taskStatus] || r.taskStatus || "任务已不可用"}
                                                        </span>
                                                        <span>下单 {clock.format(new Date(r.createdAt))}</span>
                                                        {r.settledAt && <span>结算 {clock.format(new Date(r.settledAt))}</span>}
                                                        {r.refundedAt && <span>退回 {clock.format(new Date(r.refundedAt))}</span>}
                                                        <span>当前文件夹 {r.folder || "—"}</span>
                                                        <span>节点 {r.nodeId || "—"}</span>
                                                        <span>成员 {r.userId}</span>
                                                        <span>下单时归属 {r.shotId || "—"}</span>
                                                        {(r.capability === "image" || r.capability === "video") && <span>创作目标 {r.creationId || "未细分到图片或视频"}</span>}
                                                    </div>
                                                ),
                                            }}
                                            pagination={{ pageSize: 20, current: page, total: summary?.orders, onChange: setPage, showSizeChanger: false, hideOnSinglePage: true }}
                                        />
                                    </div>
                                ) : (
                                    <div className="team-refreshing-surface" data-refreshing={report.isPlaceholderData || undefined}>
                                        <Table<TeamCostGroup>
                                            key={view}
                                            rowKey={(r) => JSON.stringify([r.teamId, r.canvasId, r.source, r.shotId, r.folderId, r.userId, r.model, r.day])}
                                            className="tabular-nums"
                                            size="middle"
                                            tableLayout="fixed"
                                            columns={groups}
                                            dataSource={data?.groups}
                                            scroll={{ x: groups.reduce((width, column) => width + Number(column.width), 0) }}
                                            pagination={{ pageSize: 20, current: page, onChange: setPage, showSizeChanger: false, hideOnSinglePage: true }}
                                        />
                                    </div>
                                ))
                            )}
                        </TeamTableSection>
                    </>
                )}
            </div>
        </WorkspacePage>
    );
}
