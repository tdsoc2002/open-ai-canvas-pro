import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Input, Popconfirm, Table } from "antd";
import { Building2, Loader2, Mail, Pencil, Plus, Search, ShieldCheck, UserPlus, Users, UsersRound, X } from "@/components/ui/icons";
import { Link, useNavigate, useOutletContext, useSearchParams } from "react-router";
import { TeamCodeButton } from "@/components/layout/team-code-dialog";
import { Select } from "@/components/ui/base/select";
import { OrganizationBudget } from "./organization-budget";
import { openTeamCreation } from "@/components/layout/team-creation-dialog";
import { StatusBadge } from "@/components/ui/base/badges";
import { AppModal } from "@/components/ui/product/app-modal";
import { teamKeys } from "@/lib/team-query-keys";
import {
    canCreateIn,
    teamRoleLabels,
    changeMember,
    renameTeam,
    canManageGroups,
    listSubteams,
    type TeamMember,
    type MemberAction,
    type TeamRole,
    type TeamSpace,
    inviteTeamUser,
    leaveTeam,
    listTeamInvitations,
    listTeamMembers,
    removeTeamMember,
    revokeTeamInvitation,
    searchTeamInviteCandidates,
    type TeamSummary,
} from "@/services/api/teams";
import { useUserStore } from "@/stores/use-user-store";
import { TeamIconTile, TeamManagementPage, TeamMemberAvatar, TeamTableSection, TeamTableTabs } from "./team-management-page";
import "@/components/layout/team-spaces.css";

const invitationStatuses = {
    pending: { label: "等待接受", tone: "warning" },
    accepted: { label: "已接受", tone: "success" },
    rejected: { label: "已拒绝", tone: "error" },
    revoked: { label: "已撤回", tone: "neutral" },
    expired: { label: "已过期", tone: "neutral" },
} as const;

const tablePagination = { className: "px-4", pageSize: 10, hideOnSinglePage: true, showSizeChanger: false };

export function TeamMembersPane() {
    const current = useOutletContext<TeamSummary>();
    const userId = useUserStore((state) => state.user?.id) || "";
    return (
        <TeamManagementPage>
            <TeamRoster current={current} userId={userId} />
        </TeamManagementPage>
    );
}

