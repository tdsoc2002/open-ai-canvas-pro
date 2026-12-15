import { useCallback, useEffect, useMemo, useState } from "react";
import { App, Button } from "antd";
import { Copy, X } from "@/components/ui/icons";

import { Select } from "@/components/ui/base/select";
import { AppModal } from "@/components/ui/product/app-modal";
import { useOutletContext } from "react-router";
import { workspaceTeamId } from "@/lib/workspace-routes";
import { canManageTeamAssets, type TeamSummary } from "@/services/api/teams";
import { useCopyText } from "@/hooks/use-copy-text";
import { createCanvasShare, deleteCanvasShare, getCanvasShare, type CanvasShareStatus } from "@/services/api/canvas-share";
import { ApiError } from "@/services/api/request";

type ShareScopeValue = "private" | "0" | "7" | "30";

const SHARE_SCOPE_OPTIONS: Array<{ value: ShareScopeValue; label: string }> = [
    { value: "private", label: "仅自己可见" },
    { value: "0", label: "所有人可查看（长期有效）" },
    { value: "7", label: "所有人可查看（7 天有效）" },
    { value: "30", label: "所有人可查看（30 天有效）" },
];

const TEAM_SHARE_OPTIONS: typeof SHARE_SCOPE_OPTIONS = [
    { value: "private", label: "停用分享链接" },
    { value: "0", label: "团队成员可查看（长期有效）" },
    { value: "7", label: "团队成员可查看（7 天有效）" },
    { value: "30", label: "团队成员可查看（30 天有效）" },
];

function resolveScopeValue(share: CanvasShareStatus): ShareScopeValue {
    if (!share.enabled) return "private";
    if (!share.expiresDays || share.expiresDays <= 0) return "0";
    if (share.expiresDays <= 7) return "7";
    return "30";
}

export function CanvasShareModal({ projectId, open, onClose, beforeCreate }: { projectId: string; open: boolean; onClose: () => void; beforeCreate: () => Promise<boolean | void> }) {
    const { message } = App.useApp();
    const copyText = useCopyText();
    const team = useOutletContext<TeamSummary | undefined>();
    const [share, setShare] = useState<CanvasShareStatus>({ enabled: false });
    const [loading, setLoading] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [scopeOpen, setScopeOpen] = useState(false);

    const shareUrl = share.token && (!workspaceTeamId || share.enabled) ? `${window.location.origin}/share/canvas/${share.token}` : "";
    const scopeValue = useMemo(() => resolveScopeValue(share), [share]);

    useEffect(() => {
        setShare({ enabled: false });
    }, [projectId]);

    useEffect(() => {
        if (!open) {
            setShare({ enabled: false });
            return;
        }
        let active = true;
        const load = async () => {
            setLoading(true);
            try {
                let result: { share: CanvasShareStatus };
                try {
                    result = await getCanvasShare(projectId);
                } catch (error) {
                    if (error instanceof ApiError && error.status === 404) {
                        const saved = await beforeCreate();
                        if (saved === false) return;
                        result = await getCanvasShare(projectId);
                    } else {
                        throw error;
                    }
                }
                if (active) setShare(result.share);
            } catch (error) {
                if (active) message.error(error instanceof Error ? error.message : "读取分享状态失败");
            } finally {
                if (active) setLoading(false);
            }
        };
        void load();
        return () => {
            active = false;
        };
    }, [beforeCreate, message, open, projectId]);

    const handleScopeChange = useCallback(
        async (next: ShareScopeValue) => {
            setScopeOpen(false);
            if (next === scopeValue) return;
            setSubmitting(true);
            try {
                if (next === "private") {
                    await deleteCanvasShare(projectId);
                    setShare((current) => ({ token: current.token, enabled: false }));
                } else {
                    const saved = await beforeCreate();
                    if (saved === false) return;
                    const result = await createCanvasShare(projectId, { expiresDays: Number(next) });
                    setShare(result.share);
                }
            } catch (error) {
                message.error(error instanceof Error ? error.message : "更新访问权限失败");
            } finally {
                setSubmitting(false);
            }
        },
        [beforeCreate, message, projectId, scopeValue],
    );

    const handleClose = () => {
        setScopeOpen(false);
        onClose();
    };

    return (
        <AppModal open={open} onCancel={handleClose} title={null} closable={false} footer={null} centered destroyOnHidden flush width={480}>
            <div className="text-foreground">
                <div className="flex items-center justify-between border-b border-border/60 px-6 py-3">
                    <h2 className="!m-0 text-base font-semibold leading-6 text-foreground">分享链接</h2>
                    <button
                        type="button"
                        onClick={handleClose}
                        aria-label="关闭"
                        className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        <X className="size-4" />
                    </button>
                </div>

                <div className="border-b border-border/60 px-6 py-5">
                    <div className="flex items-center gap-3">
                        <input
                            type="text"
                            readOnly
                            value={shareUrl}
                            placeholder={loading ? "正在获取分享链接…" : ""}
                            aria-label="分享链接"
                            onFocus={(event) => event.currentTarget.select()}
                            className="h-10 min-w-0 flex-1 truncate rounded-lg border-0 bg-foreground/[0.06] px-3.5 text-sm text-muted-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        />
                        <Button type="primary" size="large" className="!h-10 shrink-0 !rounded-lg !px-4 !font-medium" icon={<Copy className="size-4" />} disabled={!shareUrl || loading || submitting} onClick={() => copyText(shareUrl, "分享链接已复制")}>
                            复制链接
                        </Button>
                    </div>
                </div>

                <div className="px-6 py-5">
                    {workspaceTeamId && !canManageTeamAssets(team) ? (
                        <div className="text-sm font-medium text-foreground">{loading ? "正在读取分享状态…" : share.enabled ? "仅当前团队成员可查看" : "分享链接未开启，请联系空间所有者或组长"}</div>
                    ) : (
                        <>
                            <div className="mb-3.5 text-sm font-medium text-foreground">访问权限设置</div>
                            <div className="flex items-center justify-between gap-4">
                                <span className="text-sm text-muted-foreground">选择范围</span>
                                <Select<ShareScopeValue>
                                    ariaLabel="选择范围"
                                    appearance="field"
                                    value={scopeValue}
                                    open={scopeOpen}
                                    onOpenChange={setScopeOpen}
                                    disabled={loading || submitting}
                                    loading={submitting}
                                    onSelect={(next) => void handleScopeChange(next)}
                                    className="w-56"
                                    options={workspaceTeamId ? TEAM_SHARE_OPTIONS : SHARE_SCOPE_OPTIONS}
                                />
                            </div>
                        </>
                    )}
                </div>
            </div>
        </AppModal>
    );
}
