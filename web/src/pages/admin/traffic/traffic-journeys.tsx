import type { ColumnsType } from "antd/es/table";
import { ArrowRight, ChevronDown, Flag, Info, LogIn, LogOut, Route } from "@/components/ui/icons";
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
                    <details className="admin-traffic-ops-details">
                        <summary>
                            <span>
                                <Info className="size-3.5" aria-hidden="true" />
                                口径与运营建议
                            </span>
                            <ChevronDown className="size-3.5" aria-hidden="true" />
                        </summary>
                        <ul>
                            <li>按范围内每个有 PV 的会话，取服务端最早／最晚接收秒对应的页面。该秒有多个页面时计为歧义，不分配页面；占比以范围内 PV 会话为分母，含未分配会话。</li>
                            <li>登记 13 类页面，当前实际路由覆盖 11 类；仅观察所选时段，范围截断、跨标签共用会话与采集缺失都可能改变首末页；不能据末页推算真实退出、跳出或停留。</li>
                            <li>先核对活动是否承接到预期页面；对高频末页检查下一步按钮与相关内容是否清晰，再结合下方观察路径判断，不把末页多直接当作体验差。</li>
                        </ul>
                    </details>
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
                    <details className="admin-traffic-ops-details">
                        <summary>
                            <span>
                                <Info className="size-3.5" aria-hidden="true" />
                                口径与运营建议
                            </span>
                            <ChevronDown className="size-3.5" aria-hidden="true" />
                        </summary>
                        <ul>
                            <li>按服务端接收秒观察相邻 PV 页面对，按涉及会话数展示前 10 条，当前路由覆盖登记的 13 类页面中的 11 类。同一会话同一路径只计一次，可出现在多条路径中。比例以本次聚合的 PV 会话为分母，各路径占比不能相加。</li>
                            <li>歧义点不跨越串接；未采集的页面、范围外事件、跨标签行为和接收延迟都可能改变投影，不代表真实直接点击顺序。</li>
                            <li>高频路径可优先放置便捷入口；预期衔接较弱时核对按钮命名、位置和内容关联，再观察调整前后变化，不凭排名认定因果或流失。</li>
                        </ul>
                    </details>
                </section>
            </div>
        </div>
    );
}
