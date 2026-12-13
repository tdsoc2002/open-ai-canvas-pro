import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Select } from "antd";
import { Link } from "react-router";
import { ArrowRight, Copy, Loader2, Mail, Plus, RefreshCw, Share2, ShieldCheck } from "@/components/ui/icons";
import { openTeamCreation } from "@/components/layout/team-creation-dialog";
import { openTeamInvitations } from "@/components/layout/team-invitation-center";
import { AppModal } from "@/components/ui/product/app-modal";
import { teamKeys } from "@/lib/team-query-keys";
import { listTeams, type TeamAssetPublicationResult } from "@/services/api/teams";
import { createPersonalAssetPublication } from "@/services/team-asset-publication";
import { useUserStore } from "@/stores/use-user-store";
import "@/components/layout/team-spaces.css";

export function TeamAssetShareModal({ assetIds, onClose }: { assetIds: readonly string[]; onClose: () => void }) {
    const userId = useUserStore((state) => state.user?.id) || "";
    const queryClient = useQueryClient();
    const [teamId, setTeamId] = useState<string>();
    const [remainingIds, setRemainingIds] = useState(() => [...assetIds]);
    const operation = useRef<ReturnType<typeof createPersonalAssetPublication> | undefined>(undefined);
    const [results, setResults] = useState<TeamAssetPublicationResult[]>([]);
    const teams = useQuery({ queryKey: teamKeys.list(userId), queryFn: ({ signal }) => listTeams(signal) });
    const publish = useMutation({
        mutationFn: async () => {
            if (!teamId) throw new Error("请选择目标空间");
            operation.current ??= createPersonalAssetPublication(teamId, remainingIds, crypto.randomUUID());
            return operation.current();
        },
        onSuccess: async (next) => {
            setResults((current) => [...current.filter((result) => !next.some((item) => item.sourceAssetId === result.sourceAssetId)), ...next]);
            setRemainingIds(next.filter((result) => result.error).map((result) => result.sourceAssetId));
            operation.current = undefined;
            await queryClient.invalidateQueries({ queryKey: teamKeys.space(userId, teamId!) });
        },
    });
    const succeeded = results.filter((result) => result.asset).length;
    const failedResults = results.filter((result) => result.error);

    return (
        <AppModal
            centered
            title={
                <span className="team-modal-heading">
                    <span className="team-modal-heading-icon">
                        <Share2 aria-hidden className="size-5" />
                    </span>
                    <span className="team-modal-heading-text">
                        <strong>共享到公司或小组</strong>
                    </span>
                </span>
            }
            open
            onCancel={() => {
                if (!publish.isPending) onClose();
            }}
            width={580}
            confirmLoading={publish.isPending}
            okText={publish.isError ? "重试同一发布请求" : `共享 ${remainingIds.length} 项`}
            okButtonProps={{ disabled: !teamId || !remainingIds.length }}
            onOk={() => publish.mutate()}
            cancelText={remainingIds.length ? "关闭" : "完成"}
        >
            <div className="space-y-4 pt-1">
                <div className="team-feature-strip" aria-label="素材共享说明">
                    <div className="team-feature-chip">
                        <strong>
                            <Copy aria-hidden />
                            空间专属副本
                        </strong>
                        <span>不占用或锁定个人原件</span>
                    </div>
                    <div className="team-feature-chip">
                        <strong>
                            <ShieldCheck aria-hidden />
                            离队持久保留
                        </strong>
                        <span>删除原件不影响副本</span>
                    </div>
                    <div className="team-feature-chip">
                        <strong>
                            <RefreshCw aria-hidden />
                            失败幂等重试
                        </strong>
                        <span>未同步素材可完成后重发</span>
                    </div>
                </div>

                <label className="block space-y-2">
                    <span className="text-sm font-medium">目标空间</span>
                    <Select
                        className="w-full"
                        size="large"
                        placeholder="选择已加入的公司或小组"
                        loading={teams.isPending}
                        value={teamId}
                        disabled={publish.isPending || results.length > 0 || publish.isError}
                        showSearch={{ optionFilterProp: "label" }}
                        options={teams.data?.map((team) => ({ value: team.id, label: team.parentName ? `${team.parentName} / ${team.name}` : team.name }))}
                        onChange={(value) => {
                            setTeamId(value);
                            operation.current = undefined;
                        }}
                    />
                </label>

                {teams.isError ? <Alert type="error" showIcon title={teams.error.message} action={<Button onClick={() => void teams.refetch()}>重试</Button>} /> : null}

                {teams.data?.length === 0 && !publish.isPending ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-border bg-muted/40 px-4 py-3.5">
                        <span className="text-sm text-muted-foreground">你还没有加入公司或小组。</span>
                        <div className="flex flex-wrap items-center gap-2">
                            <Button
                                size="small"
                                icon={<Mail className="size-3.5" />}
                                onClick={() => {
                                    onClose();
                                    openTeamInvitations();
                                }}
                            >
                                查看邀请
                            </Button>
                            <Button
                                size="small"
                                type="primary"
                                icon={<Plus className="size-3.5" />}
                                onClick={() => {
                                    onClose();
                                    openTeamCreation();
                                }}
                            >
                                创建公司
                            </Button>
                        </div>
                    </div>
                ) : null}

                {publish.isError ? <Alert type="error" showIcon title="发布尚未确认" description={`${publish.error.message}。保留当前目标和请求标识重试，避免重复发布。`} /> : null}

                {publish.isPending ? (
                    <div role="status" className="flex items-center gap-2.5 rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
                        <Loader2 className="size-4 animate-spin text-[color:var(--brand,var(--primary))]" aria-hidden />
                        正在核对服务端素材并发布副本，请勿关闭窗口…
                    </div>
                ) : null}

                {succeeded > 0 ? (
                    <Alert
                        type="success"
                        showIcon
                        title={`已成功共享 ${succeeded} 项素材到目标空间的资产库`}
                        action={
                            <Link className="inline-flex items-center gap-1 font-medium text-[color:var(--brand,var(--primary))]" to={`/teams/${encodeURIComponent(teamId!)}/assets`}>
                                查看资产库
                                <ArrowRight className="size-3.5" aria-hidden />
                            </Link>
                        }
                    />
                ) : null}

                {failedResults.length > 0 ? (
                    <div className="max-h-60 space-y-2 overflow-auto">
                        {failedResults.map((result) => (
                            <Alert key={result.sourceAssetId} type="error" showIcon title={`素材 ${result.sourceAssetId} 未共享`} description={result.error?.msg} />
                        ))}
                    </div>
                ) : null}
            </div>
        </AppModal>
    );
}
