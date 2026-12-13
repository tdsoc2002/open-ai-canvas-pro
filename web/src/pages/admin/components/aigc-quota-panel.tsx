import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Tag } from "antd";
import { Database, RefreshCw } from "@/components/ui/icons";
import { useEffect, useState } from "react";

import { EmptyState } from "@/components/ui/product/empty-state";
import { getAdminAigcQuotas, refreshAdminAigcQuotas } from "@/services/api/auth";

const refreshSeconds = 30;
const labels: Record<string, string> = { Image: "生图", Video: "生视频", Text: "生文" };
const periods: Record<string, string> = { Day: "每日", Month: "每月", Total: "累计" };
const statuses = {
    ok: { label: "已同步", color: "green" },
    stale: { label: "超过 24 小时未更新", color: "orange" },
    error: { label: "同步失败", color: "red" },
    not_configured: { label: "未同步", color: "default" },
};

async function fetchQuotas(signal: AbortSignal) {
    try {
        const { items } = await refreshAdminAigcQuotas(signal);
        return { items, refreshError: "" };
    } catch (error) {
        if (signal.aborted || (error instanceof Error && error.name === "AbortError")) throw error;
        // 部分渠道失败时，重新读取已成功的渠道和其余渠道最后一次成功的快照。
        const { items } = await getAdminAigcQuotas(signal);
        return { items, refreshError: error instanceof Error ? error.message : "刷新 VOD 额度失败" };
    }
}

export function AigcQuotaPanel() {
    const [visible, setVisible] = useState(() => !document.hidden);
    useEffect(() => {
        const updateVisibility = () => setVisible(!document.hidden);
        document.addEventListener("visibilitychange", updateVisibility);
        return () => document.removeEventListener("visibilitychange", updateVisibility);
    }, []);
    const query = useQuery({
        queryKey: ["admin", "aigc-quotas"],
        queryFn: ({ signal }) => fetchQuotas(signal),
        enabled: visible,
        staleTime: 0,
        refetchInterval: (query) => (query.state.data?.items.length === 0 ? false : refreshSeconds * 1000),
    });
    const items = query.data?.items ?? [];
    const loading = query.isFetching;
    const refreshError = query.error?.message || query.data?.refreshError;
    const showError = query.isError || (!!refreshError && !items.some((item) => item.status === "error"));
    const showCached = showError || query.isPaused;
    let description = items.length ? `每 ${refreshSeconds} 秒查询一次腾讯云，切回页面时立即刷新` : "腾讯云点播应用配额";
    if (loading) description = "正在查询腾讯云点播额度…";
    if (query.isPaused) description = "网络已断开，恢复后自动刷新";
    return (
        <section id="admin-aigc-quota" className="admin-aigc-quota" aria-label="VOD 额度" aria-busy={loading}>
            <div className="admin-aigc-quota-heading">
                <div className="admin-aigc-quota-title">
                    <span className="admin-aigc-quota-title-icon" aria-hidden="true">
                        <Database className="size-4" />
                    </span>
                    <div>
                        <h2>VOD 渠道额度</h2>
                        <p>{description}</p>
                    </div>
                </div>
                <Button className="admin-aigc-quota-refresh" icon={<RefreshCw className="size-4" />} loading={loading} onClick={() => void query.refetch({ cancelRefetch: false })}>
                    立即刷新
                </Button>
            </div>
            {showError && <Alert type="error" showIcon title={items.length ? "本次刷新失败，以下为上次保存的额度" : "无法获取 VOD 额度"} description={refreshError} />}
            {items.length === 0 ? (
                !query.isPending &&
                !refreshError && (
                    <Card className="admin-aigc-quota-empty">
                        <EmptyState description="暂无可查询的渠道。请在「渠道与模型」配置腾讯云 VOD 官方地址和点播应用 ID。" />
                    </Card>
                )
            ) : (
                <div className="admin-aigc-quota-grid">
                    {items.map((item) => (
                        <Card key={item.channelId} className="admin-aigc-quota-card">
                            <div className="admin-aigc-quota-card-header">
                                <div className="admin-aigc-quota-channel">
                                    <span className="admin-aigc-quota-channel-mark" aria-hidden="true">
                                        <Database className="size-4" />
                                    </span>
                                    <div>
                                        <h3>{item.channelName}</h3>
                                        <span>点播应用 ID {item.appId}</span>
                                    </div>
                                </div>
                                <Tag className="admin-aigc-quota-status" color={showCached ? "orange" : statuses[item.status].color}>
                                    {showCached ? "历史数据" : statuses[item.status].label}
                                </Tag>
                            </div>
                            {item.errorMessage && (
                                <div className="admin-aigc-quota-unavailable">
                                    {item.errorMessage}
                                    {item.updatedAt && "，以下为上次成功同步的数据。"}
                                </div>
                            )}
                            {item.quotas.length ? (
                                <div className="admin-aigc-quota-list">
                                    {item.quotas.map((quota) => {
                                        const availablePercent = quota.quotaLimit > 0 ? Math.min(100, Math.max(0, (quota.remaining / quota.quotaLimit) * 100)) : 0;
                                        return (
                                            <div key={quota.quotaType} className="admin-aigc-quota-row">
                                                <div className="admin-aigc-quota-row-heading">
                                                    <span>{labels[quota.quotaType] || quota.quotaType}剩余</span>
                                                    <strong>
                                                        {quota.remaining.toLocaleString()}
                                                        <small>
                                                            / {quota.quotaLimit.toLocaleString()} {quota.unit}
                                                        </small>
                                                    </strong>
                                                </div>
                                                <div
                                                    className="admin-aigc-quota-progress"
                                                    role="progressbar"
                                                    aria-label={`${labels[quota.quotaType] || quota.quotaType}剩余额度`}
                                                    aria-valuemin={0}
                                                    aria-valuemax={100}
                                                    aria-valuenow={Math.round(availablePercent)}
                                                >
                                                    <span style={{ width: `${availablePercent}%` }} />
                                                </div>
                                                <div className="admin-aigc-quota-row-meta">
                                                    <span>{Math.round(availablePercent)}% 可用</span>
                                                    <span>
                                                        {periods[quota.quotaPeriod] || quota.quotaPeriod}已用 {quota.usage.toLocaleString()} {quota.unit}
                                                    </span>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            ) : (
                                !item.errorMessage && <div className="admin-aigc-quota-unavailable">尚未同步额度</div>
                            )}
                            <div className="admin-aigc-quota-card-footer" data-status={showCached ? "stale" : item.status}>
                                <span className="admin-aigc-quota-live-dot" aria-hidden="true" />
                                {item.updatedAt ? `上次同步成功于 ${new Date(item.updatedAt).toLocaleString()}` : "尚无成功同步记录"}
                            </div>
                        </Card>
                    ))}
                </div>
            )}
        </section>
    );
}
