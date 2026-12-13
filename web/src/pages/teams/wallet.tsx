import { useId, useRef, useState } from "react";
import { useOutletContext } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Table, type RefSelectProps } from "antd";
import { Select } from "@/components/ui/base/select";
import { ArrowDownLeft, ArrowRight, ArrowUpRight, Building2, Check, Coins, Info, Layers, LockKeyhole, ReceiptText, RefreshCw, UserRound, Users, Wallet } from "@/components/ui/icons";
import { AppModal } from "@/components/ui/product/app-modal";
import { parseTeamCreditAmount, teamCredits, teamKeys } from "@/lib/team-query-keys";
import { getSpaceCreditOverview, getTeamLedger, getTeamWallet, listTeamMembers, transferTeamCredits, type TeamLedgerEntry, type TeamSummary } from "@/services/api/teams";
import { useUserStore } from "@/stores/use-user-store";
import { TeamIconTile, TeamManagementPage, TeamMemberAvatar, TeamTableSection, TeamTableTabs } from "./team-management-page";
import "@/components/layout/team-spaces.css";

const actions = { fund: "转入公司", withdraw: "转回个人", allocate: "划拨额度", reclaim: "回收额度" };
type TransferAction = keyof typeof actions;
const transferDescriptions: Record<string, string> = { ...actions, member_leave: "退出回收", billing_release: "退出后退回余额" };
const billingDescriptions = { reserve: "任务冻结", consume: "任务结算", refund: "任务退回" };
const sharePercent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const PRESET_CREDITS = [50, 100, 500, 1000] as const;

function microToInputString(micro: number) {
    if (micro <= 0) return "";
    return (micro / 1_000_000).toFixed(6).replace(/\.?0+$/, "");
}

