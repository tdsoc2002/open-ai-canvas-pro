import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Input } from "antd";
import { Select } from "@/components/ui/base/select";
import { AppModal } from "@/components/ui/product/app-modal";
import { useSpaceCreditOverview } from "@/hooks/use-space-credit-overview";
import { getTeamBudget, listTeamMembers, transferTeamCredits, type TeamSpace } from "@/services/api/teams";
import { formatTransactionCredits } from "@/lib/credit-format";
import { parseTeamCreditAmount, teamKeys } from "@/lib/team-query-keys";

const actions = { fund: "从公司拨入", withdraw: "退回公司", allocate: "分配给成员", reclaim: "回收成员额度" };
type Action = keyof typeof actions;

type BudgetProps = { team: TeamSpace; userId: string };

export function OrganizationBudget({ team, userId }: BudgetProps) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button onClick={() => setOpen(true)}>管理预算</Button>
            {open && <BudgetDialog team={team} userId={userId} close={() => setOpen(false)} />}
        </>
    );
}

function BudgetDialog({ team, userId, close }: BudgetProps & { close: () => void }) {
    const [action, setAction] = useState<Action>("fund");
    const [membershipId, setMember] = useState<string>();
    const [amount, setAmount] = useState("");
    const [key, setKey] = useState(() => crypto.randomUUID());
    const { message } = App.useApp();
    const client = useQueryClient();
    const budget = useQuery({ queryKey: [...teamKeys.space(userId, team.id), "budget"], queryFn: ({ signal }) => getTeamBudget(team.id, signal) });
    const micro = parseTeamCreditAmount(amount);
    const needsMember = action === "allocate" || action === "reclaim";
    const overview = useSpaceCreditOverview();
    const members = useQuery({ queryKey: [...teamKeys.space(userId, team.id), "members", "owner"], queryFn: ({ signal }) => listTeamMembers(team.id, signal), enabled: needsMember });
    const groupBalance = budget.data?.pool.availableMicrocredits;
    const company = overview.data?.spaces.find((space) => space.teamId === team.parentId);
    const selected = budget.data?.members.find((entry) => entry.membershipId === membershipId);
    const otherBalance = needsMember ? selected?.account.availableMicrocredits : company?.poolAvailableMicrocredits;
    const toGroup = action === "fund" || action === "reclaim";
    const source = toGroup ? otherBalance : groupBalance;
    const exceeds = source !== undefined && micro !== undefined && micro > source;
    const ready = budget.isSuccess && (needsMember ? members.isSuccess : overview.isSuccess) && otherBalance !== undefined && micro !== undefined && !exceeds;
    const transfer = useMutation({
        mutationFn: () => transferTeamCredits(team.id, { action, membershipId: needsMember ? membershipId : undefined, amountMicrocredits: micro!, idempotencyKey: key }),
        onSuccess: async () => {
            close();
            await client.invalidateQueries({ queryKey: teamKeys.all(userId) });
            window.dispatchEvent(new CustomEvent("wallet:updated"));
            message.success("预算已更新");
        },
        onError: (err) => void message.error(err.message),
    });
    return (
        <AppModal
            centered
            width={520}
            title={"小组预算 · " + team.name}
            open
            onCancel={() => {
                if (!transfer.isPending) close();
            }}
            onOk={() => {
                if (ready && !transfer.isPending) transfer.mutate();
            }}
            confirmLoading={transfer.isPending}
            okText={actions[action]}
            okButtonProps={{ disabled: !ready }}
        >
            <div className="grid gap-3">
                {budget.isError && <Alert type="error" title={budget.error.message} />}
                {!needsMember && overview.isError && <Alert type="error" title={overview.error.message} />}
                {!needsMember && overview.isSuccess && !company && <Alert type="error" title="未找到所属公司的积分账户" />}
                {needsMember && members.isError && <Alert type="error" title={members.error.message} />}
                <div className="grid gap-2 rounded-[var(--r-lg)] bg-foreground/4 px-3.5 py-3 text-[var(--fs-ui)] tabular-nums inset-ring inset-ring-foreground/8" aria-live="polite">
                    {[
                        { label: needsMember ? "成员可用积分" : "公司可分配积分", balance: otherBalance, sign: toGroup ? -1 : 1 },
                        { label: "小组可分配积分", balance: groupBalance, sign: toGroup ? 1 : -1 },
                    ].map(({ label, balance, sign }) => (
                        <div key={label} className="flex flex-wrap justify-between gap-2">
                            <span className="text-muted-foreground">{label}</span>
                            <span className="font-mono font-medium">
                                {balance === undefined ? "—" : formatTransactionCredits(balance)}
                                {ready && balance !== undefined && <strong> → {formatTransactionCredits(balance + sign * micro)}</strong>}
                            </span>
                        </div>
                    ))}
                </div>
                <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-3">
                    <span className="text-[var(--fs-ui)] whitespace-nowrap text-muted-foreground">划转方向</span>
                    <Select
                        appearance="field"
                        className="w-full"
                        ariaLabel="划转方向"
                        value={action}
                        disabled={transfer.isPending}
                        onChange={(value: Action) => {
                            setAction(value);
                            setMember(undefined);
                            setAmount("");
                            setKey(crypto.randomUUID());
                        }}
                        options={Object.entries(actions).map(([value, label]) => ({ value: value as Action, label }))}
                    />
                </div>
                {needsMember && (
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-3">
                        <span className="text-[var(--fs-ui)] whitespace-nowrap text-muted-foreground">小组成员</span>
                        <Select
                            appearance="field"
                            className="w-full"
                            ariaLabel="小组成员"
                            placeholder="选择成员"
                            value={membershipId}
                            disabled={transfer.isPending}
                            onChange={(id: string) => {
                                setMember(id);
                                setKey(crypto.randomUUID());
                            }}
                            options={budget.data?.members.map((entry) => {
                                const person = members.data?.find((m) => m.id === entry.membershipId);
                                return { value: entry.membershipId, label: (person?.displayName || person?.username || entry.userId) + " · 可用 " + formatTransactionCredits(entry.account.availableMicrocredits) };
                            })}
                        />
                    </div>
                )}
                <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-3">
                    <span className="text-[var(--fs-ui)] whitespace-nowrap text-muted-foreground">积分数量</span>
                    <Input
                        aria-label="积分数量"
                        placeholder="输入积分数量，最多六位小数"
                        value={amount}
                        disabled={transfer.isPending}
                        onChange={(e) => {
                            setAmount(e.target.value);
                            setKey(crypto.randomUUID());
                        }}
                    />
                </div>
                {exceeds && (
                    <div role="alert" className="rounded-[var(--r-md)] bg-destructive/10 px-3 py-2 text-[var(--fs-caption)] text-destructive">
                        划转金额超出可用余额
                    </div>
                )}
            </div>
        </AppModal>
    );
}
