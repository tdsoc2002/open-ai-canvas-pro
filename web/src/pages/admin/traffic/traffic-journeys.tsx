import type { ColumnsType } from "antd/es/table";
import { ArrowRight, Flag, LogIn, LogOut, Route } from "@/components/ui/icons";
import { useState } from "react";

import { siteTrafficPageLabels } from "@/lib/site-traffic";
import type { SiteTrafficOperations, SiteTrafficPage } from "@/services/api/site-traffic";
import { AdminDataTable, AdminEmpty } from "../components/admin-ui";
import "./traffic-operations.css";

export type TrafficJourneysProps = {
    data?: SiteTrafficOperations;
    loading: boolean;
    unavailableValue: string;
};

type EndpointPage = SiteTrafficOperations["endpoints"]["first"]["pages"][number];
type PathRow = SiteTrafficOperations["paths"]["rows"][number] & { key: string; rank: number };

const count = new Intl.NumberFormat("zh-CN");
const ratio = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const percent = (value: number | null) => (value === null ? "无可用分母" : `${ratio.format(value * 100)}%`);
const pageLabel = (page: SiteTrafficPage) => (Object.hasOwn(siteTrafficPageLabels, page) ? siteTrafficPageLabels[page] : "未登记页面");

export function TrafficJourneys({ data, loading, unavailableValue }: TrafficJourneysProps) {
    const [endpoint, setEndpoint] = useState<"first" | "last">("first");
    const selectedEndpoint = data?.endpoints[endpoint];
    const endpointLabel = endpoint === "first" ? "首个观察页" : "末个观察页";
    const paths: PathRow[] = (data?.paths.rows ?? []).slice(0, 10).map((row, index) => ({ ...row, key: `${row.from}:${row.to}`, rank: index + 1 }));
    const endpointColumns: ColumnsType<EndpointPage> = [
        { title: "页面", dataIndex: "page", width: 188, render: (page: SiteTrafficPage) => <span className="admin-traffic-ops-name">{pageLabel(page)}</span> },
        { title: "会话", dataIndex: "visits", align: "center", width: 88, render: (value: number) => count.format(value) },
        { title: "占 PV 会话", dataIndex: "rate", align: "center", width: 112, render: percent },
    ];
    const pathColumns: ColumnsType<PathRow> = [
        {
            title: "相邻观察路径",
            key: "path",
            width: 300,
            render: (_, row) => (
                <div className="admin-traffic-ops-path">
                    <span className="admin-traffic-ops-rank">{row.rank}</span>
                    <div className="admin-traffic-ops-route">
                        <span className="admin-traffic-ops-name">{pageLabel(row.from)}</span>
                        <ArrowRight className="size-3.5" aria-hidden="true" />
                        <span className="sr-only">到</span>
                        <span className="admin-traffic-ops-name">{pageLabel(row.to)}</span>
                    </div>
                </div>
            ),
        },
        { title: "涉及会话", dataIndex: "visits", align: "center", width: 96, render: (value: number) => count.format(value) },
        { title: "占 PV 会话", dataIndex: "rate", align: "center", width: 112, render: percent },
    ];

    return (
        <div className="admin-traffic-ops" aria-label="访问路径" aria-busy={loading}>
            <div className="admin-traffic-ops-grid">
                <section className="admin-traffic-ops-panel" aria-labelledby="admin-traffic-endpoints-title">
                    <header className="admin-traffic-ops-heading">
                        <div>
                            <span className="admin-traffic-ops-icon" data-accent="cyan">
                                <Flag className="size-4" aria-hidden="true" />
                            </span>
                            <h2 id="admin-traffic-endpoints-title">会话首末观察页</h2>
                        </div>
                        <div className="admin-traffic-ops-toggle" role="group" aria-label="切换首末观察页">
                            <button type="button" aria-pressed={endpoint === "first"} onClick={() => setEndpoint("first")}>
                                <LogIn className="size-3.5" aria-hidden="true" />
                                首个观察页
                            </button>
                            <button type="button" aria-pressed={endpoint === "last"} onClick={() => setEndpoint("last")}>
                                <LogOut className="size-3.5" aria-hidden="true" />
                                末个观察页
                            </button>
                        </div>
                    </header>
                    {data && selectedEndpoint ? (
                        <p className="admin-traffic-ops-note">
                            PV 会话分母 {count.format(data.endpoints.visits)} · {endpointLabel}歧义未分配 {count.format(selectedEndpoint.undeterminedVisits)} 个会话
                        </p>
                    ) : null}
                    <AdminDataTable<EndpointPage>
                        skeletonColumns={3}
                        table={{ rowKey: "page", size: "small", loading, columns: endpointColumns, dataSource: selectedEndpoint?.pages ?? [], pagination: false, tableLayout: "fixed", scroll: { x: 388 } }}
                        empty={<AdminEmpty title={data ? `当前范围暂无可确定的${endpointLabel}` : unavailableValue} />}
                    />
                </section>

                <section className="admin-traffic-ops-panel" aria-labelledby="admin-traffic-paths-title">
                    <header className="admin-traffic-ops-heading">
                        <div>
                            <span className="admin-traffic-ops-icon">
                                <Route className="size-4" aria-hidden="true" />
                            </span>
                            <h2 id="admin-traffic-paths-title">Top 10 相邻观察路径</h2>
                        </div>
                    </header>
                    {data ? (
                        <p className="admin-traffic-ops-note">
                            PV 会话分母 {count.format(data.paths.visits)} · 含歧义的会话 {count.format(data.paths.ambiguousVisits)}
                        </p>
                    ) : null}
                    <AdminDataTable<PathRow>
                        skeletonColumns={3}
                        table={{ rowKey: "key", size: "small", loading, columns: pathColumns, dataSource: paths, pagination: false, tableLayout: "fixed", scroll: { x: 508 } }}
                        empty={<AdminEmpty title={data ? "当前范围暂无可确认的相邻观察路径" : unavailableValue} />}
                    />
                </section>
            </div>
        </div>
    );
}