export function TeamWalletPane() {
    const team = useOutletContext<TeamSummary>();
    const userId = useUserStore((state) => state.user?.id) || "";
    const prefix = teamKeys.space(userId, team.id);
    const owner = team.role === "owner" || team.role === "leader";
    const captions = team.parentId ? { ...actions, fund: "从公司公共池转入", withdraw: "转回公司公共池" } : { ...actions, fund: "从个人钱包转入" };
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const wallet = useQuery({ queryKey: [...prefix, "wallet", team.role], queryFn: ({ signal }) => getTeamWallet(team.id, signal) });
    const members = useQuery({ queryKey: [...prefix, "members", team.role], queryFn: ({ signal }) => listTeamMembers(team.id, signal), enabled: owner });
    const [page, setPage] = useState(1);
    const ledger = useQuery({
        queryKey: [...prefix, "ledger", team.role, page],
        queryFn: ({ signal }) => getTeamLedger(team.id, page, signal),
        placeholderData: (previousData, previousQuery) => (previousQuery?.queryKey[1] === userId && previousQuery?.queryKey[3] === team.id && previousQuery?.queryKey[5] === team.role ? previousData : undefined),
    });
    const [form, setForm] = useState<{ action: TransferAction; membershipId?: string; idempotencyKey: string }>();
    const [amount, setAmount] = useState("");
    const fieldId = useId();
    const amountInputRef = useRef<HTMLInputElement>(null);
    const memberSelectRef = useRef<RefSelectProps>(null);
    const spaceOverview = useQuery({
        queryKey: teamKeys.credits(userId),
        queryFn: ({ signal }) => getSpaceCreditOverview(signal),
        enabled: Boolean(userId) && (form?.action === "fund" || form?.action === "withdraw"),
        staleTime: 15_000,
    });

    const openTransfer = (action: TransferAction, membershipId?: string) => {
        setAmount("");
        setForm({ action, membershipId, idempotencyKey: crypto.randomUUID() });
    };
    const parsedAmount = parseTeamCreditAmount(amount);
    const transfer = useMutation({
        mutationFn: async () => {
            if (!form || parsedAmount === undefined) throw new Error("请输入大于零且最多六位小数的积分");
            if ((form.action === "allocate" || form.action === "reclaim") && !form.membershipId) throw new Error("请选择成员");
            return transferTeamCredits(team.id, { ...form, amountMicrocredits: parsedAmount });
        },
        onSuccess: async () => {
            setForm(undefined);
            await queryClient.invalidateQueries({ queryKey: prefix });
            if (team.parentId) await queryClient.invalidateQueries({ queryKey: teamKeys.space(userId, team.parentId) });
            window.dispatchEvent(new CustomEvent("wallet:updated"));
            message.success("积分划转成功");
        },
        onError: (error) => message.error(error.message),
    });

    const account = wallet.data?.myAccount;
    const poolAvailable = wallet.data?.poolAvailableMicrocredits ?? 0;
    const memberEntries = wallet.data?.members ?? [];
    const totalAllocatedAvailable = memberEntries.reduce((sum, item) => sum + item.account.availableMicrocredits, 0);
    const totalTeamReserved = owner && memberEntries.length > 0 ? memberEntries.reduce((sum, item) => sum + item.account.reservedMicrocredits, 0) : (account?.reservedMicrocredits ?? 0);
    const totalPoolAssets = poolAvailable + totalAllocatedAvailable + totalTeamReserved;

    const selectedMemberEntry = form?.membershipId ? memberEntries.find((item) => item.membershipId === form.membershipId) : undefined;
    const selectedMember = form?.membershipId ? members.data?.find((item) => item.id === form.membershipId) : undefined;
    const selectedMemberName = selectedMember ? selectedMember.displayName || selectedMember.username : undefined;
    const externalPoolAvailable = team.parentId ? spaceOverview.data?.spaces.find((item) => item.teamId === team.parentId)?.poolAvailableMicrocredits : spaceOverview.data?.personal.availableMicrocredits;
    const sourceMaxMicro = form?.action === "allocate" || form?.action === "withdraw" ? poolAvailable : form?.action === "reclaim" ? selectedMemberEntry?.account.availableMicrocredits : form?.action === "fund" ? externalPoolAvailable : undefined;
    const exceedsBalance = parsedAmount !== undefined && sourceMaxMicro !== undefined && parsedAmount > sourceMaxMicro;
    const needsMember = (form?.action === "allocate" || form?.action === "reclaim") && !form.membershipId;
    const canSubmit = Boolean(form) && parsedAmount !== undefined && !exceedsBalance && !needsMember;

    const kind = team.parentId ? "小组" : "公司";
    const transferLabels: Record<string, string> = {
        ...transferDescriptions,
        group_fund: team.parentId ? "公司拨入" : "拨给小组",
        group_withdraw: team.parentId ? "退回公司" : "小组退回",
    };
    const poolLabel = kind + "公共池";
    const externalSourceLabel = team.parentId ? team.parentName || "公司公共池" : "个人钱包";
    const ExternalIcon = team.parentId ? Building2 : Wallet;
    const PoolIcon = team.parentId ? Layers : Building2;
    const transferRoute =
        form?.action === "fund"
            ? {
                  fromIcon: ExternalIcon,
                  fromName: externalSourceLabel,
                  fromMeta:
                      externalPoolAvailable !== undefined ? (
                          <>
                              可用 <strong>{teamCredits(externalPoolAvailable)}</strong> 积分
                          </>
                      ) : spaceOverview.isPending ? (
                          "正在读取可用余额…"
                      ) : (
                          "实时核验可用余额"
                      ),
                  toIcon: PoolIcon,
                  toName: `${team.name} · 公共池`,
                  toMeta: (
                      <>
                          当前 <strong>{teamCredits(poolAvailable)}</strong> 积分
                      </>
                  ),
              }
            : form?.action === "withdraw"
              ? {
                    fromIcon: PoolIcon,
                    fromName: `${team.name} · ${poolLabel}`,
                    fromMeta: (
                        <>
                            可退 <strong>{teamCredits(poolAvailable)}</strong> 积分
                        </>
                    ),
                    toIcon: ExternalIcon,
                    toName: externalSourceLabel,
                    toMeta:
                        externalPoolAvailable !== undefined ? (
                            <>
                                当前 <strong>{teamCredits(externalPoolAvailable)}</strong> 积分
                            </>
                        ) : (
                            "实时入账"
                        ),
                }
              : form?.action === "allocate"
                ? {
                      fromIcon: Layers,
                      fromName: "公共待分配池",
                      fromMeta: (
                          <>
                              可用 <strong>{teamCredits(poolAvailable)}</strong> 积分
                          </>
                      ),
                      toIcon: UserRound,
                      toName: selectedMemberName || "待指定成员",
                      toMeta: selectedMemberEntry ? (
                          <>
                              当前 <strong>{teamCredits(selectedMemberEntry.account.availableMicrocredits)}</strong> 积分
                          </>
                      ) : (
                          "请在下方选择成员"
                      ),
                  }
                : {
                      fromIcon: UserRound,
                      fromName: selectedMemberName || "待指定成员",
                      fromMeta: selectedMemberEntry ? (
                          <>
                              可回收 <strong>{teamCredits(selectedMemberEntry.account.availableMicrocredits)}</strong> 积分
                          </>
                      ) : (
                          "请在下方选择成员"
                      ),
                      toIcon: Layers,
                      toName: "公共待分配池",
                      toMeta: (
                          <>
                              当前 <strong>{teamCredits(poolAvailable)}</strong> 积分
                          </>
                      ),
                  };
    const RouteFromIcon = transferRoute.fromIcon;
    const RouteToIcon = transferRoute.toIcon;

    const applyAmountText = (next: string) => {
        setAmount(next);
        if (form) setForm({ ...form, idempotencyKey: crypto.randomUUID() });
    };

    const ledgerAccount = (entry: TeamLedgerEntry) => {
        if (entry.accountId === account?.id) return "我的可用额度";
        if (entry.accountId === wallet.data?.pool?.id) return kind + "待分配";
        if (entry.membershipId) {
            const member = members.data?.find((candidate) => candidate.id === entry.membershipId);
            return member?.displayName || member?.username || "历史成员额度";
        }
        return "所有者个人钱包";
    };

    const headerActions = owner ? (
        <>
            <Button aria-label="刷新额度" icon={<RefreshCw className="size-4" />} loading={wallet.isFetching} onClick={() => void wallet.refetch()} />
            {team.role === "owner" && (
                <>
                    <Button icon={<ArrowUpRight aria-hidden />} onClick={() => openTransfer("withdraw")}>
                        {captions.withdraw}
                    </Button>
                    <Button type="primary" icon={<ArrowDownLeft aria-hidden />} onClick={() => openTransfer("fund")}>
                        {captions.fund}
                    </Button>
                </>
            )}
        </>
    ) : (
        <Button icon={<RefreshCw className="size-4" />} loading={wallet.isFetching} onClick={() => void wallet.refetch()}>
            刷新额度
        </Button>
    );

    const memberQuotaTable = (
        <TeamTableSection
            borderless
            loading={wallet.isPending || members.isPending}
            refreshing={(wallet.isFetching || members.isFetching) && !(wallet.isPending || members.isPending)}
            emptyState={wallet.isSuccess && members.isSuccess && !wallet.data.members?.length ? { icon: Users, title: "暂无成员额度" } : undefined}
        >
            {members.isError ? <Alert className="mx-5 my-4" type="error" title={members.error.message} /> : null}
            <Table
                size="middle"
                rowKey="membershipId"
                dataSource={wallet.data?.members}
                pagination={{ className: "px-4", pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }}
                scroll={{ x: 640 }}
                locale={{ emptyText: null }}
                columns={[
                    {
                        title: "成员",
                        key: "name",
                        render: (_, entry) => {
                            const member = members.data?.find((item) => item.id === entry.membershipId);
                            const label = member?.displayName || member?.username || entry.userId;
                            const isOwnerRow = member?.role === "owner" || member?.role === "leader";
                            return (
                                <div className="flex items-center gap-3">
                                    <TeamMemberAvatar name={label} seed={member?.username || entry.userId} owner={isOwnerRow} />
                                    <div className="min-w-0">
                                        <div className="truncate font-medium">{label}</div>
                                        {member?.username ? <div className="text-xs text-muted-foreground">@{member.username}</div> : null}
                                    </div>
                                </div>
                            );
                        },
                    },
                    {
                        title: "可用额度",
                        key: "available",
                        align: "right",
                        className: "tabular-nums",
                        render: (_, entry) => {
                            const avail = entry.account.availableMicrocredits;
                            const share = totalAllocatedAvailable > 0 && memberEntries.length > 1 ? avail / totalAllocatedAvailable : null;
                            return (
                                <div>
                                    <strong className="font-semibold">{teamCredits(avail)}</strong>
                                    {share !== null && (
                                        <span className="team-cost-share" title="占成员已分配可用总额比例">
                                            <span aria-hidden="true">
                                                <i style={{ width: `${share * 100}%` }} />
                                            </span>
                                            {share > 0 && share < 0.001 ? "<0.1%" : sharePercent.format(share)}
                                        </span>
                                    )}
                                </div>
                            );
                        },
                    },
                    { title: "任务冻结", key: "reserved", align: "right", className: "tabular-nums", render: (_, entry) => teamCredits(entry.account.reservedMicrocredits) },
                    {
                        title: "操作",
                        key: "actions",
                        align: "right",
                        width: 168,
                        render: (_, entry) => (
                            <div className="flex justify-end gap-2">
                                <Button size="small" icon={<ArrowDownLeft className="size-3.5" />} onClick={() => openTransfer("allocate", entry.membershipId)}>
                                    划拨
                                </Button>
                                <Button size="small" onClick={() => openTransfer("reclaim", entry.membershipId)}>
                                    回收
                                </Button>
                            </div>
                        ),
                    },
                ]}
            />
        </TeamTableSection>
    );

    const ledgerTable = (
        <TeamTableSection
            borderless={owner}
            loading={ledger.isPending}
            refreshing={ledger.isFetching && !ledger.isPending}
            title={owner ? undefined : "我的积分流水"}
            icon={owner ? undefined : ReceiptText}
            extra={owner ? undefined : headerActions}
            emptyState={ledger.isSuccess && !ledger.data.entries?.length ? { icon: ReceiptText, title: "暂无积分流水" } : undefined}
        >
            {ledger.isError ? <Alert className="mx-5 my-4" type="error" title={ledger.error.message} /> : null}
            <Table
                size="middle"
                rowKey="id"
                className={ledger.isPlaceholderData ? "team-refreshing-surface opacity-65" : undefined}
                dataSource={ledger.data?.entries}
                pagination={{ className: "px-4", current: page, pageSize: 20, total: ledger.data?.total, onChange: setPage, hideOnSinglePage: true, showSizeChanger: false }}
                scroll={{ x: 680 }}
                locale={{ emptyText: null }}
                columns={[
                    { title: "时间", dataIndex: "createdAt", className: "whitespace-nowrap tabular-nums", render: (value: string) => new Date(value).toLocaleString() },
                    { title: "账户", key: "account", render: (_, entry) => <span className="font-medium">{ledgerAccount(entry)}</span> },
                    {
                        title: "说明",
                        key: "description",
                        render: (_, entry) => {
                            const label = entry.type === "team_transfer" ? transferLabels[entry.note || ""] || "积分划转" : billingDescriptions[entry.type];
                            const tone = entry.type === "refund" || entry.availableDeltaMicrocredits > 0 ? "success" : entry.type === "reserve" ? "warning" : entry.type === "consume" ? "brand" : "neutral";
                            const Icon = entry.type === "reserve" ? LockKeyhole : entry.type === "consume" ? Coins : entry.availableDeltaMicrocredits >= 0 ? ArrowDownLeft : ArrowUpRight;
                            return (
                                <span className="inline-flex items-center gap-2">
                                    <TeamIconTile icon={Icon} tone={tone} size="sm" />
                                    {label}
                                </span>
                            );
                        },
                    },
                    {
                        title: "可用变动",
                        dataIndex: "availableDeltaMicrocredits",
                        align: "right",
                        className: "tabular-nums",
                        render: (value: number) => <span className={value > 0 ? "font-medium text-[color:var(--palette-status-success)]" : undefined}>{value > 0 ? `+${teamCredits(value)}` : teamCredits(value)}</span>,
                    },
                    { title: "冻结变动", dataIndex: "reservedDeltaMicrocredits", align: "right", className: "tabular-nums", render: (value: number) => teamCredits(value) },
                    { title: "变动后可用", dataIndex: "availableAfterMicrocredits", align: "right", className: "font-semibold tabular-nums", render: (value: number) => teamCredits(value) },
                ]}
            />
        </TeamTableSection>
    );

    const kpiCards = [
        {
            label: "我的可用额度",
            value: account?.availableMicrocredits,
            icon: Wallet,
            tone: "brand" as const,
            featured: true,
            badge: "个人可用",
            foot: `我的冻结 ${account === undefined ? "—" : teamCredits(account.reservedMicrocredits)} 积分`,
        },
        {
            label: "公共待分配",
            value: wallet.data?.poolAvailableMicrocredits,
            icon: Layers,
            tone: "info" as const,
            featured: false,
            badge: kind + "资金池",
            foot: owner ? "可随时划拨给空间成员" : team.parentId ? "由组长分配额度" : "由公司所有者分配额度",
        },
        ...(owner
            ? [
                  {
                      label: "成员已分配可用",
                      value: wallet.data ? totalAllocatedAvailable : undefined,
                      icon: Users,
                      tone: "success" as const,
                      featured: false,
                      badge: `${memberEntries.length} 位成员`,
                      foot: totalPoolAssets > 0 ? `占${kind}总资产 ${sharePercent.format(totalAllocatedAvailable / totalPoolAssets)}` : "尚无成员可用余额",
                  },
              ]
            : []),
        {
            label: owner ? kind + "任务冻结" : "我的任务冻结",
            value: wallet.data ? totalTeamReserved : undefined,
            icon: LockKeyhole,
            tone: totalTeamReserved > 0 ? ("warning" as const) : ("neutral" as const),
            featured: false,
            badge: totalTeamReserved > 0 ? "生成中冻结" : "无在途冻结",
            foot: "任务结算后实扣，失败自动退回",
        },
    ];

    const TransferIcon = form?.action === "withdraw" || form?.action === "reclaim" ? ArrowUpRight : ArrowDownLeft;

    return (
        <TeamManagementPage>
            <h1 className="sr-only">{owner ? kind + "积分" : "我的可用额度"}</h1>

            {wallet.isError ? <Alert type="error" title="额度读取失败" description={wallet.error.message} action={<Button onClick={() => void wallet.refetch()}>重试</Button>} /> : null}

            <section aria-label="积分额度总览" className="team-kpi-grid tabular-nums" data-cols={owner ? "4" : "3"}>
                {kpiCards.map(({ label, value, icon, tone, featured, badge, foot }) => (
                    <article key={label} className="team-kpi-card" data-featured={featured || undefined}>
                        <div className="team-kpi-head">
                            <h2 className="team-kpi-label">
                                <TeamIconTile icon={icon} tone={tone} />
                                {label}
                            </h2>
                            <span className="team-kpi-badge" data-tone={featured ? "brand" : tone === "warning" ? "warning" : tone === "success" ? "success" : undefined}>
                                {badge}
                            </span>
                        </div>
                        <div className="team-kpi-value-row">
                            <strong className="team-kpi-value">{value === undefined ? "—" : teamCredits(value)}</strong>
                            <span className="team-kpi-unit">积分</span>
                        </div>
                        <p className="team-kpi-meta">{foot}</p>
                    </article>
                ))}
            </section>

            {owner && wallet.data ? (
                <section className="team-allocation-banner tabular-nums" aria-label={kind + "积分池结构"}>
                    <div className="team-allocation-header">
                        <div className="team-allocation-title">
                            <Coins className="size-4 text-[color:var(--team-accent)]" aria-hidden="true" />
                            空间积分资产全景 · 合计 {teamCredits(totalPoolAssets)} 积分
                        </div>
                        <div className="team-allocation-legend">
                            <span>
                                <i className="team-dot" data-kind="texts" aria-hidden="true" />
                                公共待分配 <b>{teamCredits(poolAvailable)}</b>
                            </span>
                            <span>
                                <i className="team-dot" data-kind="success" aria-hidden="true" />
                                成员可用 <b>{teamCredits(totalAllocatedAvailable)}</b>
                            </span>
                            <span>
                                <i className="team-dot" data-kind="warning" aria-hidden="true" />
                                在途冻结 <b>{teamCredits(totalTeamReserved)}</b>
                            </span>
                        </div>
                    </div>
                    <div className="team-seg-bar" data-size="lg" aria-hidden="true">
                        {totalPoolAssets > 0 && (
                            <>
                                {poolAvailable > 0 && <span className="team-seg-fill" data-kind="texts" style={{ width: `${(poolAvailable / totalPoolAssets) * 100}%` }} />}
                                {totalAllocatedAvailable > 0 && <span className="team-seg-fill" data-kind="success" style={{ width: `${(totalAllocatedAvailable / totalPoolAssets) * 100}%` }} />}
                                {totalTeamReserved > 0 && <span className="team-seg-fill" data-kind="warning" style={{ width: `${(totalTeamReserved / totalPoolAssets) * 100}%` }} />}
                            </>
                        )}
                    </div>
                </section>
            ) : null}

            {owner ? (
                <TeamTableTabs
                    actions={headerActions}
                    items={[
                        {
                            key: "members",
                            label: (
                                <span className="team-tab-label">
                                    <Users aria-hidden="true" />
                                    成员额度
                                </span>
                            ),
                            children: memberQuotaTable,
                        },
                        {
                            key: "ledger",
                            label: (
                                <span className="team-tab-label">
                                    <ReceiptText aria-hidden="true" />
                                    {kind}资金流水
                                </span>
                            ),
                            children: ledgerTable,
                        },
                    ]}
                />
            ) : (
                ledgerTable
            )}

            <AppModal
                centered
                width={480}
                title={
                    <span className="team-modal-heading">
                        <span className="team-modal-heading-icon">
                            <TransferIcon aria-hidden className="size-5" />
                        </span>
                        <span className="team-modal-heading-text">
                            <strong>{form ? captions[form.action] : "积分划转"}</strong>
                        </span>
                    </span>
                }
                styles={{
                    header: { marginBottom: "var(--space-4)", paddingInlineEnd: "var(--space-8)" },
                    footer: { marginTop: "var(--space-5)", paddingTop: "var(--space-4)", borderTop: "var(--stroke-1) solid var(--user-border, var(--border))" },
                }}
                afterOpenChange={(visible) => {
                    if (!visible) return;
                    if ((form?.action === "allocate" || form?.action === "reclaim") && !form.membershipId) {
                        memberSelectRef.current?.focus();
                    } else {
                        amountInputRef.current?.focus();
                    }
                }}
                open={Boolean(form)}
                onCancel={() => {
                    if (!transfer.isPending) setForm(undefined);
                }}
                onOk={() => transfer.mutate()}
                okText="确认划转"
                confirmLoading={transfer.isPending}
                okButtonProps={{ size: "large", disabled: !canSubmit }}
                cancelButtonProps={{ size: "large", disabled: transfer.isPending }}
            >
                <div className="team-transfer-dialog-body">
                    <div className="team-transfer-route tabular-nums" aria-label="划转账户路径">
                        <div className="team-transfer-endpoint" data-role="source">
                            <span className="team-transfer-endpoint-tag">
                                <RouteFromIcon aria-hidden />
                                转出账户
                            </span>
                            <div className="team-transfer-endpoint-name" title={transferRoute.fromName}>
                                {transferRoute.fromName}
                            </div>
                            <div className="team-transfer-endpoint-balance">{transferRoute.fromMeta}</div>
                        </div>

                        <span className="team-transfer-route-arrow" aria-hidden="true">
                            <ArrowRight />
                        </span>

                        <div className="team-transfer-endpoint" data-role="target">
                            <span className="team-transfer-endpoint-tag">
                                <RouteToIcon aria-hidden />
                                转入目标
                            </span>
                            <div className="team-transfer-endpoint-name" title={transferRoute.toName}>
                                {transferRoute.toName}
                            </div>
                            <div className="team-transfer-endpoint-balance">{transferRoute.toMeta}</div>
                        </div>
                    </div>

                    {form?.action === "allocate" || form?.action === "reclaim" ? (
                        <div className="team-transfer-field">
                            <div className="team-transfer-field-head">
                                <label htmlFor={`${fieldId}-member`} className="team-transfer-label">
                                    {kind}成员
                                </label>
                            </div>
                            <Select
                                ref={memberSelectRef}
                                id={`${fieldId}-member`}
                                ariaLabel={kind + "成员"}
                                className="team-creation-control"
                                classNames={{ popup: { root: "team-creation-location-popup" } }}
                                menuItemSelectedIcon={<Check aria-hidden className="size-4" />}
                                size="large"
                                appearance="field"
                                placeholder="选择要划转的成员"
                                value={form.membershipId}
                                disabled={transfer.isPending}
                                options={members.data?.map((member) => {
                                    const entry = memberEntries.find((item) => item.membershipId === member.id);
                                    const avail = entry?.account.availableMicrocredits ?? 0;
                                    const display = member.displayName || member.username;
                                    return {
                                        value: member.id,
                                        label: `${display} (@${member.username})`,
                                        avail,
                                        display,
                                        username: member.username,
                                    };
                                })}
                                optionRender={(option) => (
                                    <div className="flex items-center justify-between gap-3">
                                        <span className="min-w-0 truncate">
                                            <span className="font-medium">{option.data.display}</span>
                                            <span className="ml-1.5 text-xs text-muted-foreground">@{option.data.username}</span>
                                        </span>
                                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">可用 {teamCredits(option.data.avail)}</span>
                                    </div>
                                )}
                                onChange={(membershipId) => setForm({ ...form, membershipId, idempotencyKey: crypto.randomUUID() })}
                            />
                        </div>
                    ) : null}

                    <div className="team-transfer-field">
                        <div className="team-transfer-field-head">
                            <label htmlFor={`${fieldId}-amount`} className="team-transfer-label">
                                积分数量
                            </label>
                            <span className="team-transfer-hint" data-error={exceedsBalance || undefined}>
                                {exceedsBalance ? `超出可用余额（最多 ${teamCredits(sourceMaxMicro)}）` : parsedAmount !== undefined && sourceMaxMicro !== undefined ? `划转后剩余 ${teamCredits(sourceMaxMicro - parsedAmount)} 积分` : "支持最多 6 位小数"}
                            </span>
                        </div>

                        <div className="team-transfer-amount-box" data-error={exceedsBalance || undefined}>
                            <div className="team-transfer-input-row">
                                <input
                                    ref={amountInputRef}
                                    id={`${fieldId}-amount`}
                                    type="text"
                                    inputMode="decimal"
                                    autoComplete="off"
                                    className="team-transfer-input"
                                    value={amount}
                                    disabled={transfer.isPending}
                                    placeholder="0.00"
                                    aria-invalid={exceedsBalance || undefined}
                                    onChange={(event) => applyAmountText(event.target.value)}
                                    onKeyDown={(event) => {
                                        if (event.key === "Enter" && canSubmit && !transfer.isPending) {
                                            event.preventDefault();
                                            transfer.mutate();
                                        }
                                    }}
                                />
                                <span className="team-transfer-unit">积分</span>
                            </div>

                            <div className="team-preset-pills" role="group" aria-label="快捷填入积分">
                                {PRESET_CREDITS.map((preset) => {
                                    const presetMicro = preset * 1_000_000;
                                    const active = parsedAmount === presetMicro;
                                    const overMax = sourceMaxMicro !== undefined && presetMicro > sourceMaxMicro;
                                    return (
                                        <button key={preset} type="button" className="team-preset-pill" aria-pressed={active} disabled={transfer.isPending || overMax} onClick={() => applyAmountText(String(preset))}>
                                            {preset} 积分
                                        </button>
                                    );
                                })}
                                {sourceMaxMicro !== undefined && sourceMaxMicro > 0 ? (
                                    <button type="button" className="team-preset-pill" data-kind="max" aria-pressed={parsedAmount === sourceMaxMicro} disabled={transfer.isPending} onClick={() => applyAmountText(microToInputString(sourceMaxMicro))}>
                                        全部可用
                                    </button>
                                ) : null}
                            </div>
                        </div>
                    </div>

                    <p className="team-transfer-footnote">
                        <Info aria-hidden />
                        <span>
                            {form?.action === "fund"
                                ? team.parentId
                                    ? `从「${team.parentName}」的公共池划入当前小组，分配给成员后即可使用。`
                                    : "从你的个人可用余额转入公司公共池，分配给成员后即可使用。"
                                : form?.action === "withdraw"
                                  ? team.parentId
                                      ? `小组尚未分配的积分将退回「${team.parentName}」的公共池。`
                                      : "将公司尚未分配的积分转回你的个人钱包，已划拨成员额度不受影响。"
                                  : form?.action === "allocate"
                                    ? "从待分配余额划拨给所选成员，成员个人钱包不会增加。"
                                    : "只回收所选成员尚未使用的可用额度，任务冻结额度保持不变。"}
                        </span>
                    </p>
                </div>
            </AppModal>
        </TeamManagementPage>
    );
}
