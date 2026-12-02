import { App, Button, Card, Tag } from "antd";
import { Database, RefreshCw } from "@/components/ui/icons";
import { useCallback, useEffect, useState } from "react";

import { EmptyState } from "@/components/ui/product/empty-state";
import { getAdminAigcQuotas, refreshAdminAigcQuotas, type AdminChannelAigcQuota } from "@/services/api/auth";

const labels: Record<string, string> = { Image: "生图", Video: "生视频", Text: "生文" };

export function AigcQuotaPanel() {
    const { message } = App.useApp();
    const [items, setItems] = useState<AdminChannelAigcQuota[]>([]);
    const [loading, setLoading] = useState(false);
    const load = useCallback(async () => {
        try {
            setItems((await getAdminAigcQuotas()).items);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "读取 VOD 额度失败");
        }
    }, [message]);
    useEffect(() => {
        void load();
    }, [load]);
    const refresh = async () => {
        setLoading(true);
        try {
            setItems((await refreshAdminAigcQuotas()).items);
            message.success("VOD 额度已更新");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "刷新 VOD 额度失败");
        } finally {
            setLoading(false);
        }
    };
    return (
        <section className="admin-aigc-quota" aria-label="VOD 额度">
            <div className="admin-aigc-quota-heading">
                <div className="admin-aigc-quota-title">
                    <span className="admin-aigc-quota-title-icon" aria-hidden="true">
                        <Database className="size-4" />
                    </span>
                    <div>
                        <h2>VOD 渠道额度</h2>
                        <p>每日凌晨 3 点自动同步</p>
                    </div>
                </div>
                <Button className="admin-aigc-quota-refresh" icon={<RefreshCw className="size-4" />} loading={loading} onClick={() => void refresh()}>
                    刷新全部
                </Button>
            </div>
            {items.length === 0 ? (
                <Card className="admin-aigc-quota-empty">
                    <EmptyState description="暂无已配置的腾讯云 VOD 渠道" />
                </Card>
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
                                        <span>腾讯云 VOD</span>
                                    </div>
                                </div>
                                <Tag className="admin-aigc-quota-status" color={item.status === "ok" ? "green" : item.status === "error" ? "red" : "default"}>
                                    {item.status === "ok" ? "正常" : item.status === "error" ? "查询失败" : "未同步"}
                                </Tag>
                            </div>
                            {(item.quotas ?? []).length ? (
                                <div className="admin-aigc-quota-list">
                                    {(item.quotas ?? []).map((quota) => {
                                        const availablePercent = quota.quotaLimit > 0 ? Math.min(100, Math.max(0, (quota.remaining / quota.quotaLimit) * 100)) : 0;
                                        return (
                                            <div key={quota.quotaType} className="admin-aigc-quota-row">
                                                <div className="admin-aigc-quota-row-heading">
                                                    <span>{labels[quota.quotaType] || quota.quotaType}</span>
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
                                                    <span>{quota.unit}</span>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            ) : (
                                <div className="admin-aigc-quota-unavailable">{item.errorMessage || "尚未同步额度"}</div>
                            )}
                            <div className="admin-aigc-quota-card-footer" data-status={item.status}>
                                <span className="admin-aigc-quota-live-dot" aria-hidden="true" />
                                {item.updatedAt ? `更新于 ${new Date(item.updatedAt).toLocaleString()}` : "等待首次同步"}
                            </div>
                        </Card>
                    ))}
                </div>
            )}
        </section>
    );
}