export function TeamRoster({ current, child, userId }: { current: TeamSummary; child?: TeamSpace; userId: string }) {
    const team = child ?? current;
    const kind = team.parentId ? "小组" : "公司";
    const companyName = current.parentId ? current.parentName : current.name;
    const manager = !!child || current.role !== "member";
    const owner = current.role === "owner";
    const credits = useUserStore((state) => state.features.creditsEnabled);
    const [params] = useSearchParams();
    const companyManager = !child && canManageGroups(current);
    const ungrouped = companyManager && params.get("ungrouped") === "1";
    const [invitee, setInvitee] = useState<TeamMember>();
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const { message } = App.useApp();
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState("");
    const [query, setQuery] = useState("");
    const searchInputRef = useRef<HTMLInputElement>(null);
    useEffect(() => {
        const timer = setTimeout(() => setQuery(search.trim()), 250);
        return () => clearTimeout(timer);
    }, [search]);
    const prefix = teamKeys.space(userId, team.id);
    const members = useQuery({ queryKey: [...prefix, "members", current.role], queryFn: ({ signal }) => listTeamMembers(team.id, signal) });
    const visibleMembers = ungrouped ? members.data?.filter((member) => !member.groups?.length) : members.data;
    const invitations = useQuery({ queryKey: [...prefix, "invitations"], queryFn: ({ signal }) => listTeamInvitations(team.id, signal), enabled: manager });
    const candidates = useQuery({ queryKey: [...prefix, "candidates", query], queryFn: ({ signal }) => searchTeamInviteCandidates(team.id, query, signal), enabled: manager && open && Boolean(query) });
    const action = useMutation({
        mutationFn: async (input: { kind: "invite" | "revoke" | "remove" | "leave"; id?: string }) => {
            if (input.kind === "invite") return inviteTeamUser(team.id, input.id!);
            if (input.kind === "revoke") return revokeTeamInvitation(team.id, input.id!);
            if (input.kind === "remove") return removeTeamMember(team.id, input.id!);
            return leaveTeam(team.id);
        },
        onSuccess: async (_, input) => {
            if (input.kind === "leave") {
                queryClient.removeQueries({ queryKey: prefix });
                navigate("/", { replace: true });
            }
            await queryClient.invalidateQueries({ queryKey: teamKeys.all(userId) });
            message.success(input.kind === "invite" ? "邀请已发送" : "操作成功");
        },
        onError: (error) => message.error(error.message),
    });

    const [draft, setDraft] = useState<string>();
    const rename = useMutation({
        mutationFn: (name: string) => renameTeam(team.id, name),
        onSuccess: async () => {
            setDraft(undefined);
            await queryClient.invalidateQueries({ queryKey: teamKeys.all(userId) });
            message.success("名称已更新");
        },
        onError: (err) => message.error(err.message),
    });
    const pendingInvites = invitations.data?.filter((item) => item.status === "pending").length ?? 0;

    const update = useMutation({
        mutationFn: (input: { id: string; action: MemberAction }) => changeMember(team.id, input.id, input.action),
        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: teamKeys.all(userId) });
            message.success("设置已更新");
        },
        onError: (err) => message.error(err.message),
    });
    const roleButton = (id: string, action: MemberAction, label: string, name: string) => (
        <Popconfirm
            title={label + " · " + name + "？"}
            description={action === "owner" ? "交接后你将成为普通成员，新所有者可管理资金和成员。" : action === "leader" ? "原组长将成为该小组的普通成员。" : undefined}
            onConfirm={() => update.mutate({ id, action })}
        >
            <Button size="small" disabled={update.isPending}>
                {label}
            </Button>
        </Popconfirm>
    );
    const headerActions = (
        <>
            {!child && canCreateIn(current) && (
                <Button icon={<Plus aria-hidden />} onClick={() => openTeamCreation(team.id)}>
                    创建小组
                </Button>
            )}
            {child && owner && credits && <OrganizationBudget team={child} userId={userId} />}
            {!child && (current.role === "member" || current.role === "admin") && (
                <Popconfirm title={"退出" + kind + "？"} description={!team.parentId ? "将同时退出该公司的所有小组，收回公司和各小组的可用额度。" : "小组收回可用额度，保留作品。"} onConfirm={() => action.mutateAsync({ kind: "leave" })}>
                    <Button danger loading={action.isPending}>
                        退出{kind}
                    </Button>
                </Popconfirm>
            )}
            {manager && (
                <>
                    <Button icon={<UserPlus aria-hidden />} onClick={() => setOpen(true)}>
                        按账号邀请
                    </Button>
                    <TeamCodeButton space={team} />
                </>
            )}
        </>
    );

    const membersTable = (
        <TeamTableSection
            borderless={manager}
            loading={members.isPending}
            refreshing={members.isFetching && !members.isPending}
            title={manager ? undefined : kind + "成员"}
            icon={manager ? undefined : Users}
            extra={manager ? undefined : headerActions}
            emptyState={members.isSuccess && !visibleMembers?.length ? { icon: Users, title: ungrouped ? "所有成员都已加入小组" : "暂无成员" } : undefined}
        >
            {companyManager && (
                <div className="flex flex-wrap items-center gap-4 border-b border-border px-5 py-3 text-sm">
                    <Link aria-current={!ungrouped ? "page" : undefined} className="text-muted-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground" to={`/teams/${encodeURIComponent(current.id)}/members`}>
                        全部成员
                    </Link>
                    <Link aria-current={ungrouped ? "page" : undefined} className="text-muted-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground" to="?ungrouped=1">
                        未分组
                    </Link>
                    <Link className="ml-auto font-medium" to={`/teams/${encodeURIComponent(current.id)}/groups`}>
                        小组管理
                    </Link>
                </div>
            )}
            {members.isError ? <Alert className="mx-5 my-4" type="error" title="成员读取失败" description={members.error.message} action={<Button onClick={() => void members.refetch()}>重试</Button>} /> : null}
            <Table
                size="middle"
                rowKey="id"
                key={ungrouped ? "ungrouped" : "all"}
                dataSource={visibleMembers}
                pagination={tablePagination}
                scroll={{ x: manager ? 680 : 400 }}
                locale={{ emptyText: null }}
                columns={[
                    {
                        title: "成员",
                        key: "name",
                        render: (_, member) => {
                            const label = member.displayName || member.username;
                            const isOwnerRow = member.role === "owner" || member.role === "leader";
                            return (
                                <div className="flex items-center gap-3">
                                    <TeamMemberAvatar name={label} seed={member.username || member.userId} owner={isOwnerRow} />
                                    <div className="min-w-0 wrap-anywhere">
                                        <div className="font-medium">{label}</div>
                                        <div className="text-xs text-muted-foreground">@{member.username}</div>
                                        {companyManager && <div className="text-xs text-muted-foreground">{member.groups?.join("、") || "未分组"}</div>}
                                        {companyManager && member.userId !== userId && (
                                            <Button type="link" size="small" className="px-0" onClick={() => setInvitee(member)}>
                                                邀请入组
                                            </Button>
                                        )}
                                    </div>
                                </div>
                            );
                        },
                    },
                    {
                        title: "角色",
                        dataIndex: "role",
                        width: 122,
                        render: (role: TeamRole, member) => (
                            <div className="grid justify-items-start gap-1">
                                <StatusBadge variant="filled" tone={role === "member" ? "neutral" : "warning"} label={teamRoleLabels[role]} />
                                {member.canCreateTeam && <span className="text-xs text-muted-foreground">可创建小组</span>}
                            </div>
                        ),
                    },
                    {
                        title: "操作",
                        key: "actions",
                        align: "right",
                        width: manager ? 340 : 92,
                        render: (_, member) => {
                            if (!manager || member.role === "owner" || member.role === "leader") return "—";
                            const name = member.displayName || member.username;
                            return (
                                <div className="flex flex-wrap justify-end gap-2">
                                    {child && roleButton(member.id, "leader", "设为组长", name)}
                                    {!team.parentId && member.role === "member" && roleButton(member.id, member.canCreateTeam ? "revoke" : "grant", member.canCreateTeam ? "收回建组权限" : "允许建组", name)}
                                    {!team.parentId && owner && roleButton(member.id, member.role === "admin" ? "demote" : "promote", member.role === "admin" ? "撤销管理员" : "设为管理员", name)}
                                    {!child && owner && roleButton(member.id, "owner", "转让所有权", name)}
                                    {member.userId !== userId && (member.role === "member" || owner) && (
                                        <Popconfirm
                                            title={"移除 " + name + "？"}
                                            description={!team.parentId ? "将同时从该公司的所有小组移除该成员，收回可用额度。" : "收回可用额度，已有素材保留。"}
                                            onConfirm={() => action.mutateAsync({ kind: "remove", id: member.id })}
                                        >
                                            <Button danger size="small" disabled={action.isPending}>
                                                移除
                                            </Button>
                                        </Popconfirm>
                                    )}
                                </div>
                            );
                        },
                    },
                ]}
            />
        </TeamTableSection>
    );

    const invitationsTable = (
        <TeamTableSection borderless loading={invitations.isPending} refreshing={invitations.isFetching && !invitations.isPending} emptyState={invitations.isSuccess && invitations.data.length === 0 ? { icon: Mail, title: "暂无邀请记录" } : undefined}>
            {invitations.isError ? <Alert className="mx-5 my-4" type="error" title={invitations.error.message} /> : null}
            <Table
                size="middle"
                rowKey="id"
                dataSource={invitations.data}
                pagination={tablePagination}
                scroll={{ x: 520 }}
                locale={{ emptyText: null }}
                columns={[
                    {
                        title: "被邀请人",
                        dataIndex: "inviteeName",
                        render: (name: string, invitation) => (
                            <div className="flex items-center gap-3">
                                <TeamMemberAvatar name={name || "U"} seed={invitation.inviteeUserId || name} />
                                <span className="font-medium">{name}</span>
                            </div>
                        ),
                    },
                    { title: "状态", dataIndex: "status", width: 112, render: (status: keyof typeof invitationStatuses) => <StatusBadge {...invitationStatuses[status]} /> },
                    { title: "有效期", dataIndex: "expiresAt", width: 168, className: "tabular-nums", render: (value: string) => new Date(value).toLocaleString() },
                    {
                        title: "操作",
                        key: "actions",
                        align: "right",
                        width: 104,
                        render: (_, invitation) =>
                            invitation.status === "pending" ? (
                                <Button size="small" disabled={action.isPending} onClick={() => action.mutate({ kind: "revoke", id: invitation.id })}>
                                    撤回
                                </Button>
                            ) : null,
                    },
                ]}
            />
        </TeamTableSection>
    );

    return (
        <>
            <h1 className="sr-only">成员与邀请</h1>
            {invitee && <GroupInvitation company={current} userId={userId} member={invitee} close={() => setInvitee(undefined)} />}
            {draft !== undefined && (
                <AppModal
                    open
                    title={kind + "设置"}
                    okText="保存"
                    onCancel={() => {
                        if (!rename.isPending) setDraft(undefined);
                    }}
                    onOk={() => rename.mutate(draft.trim())}
                    confirmLoading={rename.isPending}
                    okButtonProps={{ disabled: !draft.trim() || draft.trim() === team.name }}
                >
                    <Input aria-label={kind + "名称"} maxLength={80} value={draft} onChange={(e) => setDraft(e.target.value)} />
                </AppModal>
            )}

            <section aria-label={kind + "概览"} className="team-kpi-grid tabular-nums" data-cols="3">
                <article className="team-kpi-card" data-featured="true">
                    <div className="team-kpi-head">
                        <h2 className="team-kpi-label">
                            <TeamIconTile icon={Users} tone="brand" />
                            {kind}成员
                        </h2>
                        <span className="team-kpi-badge" data-tone="brand">
                            活跃协作
                        </span>
                    </div>
                    <div className="team-kpi-value-row">
                        <strong className="team-kpi-value">{members.data ? members.data.length : "—"}</strong>
                        <span className="team-kpi-unit">位成员</span>
                    </div>
                    <p className="team-kpi-meta">{child ? "加入小组后才能查看组内画布和素材" : "共享当前空间的画布与素材库"}</p>
                </article>

                <article className="team-kpi-card">
                    <div className="team-kpi-head">
                        <h2 className="team-kpi-label">
                            <TeamIconTile icon={Building2} tone="info" />
                            {team.parentId ? "所属公司" : "公司名称"}
                        </h2>
                        <span className="team-kpi-badge">{child ? "公司管理" : teamRoleLabels[current.role]}</span>
                    </div>
                    <div className="team-kpi-value-row">
                        <strong className="team-kpi-value truncate" title={companyName}>
                            {companyName}
                        </strong>
                    </div>
                    <div className="team-kpi-meta flex items-center gap-1">
                        {manager ? (
                            <Button type="link" size="small" icon={<Pencil className="size-3" />} onClick={() => setDraft(team.name)} aria-label={"修改名称 · " + team.name}>
                                <span className="max-w-40 truncate">{team.parentId ? team.name : "修改公司名称"}</span>
                            </Button>
                        ) : team.parentId ? (
                            team.name
                        ) : (
                            "公司空间"
                        )}
                    </div>
                </article>

                {manager ? (
                    <article className="team-kpi-card">
                        <div className="team-kpi-head">
                            <h2 className="team-kpi-label">
                                <TeamIconTile icon={Mail} tone={pendingInvites > 0 ? "warning" : "success"} />
                                待接受邀请
                            </h2>
                            <span className="team-kpi-badge" data-tone={pendingInvites > 0 ? "warning" : "success"}>
                                {pendingInvites > 0 ? "等待响应" : "全部处理"}
                            </span>
                        </div>
                        <div className="team-kpi-value-row">
                            <strong className="team-kpi-value">{invitations.data ? pendingInvites : "—"}</strong>
                            <span className="team-kpi-unit">封待确认</span>
                        </div>
                        <p className="team-kpi-meta">累计发送 {invitations.data?.length ?? 0} 条成员邀请记录</p>
                    </article>
                ) : (
                    <article className="team-kpi-card">
                        <div className="team-kpi-head">
                            <h2 className="team-kpi-label">
                                <TeamIconTile icon={ShieldCheck} tone="success" />
                                我的权限
                            </h2>
                            <span className="team-kpi-badge" data-tone="success">
                                已授权
                            </span>
                        </div>
                        <div className="team-kpi-value-row">
                            <strong className="team-kpi-value">协作成员</strong>
                        </div>
                        <p className="team-kpi-meta">可使用获配额度创作并查看个人消费明细</p>
                    </article>
                )}
            </section>

            {manager ? (
                <TeamTableTabs
                    actions={headerActions}
                    items={[
                        {
                            key: "members",
                            label: (
                                <span className="team-tab-label">
                                    <Users aria-hidden="true" />
                                    {kind}成员
                                </span>
                            ),
                            children: membersTable,
                        },
                        {
                            key: "invitations",
                            label: (
                                <span className="team-tab-label">
                                    <Mail aria-hidden="true" />
                                    邀请记录
                                </span>
                            ),
                            children: invitationsTable,
                        },
                    ]}
                />
            ) : (
                membersTable
            )}

            <AppModal
                centered
                title={
                    <span className="team-modal-heading pr-8">
                        <span className="team-modal-heading-icon">
                            <UserPlus aria-hidden className="size-5" />
                        </span>
                        <span className="team-modal-heading-text">
                            <strong>{team.parentId ? "邀请公司成员加入小组" : "邀请用户加入公司"}</strong>
                            <small className="break-all">
                                {team.parentId ? companyName + " / " : ""}
                                {team.name}
                            </small>
                        </span>
                    </span>
                }
                open={open}
                onCancel={() => setOpen(false)}
                afterOpenChange={(visible) => {
                    if (visible) searchInputRef.current?.focus();
                }}
                afterClose={() => {
                    setSearch("");
                    setQuery("");
                }}
                width={480}
                footer={null}
            >
                <div className="team-invite-dialog">
                    <div className="team-invite-search">
                        <Search className="team-invite-search-icon" aria-hidden />
                        <input
                            ref={searchInputRef}
                            type="text"
                            autoComplete="off"
                            spellCheck={false}
                            className="team-invite-search-input"
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.key === "Escape" && search && !event.nativeEvent.isComposing) {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    setSearch("");
                                    setQuery("");
                                }
                            }}
                            placeholder={team.parentId ? "输入公司成员账号或显示名称…" : "输入账号或显示名称搜索…"}
                            aria-label="查找平台用户"
                        />
                        {query && candidates.isFetching ? <Loader2 className="team-invite-search-spinner" aria-hidden /> : null}
                        {search ? (
                            <button
                                type="button"
                                className="team-invite-search-clear"
                                aria-label="清空搜索"
                                onClick={() => {
                                    setSearch("");
                                    setQuery("");
                                    searchInputRef.current?.focus();
                                }}
                            >
                                <X aria-hidden />
                            </button>
                        ) : null}
                    </div>

                    {candidates.isError ? <Alert type="error" showIcon title={candidates.error.message} /> : null}

                    {candidates.isError && !candidates.data ? null : (
                        <div className="team-invite-stage">
                            {!query ? (
                                <div className="team-invite-placeholder">
                                    <span className="team-invite-badge" aria-hidden="true">
                                        <UsersRound />
                                    </span>
                                    <strong className="team-invite-placeholder-title">检索可邀请成员</strong>
                                </div>
                            ) : candidates.isFetching && !candidates.data ? (
                                <div className="team-invite-list" role="status" aria-label="正在搜索匹配用户">
                                    {[0, 1, 2].map((row) => (
                                        <div key={row} className="team-invite-row" aria-hidden="true">
                                            <div className="team-invite-person">
                                                <i className="team-shimmer size-9 shrink-0" data-box="true" />
                                                <div className="grid gap-1.5">
                                                    <i className="team-shimmer h-3.5" style={{ width: `${88 + row * 18}px` }} />
                                                    <i className="team-shimmer h-2.5 w-16" />
                                                </div>
                                            </div>
                                            <i className="team-shimmer h-7 w-16 shrink-0" data-box="true" />
                                        </div>
                                    ))}
                                </div>
                            ) : candidates.data && candidates.data.length === 0 ? (
                                <div className="team-invite-placeholder" data-tone="muted">
                                    <span className="team-invite-badge" aria-hidden="true">
                                        <Search />
                                    </span>
                                    <strong className="team-invite-placeholder-title">未找到可匹配的用户</strong>
                                </div>
                            ) : candidates.data && candidates.data.length > 0 ? (
                                <>
                                    <div className="team-invite-meta tabular-nums">
                                        <span>匹配到 {candidates.data.length} 位用户</span>
                                        {candidates.isFetching ? <span>更新中…</span> : null}
                                    </div>
                                    <div className="team-invite-list">
                                        {candidates.data.map((candidate) => {
                                            const label = candidate.displayName || candidate.username;
                                            const inviting = action.isPending && action.variables?.kind === "invite" && action.variables?.id === candidate.id;
                                            return (
                                                <div key={candidate.id} className="team-invite-row">
                                                    <div className="team-invite-person">
                                                        <TeamMemberAvatar name={label} seed={candidate.username || candidate.id} />
                                                        <div className="team-invite-person-text">
                                                            <strong>{label}</strong>
                                                            <span>@{candidate.username}</span>
                                                        </div>
                                                    </div>
                                                    {candidate.status === "available" ? (
                                                        <Button size="small" type="primary" loading={inviting} disabled={action.isPending} onClick={() => action.mutate({ kind: "invite", id: candidate.id })}>
                                                            发送邀请
                                                        </Button>
                                                    ) : (
                                                        <StatusBadge tone={candidate.status === "member" ? "success" : "warning"} label={candidate.status === "member" ? "已加入" : "待接受"} />
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </>
                            ) : null}
                        </div>
                    )}
                </div>
            </AppModal>
        </>
    );
}

function GroupInvitation({ company, userId, member, close }: { company: TeamSummary; userId: string; member: TeamMember; close: () => void }) {
    const [groupId, setGroupId] = useState<string>();
    const client = useQueryClient();
    const { message } = App.useApp();
    const credits = useUserStore((state) => state.features.creditsEnabled);
    const groups = useQuery({ queryKey: teamKeys.groups(userId, company.id, company.role, credits), queryFn: ({ signal }) => listSubteams(company.id, signal) });
    const available = groups.data?.filter((group) => !member.groupIds?.includes(group.id));
    const selected = available?.find((group) => group.id === groupId);
    const invite = useMutation({
        mutationFn: (id: string) => inviteTeamUser(id, member.userId),
        onSuccess: (_, id) => {
            void client.invalidateQueries({ queryKey: teamKeys.space(userId, id) });
            message.success("已发送入组邀请");
            close();
        },
    });
    return (
        <AppModal
            open
            title="邀请入组"
            onCancel={() => {
                if (!invite.isPending) close();
            }}
            onOk={() => {
                if (selected) invite.mutate(selected.id);
            }}
            okText="发送邀请"
            confirmLoading={invite.isPending}
            okButtonProps={{ disabled: !selected || !groups.isSuccess }}
        >
            <div className="grid gap-3">
                <p className="break-all">
                    {member.displayName || member.username}（@{member.username}）接受邀请后将加入所选小组。
                </p>
                {groups.isError ? (
                    <Alert type="error" title={groups.error.message} action={<Button onClick={() => void groups.refetch()}>重试</Button>} />
                ) : available?.length === 0 ? (
                    <p>{groups.data?.length ? "该成员已加入公司全部小组。" : "该公司还没有小组，请先创建小组。"}</p>
                ) : (
                    <Select
                        aria-label="选择小组"
                        placeholder="选择小组"
                        value={groupId}
                        loading={groups.isPending}
                        disabled={invite.isPending}
                        onChange={(id: string) => {
                            setGroupId(id);
                            invite.reset();
                        }}
                        options={available?.map((group) => ({ value: group.id, label: group.leaderName ? group.name + " · " + group.leaderName : group.name }))}
                    />
                )}
                {invite.isError && <Alert type="error" title={invite.error.message} />}
            </div>
        </AppModal>
    );
}
