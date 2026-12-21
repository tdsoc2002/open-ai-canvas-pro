import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Input, Table } from "antd";
import { Link, Navigate, useOutletContext, useParams } from "react-router";
import { openTeamCreation } from "@/components/layout/team-creation-dialog";
import { ArrowLeft, Building2, Network, Plus, Search, Users } from "@/components/ui/icons";
import { formatTransactionCredits } from "@/lib/credit-format";
import { teamKeys } from "@/lib/team-query-keys";
import { canManageGroups, listSubteams, listTeamMembers, type CompanyGroup, type TeamSummary } from "@/services/api/teams";
import { useUserStore } from "@/stores/use-user-store";
import { TeamRoster } from "./members";
import { OrganizationBudget } from "./organization-budget";
import { TeamIconTile, TeamManagementPage, TeamMemberAvatar, TeamTableSection, TeamTableSkeleton } from "./team-management-page";

export default function CompanyGroupsPage() {
    const company = useOutletContext<TeamSummary>();
    const { groupId } = useParams();
    const userId = useUserStore((state) => state.user?.id);
    const credits = useUserStore((state) => state.features.creditsEnabled);
    const canManage = canManageGroups(company);
    const root = `/teams/${encodeURIComponent(company.id)}`;
    const groups = useQuery({
        queryKey: teamKeys.groups(userId ?? "", company.id, company.role, credits),
        queryFn: ({ signal }) => listSubteams(company.id, signal),
        enabled: Boolean(userId) && canManage,
    });
    if (!userId) return null;
    if (!canManage) return <Navigate to={root + "/members"} replace />;
    const selected = groups.data?.find((group) => group.id === groupId);

    return (
        <TeamManagementPage>
            {groupId && (
                <div className="flex flex-wrap items-center gap-3">
                    <Link className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground" to={root + "/groups"}>
                        <ArrowLeft className="size-4" aria-hidden /> 小组管理
                    </Link>
                    {selected && <strong className="break-all text-base">{selected.name}</strong>}
                </div>
            )}
            {groups.isError ? (
                <Alert type="error" title="读取小组失败" description={groups.error.message} action={<Button onClick={() => void groups.refetch()}>重试</Button>} />
            ) : groups.isPending ? (
                <TeamTableSkeleton />
            ) : groupId ? (
                selected ? (
                    <TeamRoster key={selected.id} current={company} child={selected} userId={userId} />
                ) : (
                    <Alert type="warning" title="该小组不存在或不属于当前公司" />
                )
            ) : (
                <GroupList company={company} groups={groups.data} root={root} userId={userId} showBudget={company.role === "owner" && credits} />
            )}
        </TeamManagementPage>
    );
}

function GroupList({ company, groups, root, userId, showBudget }: { company: TeamSummary; groups: CompanyGroup[]; root: string; userId: string; showBudget: boolean }) {
    const [search, setSearch] = useState("");
    const members = useQuery({
        queryKey: [...teamKeys.space(userId, company.id), "members", company.role],
        queryFn: ({ signal }) => listTeamMembers(company.id, signal),
    });
    const needle = search.trim().toLocaleLowerCase();
    const visible = groups.filter((group) => `${group.name} ${group.leaderName}`.toLocaleLowerCase().includes(needle));
    const ungrouped = members.data?.filter((member) => !member.groups?.length).length;

    return (
        <>
            <header className="flex flex-wrap items-center justify-between gap-4 py-2">
                <div className="flex min-w-0 items-center gap-3">
                    <TeamIconTile icon={Building2} tone="brand" size="lg" />
                    <div className="min-w-0">
                        <h1 className="break-all text-lg font-semibold">{company.name}</h1>
                        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground tabular-nums">
                            <span>{groups.length} 个小组</span>
                            {members.isSuccess && (
                                <>
                                    <Link className="hover:text-foreground hover:underline" to={root + "/members"}>
                                        {members.data.length} 位成员
                                    </Link>
                                    <Link className="hover:text-foreground hover:underline" to={root + "/members?ungrouped=1"}>
                                        {ungrouped} 人未分组
                                    </Link>
                                </>
                            )}
                        </div>
                    </div>
                </div>
                <div className="workspace-toolbar flex flex-wrap items-center gap-2">
                    <Link to={root + "/members"} className="inline-flex items-center gap-1 px-2 text-sm">
                        <Users className="size-4" aria-hidden />
                        公司成员
                    </Link>
                    <Button type="primary" icon={<Plus aria-hidden />} onClick={() => openTeamCreation(company.id)}>
                        创建小组
                    </Button>
                </div>
            </header>
            {members.isError && <Alert type="error" title="读取公司成员失败" description={members.error.message} action={<Button onClick={() => void members.refetch()}>重试</Button>} />}
            <TeamTableSection
                title="全部小组"
                icon={Network}
                extra={<Input className="max-w-60" aria-label="搜索小组或组长" placeholder="搜索小组或组长" prefix={<Search className="size-4 text-muted-foreground" aria-hidden />} allowClear value={search} onChange={(e) => setSearch(e.target.value)} />}
                emptyState={!visible.length ? { icon: Network, title: groups.length ? "没有匹配的小组或组长" : "暂无小组，点击「创建小组」开始分组" } : undefined}
            >
                <Table<CompanyGroup> size="middle" rowKey="id" dataSource={visible} locale={{ emptyText: null }} scroll={{ x: showBudget ? 730 : 530 }} pagination={{ className: "px-4", pageSize: 12, hideOnSinglePage: true, showSizeChanger: false }}>
                    <Table.Column<CompanyGroup>
                        title="小组名称"
                        dataIndex="name"
                        render={(name: string, group) => (
                            <Link className="flex min-w-0 items-center gap-3 font-medium hover:underline" to={root + "/groups/" + encodeURIComponent(group.id)}>
                                <TeamMemberAvatar name={name} seed={group.id} />
                                <span className="break-all">{name}</span>
                            </Link>
                        )}
                    />
                    <Table.Column<CompanyGroup> title="组长" dataIndex="leaderName" render={(name: string) => <span className="break-all">{name || "未设置组长"}</span>} />
                    <Table.Column<CompanyGroup> title="成员人数" dataIndex="memberCount" width={118} align="right" sorter={(a, b) => a.memberCount - b.memberCount} />
                    {showBudget && (
                        <Table.Column<CompanyGroup>
                            title="可分配积分"
                            width={148}
                            align="right"
                            dataIndex="poolAvailableMicrocredits"
                            render={(amount?: number) => <span className="tabular-nums">{amount === undefined ? "无法读取" : formatTransactionCredits(amount)}</span>}
                        />
                    )}
                    <Table.Column<CompanyGroup>
                        title="操作"
                        key="actions"
                        align="right"
                        width={showBudget ? 210 : 112}
                        render={(_, group) => (
                            <div className="flex items-center justify-end gap-3">
                                <Link to={root + "/groups/" + encodeURIComponent(group.id)} className="font-medium hover:underline">
                                    管理成员
                                </Link>
                                {showBudget && <OrganizationBudget team={group} userId={userId} />}
                            </div>
                        )}
                    />
                </Table>
            </TeamTableSection>
        </>
    );
}
