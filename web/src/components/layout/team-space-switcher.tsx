import type { UseQueryResult } from "@tanstack/react-query";
import { Popover } from "antd";
import { useId, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { ArrowLeftRight, Building2, Check, ChevronDown, ChevronRight, Plus, Search, UserPlus, UserRound, UsersRound } from "@/components/ui/icons";
import { teamIdFromPath } from "@/lib/team-query-keys";
import { teamRoleLabels, canCreateIn, type TeamSummary } from "@/services/api/teams";
import type { LocalUser } from "@/stores/use-user-store";
import { openTeamCreation } from "./team-creation-dialog";
import { openTeamJoin } from "./team-code-dialog";
import { openSpaceDirectory } from "./team-space-directory";
import "./team-spaces.css";

function SpaceBadge({ name, kind }: { name: string; kind: "personal" | "team" | "group" }) {
    const [initial] = name.trim();
    return (
        <span className="workspace-space-initial" data-kind={kind} aria-hidden>
            {initial ? initial.toLocaleUpperCase() : kind === "personal" ? <UserRound className="size-3.5" /> : kind === "group" ? <UsersRound className="size-3.5" /> : <Building2 className="size-3.5" />}
        </span>
    );
}

function groupHierarchicalTeams(list: TeamSummary[]) {
    const children = new Map<string, TeamSummary[]>();
    const roots: TeamSummary[] = [];
    for (const item of list) {
        if (item.parentId) {
            const bucket = children.get(item.parentId) || [];
            bucket.push(item);
            children.set(item.parentId, bucket);
        } else {
            roots.push(item);
        }
    }
    return roots.map((root) => ({ root, children: children.get(root.id) || [] }));
}

export function TeamSpaceSwitcher({ user, teams, collapsed, mobile, onNavigate }: { teams: UseQueryResult<TeamSummary[]>; user: Pick<LocalUser, "id" | "displayName" | "username">; collapsed: boolean; mobile: boolean; onNavigate: () => void }) {
    const [open, setOpen] = useState(false);
    const menuId = useId();
    const triggerRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLElement>(null);
    const { pathname } = useLocation();
    const teamId = teamIdFromPath(pathname);
    const personalName = user.displayName.trim() || user.username;
    const teamGroups = useMemo(() => (teams.data ? groupHierarchicalTeams(teams.data) : []), [teams.data]);
    const [expandedCompany, setExpandedCompany] = useState<string>();
    const team = teams.data?.find((space) => space.id === teamId);
    const currentCompany = team?.parentId || team?.id || teamGroups[0]?.root.id;
    const label = teamId ? (team?.name ?? "协作空间") : "个人空间";
    const triggerType = team?.parentName || "公司";
    const triggerSub = team ? `${triggerType} · ${teamRoleLabels[team.role]}` : teamId ? "" : "独立个人工作台";
    const triggerKind: "personal" | "team" | "group" = !teamId ? "personal" : team?.parentId ? "group" : "team";

    const close = () => {
        setOpen(false);
        triggerRef.current?.focus();
    };
    const select = () => {
        close();
        onNavigate();
    };
    const spaceLink = (to: string, name: string, current: boolean, kind: "personal" | "team" | "group", role?: TeamSummary["role"]) => (
        <Link to={to} className="workspace-space-menu-row" data-nested={kind === "group" || undefined} aria-current={current ? "location" : undefined} onClick={select}>
            <SpaceBadge name={name} kind={kind} />
            <span className="workspace-space-menu-name" title={name}>
                <strong>{name}</strong>
            </span>
            {role && <span className="shrink-0 text-xs text-muted-foreground">{teamRoleLabels[role]}</span>}
            {current ? <Check className="workspace-space-menu-check" aria-hidden /> : null}
        </Link>
    );

    return (
        <Popover
            open={open}
            onOpenChange={(visible) => {
                if (visible) setExpandedCompany(undefined);
                setOpen(visible);
            }}
            afterOpenChange={(visible) => {
                if (visible) {
                    const menu = menuRef.current;
                    (menu?.querySelector<HTMLElement>('[aria-current="location"]') ?? menu?.querySelector("a"))?.focus();
                }
            }}
            trigger="click"
            placement={mobile ? "bottomLeft" : "rightTop"}
            align={mobile ? undefined : { offset: [14, 0] }}
            arrow={false}
            destroyOnHidden
            styles={{
                root: { zIndex: "var(--z-popover)" },
                container: {
                    padding: 0,
                    borderRadius: "var(--r-lg)",
                    border: "var(--stroke-1) solid var(--user-border, var(--border))",
                    background: "var(--user-surface-raised, var(--popover))",
                    boxShadow: "var(--elevation-overlay)",
                },
            }}
            content={
                <section
                    ref={menuRef}
                    id={menuId}
                    role="dialog"
                    aria-label="切换空间"
                    className="workspace-space-menu"
                    onKeyDown={(event) => {
                        if (event.key !== "Escape") return;
                        event.stopPropagation();
                        close();
                    }}
                >
                    <div className="workspace-space-menu-section">
                        <h2 className="workspace-space-menu-heading">个人工作台</h2>
                        {spaceLink("/", personalName, !teamId, "personal")}
                    </div>
                    <div className="workspace-space-menu-divider" role="separator" />
                    <div className="workspace-space-menu-section">
                        <div className="workspace-space-menu-heading-row">
                            <h2 className="workspace-space-menu-heading flex items-center gap-2">
                                我的公司
                                {teamGroups.length > 0 && <span className="workspace-space-menu-count">{teamGroups.length}</span>}
                            </h2>
                            <button
                                type="button"
                                className="flex items-center gap-1 rounded-md p-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                                aria-label="搜索空间目录"
                                onClick={() => {
                                    select();
                                    openSpaceDirectory();
                                }}
                            >
                                <Search aria-hidden /> 搜索
                            </button>
                        </div>
                        {teams.isError ? (
                            <p className="workspace-space-menu-status" role="status">
                                公司列表读取失败
                                <button type="button" onClick={() => void teams.refetch()}>
                                    重试
                                </button>
                            </p>
                        ) : teams.isPending ? (
                            <p className="workspace-space-menu-status" role="status">
                                正在读取公司…
                            </p>
                        ) : teamGroups.length ? (
                            <ul className="workspace-space-menu-teams">
                                {teamGroups.map(({ root, children }) => {
                                    const canCreate = canCreateIn(root);
                                    const hasItems = children.length > 0 || canCreate;
                                    const expanded = hasItems && (expandedCompany ?? currentCompany) === root.id;
                                    return (
                                        <li key={root.id} className="workspace-space-tree-group">
                                            <div className="workspace-company-row">
                                                {spaceLink(`/teams/${encodeURIComponent(root.id)}`, root.name, root.id === teamId, "team", root.role)}
                                                {hasItems && (
                                                    <button
                                                        type="button"
                                                        aria-expanded={expanded}
                                                        aria-label={`${expanded ? "收起" : "展开"}「${root.name}」的小组`}
                                                        title={children.length ? `已加入 ${children.length} 个小组` : "展开创建小组"}
                                                        onClick={() => setExpandedCompany(expanded ? "" : root.id)}
                                                    >
                                                        {children.length > 0 && <span>{children.length} 组</span>}
                                                        {expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                                                    </button>
                                                )}
                                            </div>
                                            {expanded ? (
                                                <ul className="workspace-space-children">
                                                    {children.map((child) => (
                                                        <li key={child.id}>{spaceLink(`/teams/${encodeURIComponent(child.id)}`, child.name, child.id === teamId, "group", child.role)}</li>
                                                    ))}
                                                    {canCreate && (
                                                        <li>
                                                            <button
                                                                type="button"
                                                                className="workspace-space-menu-row w-full"
                                                                data-nested="true"
                                                                aria-label={`在「${root.name}」创建小组`}
                                                                onClick={() => {
                                                                    select();
                                                                    openTeamCreation(root.id);
                                                                }}
                                                            >
                                                                <span className="grid size-5 place-items-center">
                                                                    <Plus aria-hidden />
                                                                </span>
                                                                创建小组
                                                            </button>
                                                        </li>
                                                    )}
                                                </ul>
                                            ) : null}
                                        </li>
                                    );
                                })}
                            </ul>
                        ) : (
                            <p className="workspace-space-menu-empty">暂未加入公司</p>
                        )}
                    </div>
                    <footer className="workspace-space-menu-footer">
                        <button
                            type="button"
                            className="workspace-space-menu-action"
                            onClick={() => {
                                select();
                                openTeamCreation();
                            }}
                        >
                            <Building2 aria-hidden />
                            创建公司
                        </button>
                        <button
                            type="button"
                            className="workspace-space-menu-action"
                            onClick={() => {
                                select();
                                openTeamJoin();
                            }}
                        >
                            <UserPlus aria-hidden />
                            加入公司或小组
                        </button>
                    </footer>
                </section>
            }
        >
            <button
                ref={triggerRef}
                type="button"
                className="app-workspace-space-switcher"
                data-team={Boolean(teamId) || undefined}
                aria-label={`切换空间：${label}`}
                aria-expanded={open}
                aria-haspopup="dialog"
                aria-controls={open ? menuId : undefined}
                title={team?.parentName ? `${team.parentName} / ${label}` : label}
                onKeyDown={(event) => {
                    if (!open || event.key !== "Escape") return;
                    event.stopPropagation();
                    close();
                }}
            >
                <SpaceBadge name={teamId ? label : personalName} kind={triggerKind} />
                {!collapsed ? (
                    <>
                        <span className="app-workspace-space-switcher-text">
                            <strong className="truncate">{label}</strong>
                            <small className="truncate">{triggerSub}</small>
                        </span>
                        <ArrowLeftRight aria-hidden />
                    </>
                ) : null}
            </button>
        </Popover>
    );
}
