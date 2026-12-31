import type { ColumnsType } from "antd/es/table";
import { Activity, Users } from "@/components/ui/icons";

import type { SiteTrafficOperations } from "@/services/api/site-traffic";
import { AdminDataTable, AdminEmpty } from "../components/admin-ui";
import { Tooltip } from "../ui/controls";
import "./traffic-operations.css";

export type TrafficOperationsProps = {
    data?: SiteTrafficOperations;
    loading: boolean;
    unavailableValue: string;
    partial: boolean;
};

type AnomalyMetric = SiteTrafficOperations["anomalies"]["metrics"][number];

const count = new Intl.NumberFormat("zh-CN");
const ratio = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const percent = (value: number | null) => (value === null ? "无可用分母" : `${ratio.format(value * 100)}%`);
const metricLabels: Record<AnomalyMetric["key"], string> = {
    visitors: "UV 访客",
    pageViews: "PV 浏览量",
    visits: "访问会话",
    actions: "关键操作（含导航）",
};
const statusLabels: Record<AnomalyMetric["status"], string> = {
    increase: "上升触发提示",
    decrease: "下降触发提示",
    stable: "未触发当前规则",
    insufficient_sample: "样本不足，暂不可判断",
    zero_baseline: "上期为 0，暂不可判断",
    unavailable: "历史不可比，暂不可判断",
};

export function TrafficOperations({ data, loading, unavailableValue, partial }: TrafficOperationsProps) {
    const mix = data?.visitorMix;
    const anomalies = data?.anomalies;
    const comparable = anomalies?.status === "ready";
    const historyNote = anomalies?.status === "outside_retention" ? "上期超出保留窗口，暂不可判断" : "历史不足，暂不可判断";
    const columns: ColumnsType<AnomalyMetric> = [
        { title: "指标", dataIndex: "key", width: 130, render: (key: AnomalyMetric["key"]) => metricLabels[key] },
        { title: "本期", dataIndex: "current", align: "center", width: 64, render: (value: number) => count.format(value) },
        {
            title: "上期基线",
            dataIndex: "previous",
            align: "center",
            width: 74,
            render: (value: number | null) => (comparable && value !== null ? count.format(value) : "不可比"),
        },
        {
            title: "等时段变化",
            key: "change",
            align: "center",
            width: 92,
            render: (_, row) => {
                if (!comparable || row.previous === null) return "不可比";
                const delta = row.current - row.previous;
                return (
                    <span className="admin-traffic-ops-cell-stack">
                        <strong>
                            {delta > 0 ? "+" : ""}
                            {count.format(delta)}
                        </strong>
                        <small>{row.previous === 0 ? "基数为 0" : row.relativeChange === null ? "比例不可算" : `${row.relativeChange > 0 ? "+" : ""}${percent(row.relativeChange)}`}</small>
                    </span>
                );
            },
        },
        {
            title: (
                <Tooltip title="只有满足全部阈值才提示波动；样本不足或历史不可比时不能判断。">
                    <span tabIndex={0} className="admin-traffic-ops-definition">
                        规则判断
                    </span>
                </Tooltip>
            ),
            key: "status",
            align: "center",
            width: 150,
            render: (_, row) => (
                <span className="admin-traffic-ops-badge" data-tone={comparable && (row.status === "increase" || row.status === "decrease") ? "warning" : undefined}>
                    {comparable ? statusLabels[row.status] : historyNote}
                </span>
            ),
        },
    ];

    return (
        <div className="admin-traffic-ops admin-traffic-ops-grid" aria-label="访客结构与异常波动" aria-busy={loading}>
            <section className="admin-traffic-ops-panel" aria-labelledby="admin-traffic-visitor-mix-title">
                <header className="admin-traffic-ops-heading">
                    <div>
                        <span className="admin-traffic-ops-icon">
                            <Users className="size-4" aria-hidden="true" />
                        </span>
                        <h2 id="admin-traffic-visitor-mix-title">访客结构</h2>
                    </div>
                    {data && partial ? (
                        <span className="admin-traffic-ops-badge" data-tone="warning">
                            时段进行中
                        </span>
                    ) : null}
                </header>
                {!mix ? (
                    <p className="admin-traffic-ops-note" role="status">
                        {loading ? "正在读取访客结构…" : unavailableValue}
                    </p>
                ) : (
                    <>
                        <p className="admin-traffic-ops-note">
                            范围内 PV 访客：<strong>{count.format(mix.visitors)}</strong>
                        </p>
                        {mix.status === "no_lookback" ? (
                            <p className="admin-traffic-ops-notice" role="status">
                                无前置回看窗口，无法划分首次观测与回访；不视为 100% 新访客。
                            </p>
                        ) : mix.visitors === 0 ? (
                            <AdminEmpty title="当前范围暂无 PV 访客" />
                        ) : (
                            <>
                                <dl className="admin-traffic-ops-mix">
                                    <div>
                                        <dt>首次观测访客</dt>
                                        <dd>
                                            <strong>{mix.firstObservedVisitors === null ? "不可用" : count.format(mix.firstObservedVisitors)}</strong>
                                            <small>{percent(mix.firstObservedRate)}</small>
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>回访访客</dt>
                                        <dd>
                                            <strong>{mix.returningVisitors === null ? "不可用" : count.format(mix.returningVisitors)}</strong>
                                            <small>{percent(mix.returningRate)}</small>
                                        </dd>
                                    </div>
                                </dl>
                                {mix.firstObservedRate !== null && mix.returningRate !== null ? (
                                    <div className="admin-traffic-ops-mix-track" aria-hidden="true">
                                        <span style={{ width: `${mix.firstObservedRate * 100}%` }} />
                                        <span style={{ width: `${mix.returningRate * 100}%` }} />
                                    </div>
                                ) : null}
                            </>
                        )}
                    </>
                )}
            </section>

            <section className="admin-traffic-ops-panel" aria-labelledby="admin-traffic-anomalies-title">
                <header className="admin-traffic-ops-heading">
                    <div>
                        <span className="admin-traffic-ops-icon" data-accent="amber">
                            <Activity className="size-4" aria-hidden="true" />
                        </span>
                        <h2 id="admin-traffic-anomalies-title">异常波动提示</h2>
                    </div>
                    {data && partial ? (
                        <span className="admin-traffic-ops-badge" data-tone="warning">
                            时段进行中
                        </span>
                    ) : null}
                </header>
                {anomalies && !comparable ? (
                    <p className="admin-traffic-ops-notice" role="status">
                        {historyNote}；不标为正常。
                    </p>
                ) : null}
                <AdminDataTable<AnomalyMetric>
                    skeletonColumns={5}
                    table={{ rowKey: "key", size: "small", loading, columns, dataSource: anomalies?.metrics ?? [], pagination: false, tableLayout: "fixed", scroll: { x: 510 } }}
                    empty={<AdminEmpty title={data ? "暂无可比较指标" : unavailableValue} />}
                />
            </section>
        </div>
    );
}
