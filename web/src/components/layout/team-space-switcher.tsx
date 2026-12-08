import { useQuery } from "@tanstack/react-query";
import { Popover } from "antd";
import { useId, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { ArrowLeftRight, Check, Sparkles } from "@/components/ui/icons";
import { teamIdFromPath, teamKeys } from "@/lib/team-query-keys";
import { TEAMS_PAGE_TITLE } from "@/lib/workspace-page-title";
import { listTeams } from "@/services/api/teams";
import type { LocalUser } from "@/stores/use-user-store";
import "./team-spaces.css";

function SpaceInitial({ name }: { name: string }) {
    const [initial] = name;
    return (
        <span className="workspace-space-initial" aria-hidden>
            {initial?.toLocaleUpperCase()}
        </span>
    );
}

export function TeamSpaceSwitcher({ user, collapsed, mobile, onNavigate }: { user: Pick<LocalUser, "id" | "displayName" | "username">; collapsed: boolean; mobile: boolean; onNavigate: () => void }) {
    const [open, setOpen] = useState(false);
    const menuId = useId();
    const triggerRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLElement>(null);
    const { pathname } = useLocation();
    const teamId = teamIdFromPath(pathname);
    const personalName = user.displayName.trim() || user.username;
    const teams = useQuery({ queryKey: teamKeys.list(user.id), queryFn: ({ signal }) => listTeams(signal), enabled: open || Boolean(teamId), staleTime: 15_000 });
    const team = teams.data?.find((space) => space.id === teamId);
    const label = teamId ? (team?.name ?? TEAMS_PAGE_TITLE) : "个人空间";
    const close = () => {
        setOpen(false);
        triggerRef.current?.focus();
    };
    const select = () => {
        close();
        onNavigate();
    };
    const spaceLink = (to: string, name: string, detail: string, current: boolean) => (
        <Link to={to} className="workspace-space-menu-row" aria-current={current ? "location" : undefined} onClick={select}>
            <SpaceInitial name={name} />
            <span className="workspace-space-menu-name">
                <strong title={name}>{name}</strong>
                <small title={detail}>{detail}</small>
            </span>
            {current ? <Check aria-hidden /> : null}
        </Link>
    );

    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            afterOpenChange={(visible) => {
                if (visible) {
                    const menu = menuRef.current;
                    (menu?.querySelector<HTMLElement>('[aria-current="location"]') ?? menu?.querySelector("a"))?.focus();
                }
            }}
            trigger="click"
            placement={mobile ? "bottomLeft" : "rightTop"}
            arrow={false}
            destroyOnHidden
            styles={{ root: { zIndex: "var(--z-popover)" }, container: { padding: 0, borderRadius: "var(--r-lg)", background: "var(--user-surface-raised, var(--popover))", boxShadow: "var(--shadow-xl)" } }}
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
                    <div>
                        <h2 className="workspace-space-menu-heading">个人空间</h2>
                        {spaceLink("/", personalName, "仅自己可见", !teamId)}
                    </div>
                    <div>
                        <div className="workspace-space-menu-section">
                            <h2 className="workspace-space-menu-heading">{TEAMS_PAGE_TITLE}</h2>
                            {teams.data?.length ? (
                                <Link to="/teams" onClick={select} className="workspace-space-menu-manage" aria-label="管理团队空间">
                                    管理
                                </Link>
                            ) : null}
                        </div>
                        {teams.isError ? (
                            <p className="workspace-space-menu-status" role="status">
                                团队列表读取失败
                                <button type="button" onClick={() => void teams.refetch()}>
                                    重试
                                </button>
                            </p>
                        ) : teams.isPending ? (
                            <p className="workspace-space-menu-status" role="status">
                                正在读取团队…
                            </p>
                        ) : teams.data?.length ? (
                            <ul className="workspace-space-menu-teams">
                                {teams.data.map((space) => {
                                    const detail = space.parentName ? `${space.parentName} · 小组` : space.role === "owner" ? "所有者" : "成员";
                                    return <li key={space.id}>{spaceLink(`/teams/${encodeURIComponent(space.id)}`, space.name, detail, space.id === teamId)}</li>;
                                })}
                            </ul>
                        ) : null}
                        <Link to="/teams?create=1" onClick={select} className="workspace-space-menu-create">
                            创建团队
                            <Sparkles aria-hidden />
                        </Link>
                    </div>
                </section>
            }
        >
            <button
                ref={triggerRef}
                type="button"
                className="app-workspace-space-switcher"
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
                <SpaceInitial name={teamId ? label : personalName} />
                {!collapsed ? (
                    <>
                        <span className="truncate">{label}</span>
                        <ArrowLeftRight aria-hidden />
                    </>
                ) : null}
            </button>
        </Popover>
    );
}
