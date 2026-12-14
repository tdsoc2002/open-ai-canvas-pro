import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Alert, App, Button, Pagination, Spin, Tag } from "antd";
import { AdminDrawer } from "@/pages/admin/ui/overlays";
import { listMediaDeliveryIssues, retryMediaDelivery, type MediaDeliveryIssue } from "@/services/api/auth";

const states: Record<MediaDeliveryIssue["state"], string> = { queued: "排队中", running: "保存中", failed: "保存失败", pending: "待写回", unavailable: "原件不可用", recoverable: "已停止写回" };
const reasons: Record<string, string> = {
    supplement: "免费补交缺失原图",
    download: "获取原件",
    billing: "原件已保存，图片用量待核对",
    checkpoint_missing: "恢复记录不可用，需核对原任务",
    original_unreadable: "已归档原件无法读取",
    local_save: "本地存储",
    upload: "上传存储",
    checkpoint: "保存恢复记录",
    register: "登记素材",
    membership: "团队权限变化",
    binding_changed: "原节点已移除或换代",
    binding_pending: "未绑定节点",
    prior_media: "旧作品未登记版本",
    canvas_missing: "画布已移除",
    canvas_invalid: "画布数据异常",
    editor_required: "需要编辑器处理",
    batch_changed: "批次已变化",
    node_changed: "节点已变化",
    project_inactive: "项目不可写",
    canvas_write: "写入画布",
    storage_access: "存储只读或不可用",
    output_unavailable: "原件不完整",
    task_missing: "任务不存在",
};
const limit = 20;

export function MediaDeliveryMonitor() {
    const [open, setOpen] = useState(false);
    const [page, setPage] = useState(1);
    const { message } = App.useApp();
    const query = useQuery({ queryKey: ["admin", "media-deliveries", open ? page : 1], queryFn: ({ signal }) => listMediaDeliveryIssues(open ? page : 1, limit, signal), refetchInterval: open ? 15000 : 60000 });
    const retry = useMutation({
        mutationFn: retryMediaDelivery,
        onSuccess: () => {
            message.success("已加入交付队列");
            void query.refetch();
        },
        onError: (error) => message.error(error.message),
    });
    const alerts = query.data?.alerts;
    return (
        <>
            <Button
                onClick={() => {
                    setPage(1);
                    setOpen(true);
                }}
            >
                作品交付{query.isError ? " · 读取失败" : alerts ? <Tag color="warning">{alerts} 条需关注</Tag> : null}
            </Button>
            <AdminDrawer
                open={open}
                onClose={() => setOpen(false)}
                size="min(620px, 100vw)"
                title="未完成交付"
                extra={
                    <Button loading={query.isFetching} onClick={() => void query.refetch()}>
                        刷新
                    </Button>
                }
            >
                {query.isError ? (
                    <Alert type="error" showIcon title="交付记录读取失败" description={query.error.message} />
                ) : query.isPending ? (
                    <Spin />
                ) : (
                    <div className="space-y-4">
                        {query.data.alerts > 0 ? <Alert type="warning" showIcon title={`${query.data.alerts} 条失败、暂停或长时间未完成`} /> : null}
                        {!query.data.total ? <div>暂无待处理的交付</div> : null}
                        {query.data.items.map((item) => {
                            const stopped = ["failed", "recoverable", "unavailable"].includes(item.state);
                            return (
                                <section key={`${item.phase}-${item.taskId}`} className="space-y-2 border-b border-border pb-3 text-sm">
                                    <div className="flex items-center gap-2">
                                        <strong>{item.phase === "original" ? "原件恢复" : item.phase === "archive" ? "原件归档" : item.phase === "integrity" ? "原件巡检" : "画布写回"}</strong>
                                        <Tag color={stopped ? "warning" : "processing"}>{item.phase === "original" && item.state === "pending" ? "待恢复" : states[item.state]}</Tag>
                                        <span>{reasons[item.reason] ?? item.reason}</span>
                                        {stopped && item.phase !== "integrity" ? (
                                            <Button size="small" className="ms-auto" disabled={retry.isPending} loading={retry.isPending && retry.variables.taskId === item.taskId} onClick={() => retry.mutate(item)}>
                                                {item.phase === "archive" ? "重新保存" : "重新投递"}
                                            </Button>
                                        ) : null}
                                    </div>
                                    <div className="break-all font-mono text-xs">{item.taskId}</div>
                                    <div className="text-xs text-foreground/65">
                                        {item.phase === "original" ? "恢复尝试" : item.phase === "canvas" ? "投递尝试" : "任务领取"} {item.attempts} 次 · 更新于 {new Date(item.updatedAt).toLocaleString()}
                                        {!stopped && item.nextAttemptAt ? ` · 下次检查 ${new Date(item.nextAttemptAt).toLocaleString()}` : ""}
                                    </div>
                                </section>
                            );
                        })}
                        <Pagination current={page} pageSize={limit} total={query.data.total} showSizeChanger={false} onChange={setPage} hideOnSinglePage={page === 1} />
                    </div>
                )}
            </AdminDrawer>
        </>
    );
}
