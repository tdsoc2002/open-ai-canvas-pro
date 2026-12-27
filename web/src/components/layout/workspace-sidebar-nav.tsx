import { Popover } from "antd";
import { skipToken, useQuery } from "@tanstack/react-query";
import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import { AuthLoginLink } from "@/components/auth/auth-login-link";
import { UserGroupAvatarRing, UserGroupBadge } from "@/components/layout/user-group-badge";
import { aceternityMotion } from "@/lib/aceternity-motion";
import { useThemePack } from "@/themes/use-theme-pack";
import { TeamSpaceSwitcher } from "./team-space-switcher";
import { WorkspaceAccountCard } from "./workspace-account-card";
import { UserAvatar } from "./user-avatar";
import { Kbd } from "@/components/ui/base/kbd";
import { AntTooltip } from "@/components/ui/base/tooltip/ant-tooltip";
import { navigationTools, type NavigationToolSlug } from "@/constant/navigation-tools";
import { useWorkspaceLogout } from "@/hooks/use-workspace-logout";
import { cn } from "@/lib/utils";
import { preloadWorkspaceRoute } from "@/lib/workspace-route-modules";
import { useSkillLibraryAccess } from "@/lib/skill-access";
import { useUserStore } from "@/stores/use-user-store";
import { taskHistoryUnreadKey, useTaskHistoryUnreadStore } from "@/stores/use-task-history-unread-store";
import { WorkspaceSidebarCheckin } from "./workspace-sidebar-checkin";
import { openWorkspaceWallet } from "@/lib/workspace-wallet";
import { BarChart3, ChevronRight, ChevronsUpDown, CircleUserRound, Film, History as HistoryIcon, Image as ImageIcon, ReceiptText, Network, Users, Wallet, type IconComponent } from "@/components/ui/icons";
import { trackSiteTrafficAction } from "@/services/site-traffic";
import { getPublicWorkspaceFeatures, type WorkspaceNavFeatures } from "@/services/api/auth";
import { WorkspaceSidebarHistory } from "./workspace-sidebar-history";
import { teamIdFromPath, teamKeys } from "@/lib/team-query-keys";
import { availableWorkspaceWorkbenches, workspaceWorkbenches } from "@/lib/workspace-workbench";
import { canManageGroups, listTeams } from "@/services/api/teams";
import "./workspace-sidebar-history.css";

export type WorkspaceNavItem = {
    id: string;
    title: string;
    icon?: IconComponent;
    to?: string;
    shortcut?: string;
    badge?: string | number;
    unread?: boolean;
    action?: "search" | "logout";
    children?: WorkspaceNavItem[];
};

type WorkspaceNavGroup = {
    heading: string;
    items: WorkspaceNavItem[];
};

function toolItem(slug: NavigationToolSlug, to: string, t: TFunction): WorkspaceNavItem {
    const tool = navigationTools.find((item) => item.slug === slug);
    return { id: slug, title: tool ? t(tool.labelKey) : slug, icon: tool?.icon, to };
}

function buildNav(features: WorkspaceNavFeatures, t: TFunction, historyUnread: boolean, sourcepoint: boolean, showSkills: boolean): WorkspaceNavGroup[] {
    const assets = { ...toolItem("assets", "/assets", t), title: t("nav.sidebar.assets") };
    const canvas = { ...toolItem("canvas", "/canvas", t), title: t(sourcepoint ? "nav.sidebar.canvasLibrary" : "nav.sidebar.canvas") };
    const projects = features.shortDramaEnabled ? [{ ...toolItem("projects", "/projects", t), title: t("nav.sidebar.projects") }] : [];
    const tasks = features.taskCenterEnabled ? [{ id: "tasks", title: t(sourcepoint ? "nav.sidebar.generationHistory" : "nav.sidebar.history"), icon: HistoryIcon, to: "/tasks", unread: historyUnread }] : [];
    const groups: WorkspaceNavGroup[] = [
        {
            heading: t("nav.sections.create"),
            items: [{ ...toolItem("create", "/", t), id: "home", title: t(sourcepoint ? "nav.sidebar.creationWorkbench" : "nav.sidebar.home") }, ...(sourcepoint ? [canvas, ...projects, assets] : [assets, canvas, ...projects]), ...tasks],
        },
        {
            heading: t(sourcepoint ? "nav.sidebar.headingGenerate" : "nav.sidebar.headingGeneration"),
            items: availableWorkspaceWorkbenches(features).map(({ id, path, labelKey, kind }) => ({ id, title: t(labelKey), icon: kind === "image" ? ImageIcon : Film, to: path })),
        },
        {
            heading: t("nav.sidebar.headingResources"),
            items: [
                ...(showSkills ? [{ ...toolItem("skills", "/skills", t), title: t("nav.sidebar.skills") }] : []),
                { ...toolItem("bridge", "/bridge", t), title: t("nav.tools.bridge") },
            ],
        },
    ];

    return groups.filter(({ items }) => items.length > 0);
}

function WorkspaceSidebarProfile({ collapsed, user }: { collapsed: boolean; user: NonNullable<ReturnType<typeof useUserStore.getState>["user"]> | null }) {
    const [menuOpen, setMenuOpen] = useState(false);
    const { t } = useTranslation();
    const userGroup = useUserStore((state) => state.userGroup);
    const profileName = user?.displayName || user?.username || t("shell.guest");
    const profileMeta = user?.email || (user ? `@${user.username}` : "");
    const teamId = teamIdFromPath(useLocation().pathname);

    if (!user) {
        return (
            <AuthLoginLink className={cn("app-workspace-sidebar-profile", collapsed && "is-collapsed")} aria-label={t("shell.login")} title={t("shell.login")}>
                <span className="app-workspace-sidebar-profile-avatar">
                    <CircleUserRound aria-hidden />
                </span>
                {!collapsed ? <span>{t("shell.guest")}</span> : null}
            </AuthLoginLink>
        );
    }

    const content = (
        <WorkspaceAccountCard
            onNavigate={() => setMenuOpen(false)}
            onWallet={() => {
                setMenuOpen(false);
                openWorkspaceWallet();
            }}
        />
    );

    return (
        <div className={cn("app-workspace-sidebar-account", collapsed && "is-collapsed")}>
            {!teamId ? <WorkspaceSidebarCheckin collapsed={collapsed} /> : null}
            <div className={cn("app-workspace-sidebar-profile-row", collapsed && "is-collapsed")}>
                <Popover open={menuOpen} onOpenChange={setMenuOpen} trigger="click" placement="bottomLeft" arrow={false} rootClassName="workspace-account-popover" content={content}>
                    <button type="button" className={cn("app-workspace-sidebar-profile", collapsed && "is-collapsed")} aria-label={t("shell.openAccountMenu")} aria-expanded={menuOpen} title={profileName}>
                        <UserGroupAvatarRing>
                            <UserAvatar user={user} className="app-workspace-sidebar-profile-avatar" />
                        </UserGroupAvatarRing>
                        {!collapsed ? (
                            <span className="app-workspace-sidebar-profile-copy">
                                <strong>{profileName}</strong>
                                {userGroup?.badgeStyle === "vip" || userGroup?.badgeStyle === "svip" ? <UserGroupBadge className="self-start" /> : <span>{profileMeta}</span>}
                            </span>
                        ) : null}
                        {!collapsed ? <ChevronsUpDown className="app-workspace-sidebar-profile-toggle" aria-hidden /> : null}
                    </button>
                </Popover>
            </div>
        </div>
    );
}

function NavItem({
    item,
    activeId,
    onSelect,
    onOpenSearch,
    onLogout,
    level = 0,
    collapsed = false,
}: {
    item: WorkspaceNavItem;
    activeId: string;
    onSelect: (id: string) => void;
    onOpenSearch: () => void;
    onLogout: () => void;
    level?: number;
    collapsed?: boolean;
}) {
    const isActive = activeId === item.id || (item.id === "settings" && activeId.startsWith("settings:"));
    const hasChildren = Boolean(item.children?.length);
    const [isOpen, setIsOpen] = useState(false);

    // 激活分支自动展开（如设置分区子项），保证当前位置可见。
    useEffect(() => {
        if (isActive && hasChildren) setIsOpen(true);
    }, [isActive, hasChildren]);

    const Icon = item.icon;
    const { t } = useTranslation();
    const reducedMotion = useReducedMotion();
    const activePill = isActive ? <motion.span layoutId="workspace-nav-active-pill" className="app-workspace-nav-active-pill" aria-hidden transition={reducedMotion ? { duration: 0 } : aceternityMotion.spring.pill} /> : null;
    const accessibleTitle = item.unread ? `${item.title} · ${t("library.tasks.page.created")}` : item.title;
    const rowStyle = !collapsed && level > 0 ? ({ "--workspace-nav-indent": `${level * 12}px` } as CSSProperties) : undefined;

    const rowContent = (icon?: ReactElement) => (
        <>
            <span className="app-workspace-nav-main flex min-w-0 items-center gap-2">
                {icon ? (
                    <span className="app-workspace-nav-icon relative" aria-hidden>
                        {icon}
                        {item.unread && collapsed ? <span data-task-history-unread className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-[var(--status-error)]" /> : null}
                    </span>
                ) : (
                    <span className="size-1.5 shrink-0 rounded-full bg-current opacity-40" aria-hidden />
                )}
                <span className="app-workspace-nav-title truncate">{item.title}</span>
                {item.unread && !collapsed ? <span data-task-history-unread className="size-2 shrink-0 rounded-full bg-[var(--status-error)]" aria-hidden /> : null}
            </span>
            <span className="app-workspace-nav-meta flex shrink-0 items-center gap-2">
                {item.shortcut ? <Kbd className="hidden group-hover:inline-flex">{item.shortcut}</Kbd> : null}
                {item.badge !== undefined ? <span className="flex min-w-5 items-center justify-center rounded-full bg-primary/10 px-2 py-0.5 text-[var(--fs-tiny)] font-medium tabular-nums text-primary">{item.badge}</span> : null}
                {hasChildren ? <ChevronRight className={cn("size-3.5 shrink-0 text-foreground/40 transition-transform duration-200", isOpen && "rotate-90")} strokeWidth={2} /> : null}
            </span>
        </>
    );

    const rowClassName = cn(
        "app-workspace-nav-link group relative isolate flex min-h-11 w-full items-center justify-between gap-2 rounded-[var(--r-md)] px-3 py-2 text-[var(--fs-body)] transition-[color,transform] duration-200 select-none",
        collapsed && "is-collapsed",
        isActive ? "is-active font-medium" : "text-foreground/62 hover:bg-surface-hover hover:text-foreground",
    );

    const handleClick = () => {
        if (item.action === "search") {
            onOpenSearch();
            return;
        }
        if (item.action === "logout") {
            onLogout();
            return;
        }
        if (hasChildren) {
            setIsOpen((open) => !open);
            return;
        }
        if (item.to === "/" || item.to === "/create") trackSiteTrafficAction("open_create");
        onSelect(item.id);
    };

    // 局部 const：闭包内 TS 保留窄化，供 preload 回调使用。
    const linkTo = item.to;

    const renderRow = (icon?: ReactElement) => (
        <AntTooltip title={collapsed ? accessibleTitle : null} placement="right" trigger={["hover", "focus"]}>
            {linkTo ? (
                <Link
                    to={linkTo}
                    viewTransition
                    data-no-press
                    className={rowClassName}
                    data-nav-id={item.id}
                    style={rowStyle}
                    aria-label={collapsed || item.unread ? accessibleTitle : undefined}
                    aria-current={isActive ? "page" : undefined}
                    onClick={handleClick}
                    onFocus={() => preloadWorkspaceRoute(linkTo)}
                    onPointerDown={() => preloadWorkspaceRoute(linkTo)}
                    onPointerEnter={() => preloadWorkspaceRoute(linkTo)}
                >
                    {activePill}
                    {rowContent(icon)}
                </Link>
            ) : (
                <button type="button" data-no-press className={rowClassName} data-nav-id={item.id} style={rowStyle} aria-label={collapsed ? item.title : undefined} onClick={handleClick} aria-expanded={hasChildren ? isOpen : undefined}>
                    {activePill}
                    {rowContent(icon)}
                </button>
            )}
        </AntTooltip>
    );

    return (
        <div className="flex w-full flex-col">
            {renderRow(Icon ? <Icon strokeWidth={1.75} /> : undefined)}

            {hasChildren && !collapsed ? (
                <div className={cn("grid transition-[grid-template-rows,opacity] duration-200 ease-in-out motion-reduce:transition-none", isOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")} inert={!isOpen}>
                    <div className="relative flex min-h-0 flex-col gap-0.5 overflow-hidden pt-0.5">
                        {item.children!.map((child) => (
                            <NavItem key={child.id} item={child} activeId={activeId} onSelect={onSelect} onOpenSearch={onOpenSearch} onLogout={onLogout} level={level + 1} collapsed={false} />
                        ))}
                    </div>
                </div>
            ) : null}
        </div>
    );
}

function NavGroup({ group, activeId, onNavigate, onOpenSearch, onLogout, collapsed }: { group: WorkspaceNavGroup; activeId: string; onNavigate: () => void; onOpenSearch: () => void; onLogout: () => void; collapsed: boolean }) {
    return (
        <div className="app-workspace-nav-group flex shrink-0 flex-col" role="group" aria-label={group.heading} data-nav-group-heading={group.heading}>
            {!collapsed ? <h2 className="app-workspace-nav-group-label">{group.heading}</h2> : null}
            <div className="flex flex-col gap-0.5">
                {group.items.map((item) => (
                    <NavItem key={item.id} item={item} activeId={activeId} onSelect={onNavigate} onOpenSearch={onOpenSearch} onLogout={onLogout} collapsed={collapsed} />
                ))}
            </div>
        </div>
    );
}

// 菜单项 id 与实际路由不一定同名：/toolbox/image 和 /toolbox/video 共用 toolbox 前缀，
// 只取首段会让两者都匹配不到任何菜单项，侧栏因此没有高亮。
export function workspaceNavActiveId(pathname: string, section?: string | null) {
    const segments = pathname.split("/").filter(Boolean);
    if (segments[0] === "toolbox" && segments[1]) return `toolbox-${segments[1]}`;
    const slug = segments[0] || "home";
    if (slug === "create") return "home";
    return slug === "settings" && section ? `settings:${section}` : slug;
}

export function WorkspaceSidebarNav({ collapsed, mobile = false, onNavigate, onOpenSearch }: { collapsed: boolean; mobile?: boolean; onNavigate: () => void; onOpenSearch: () => void }) {
    const { pathname } = useLocation();
    const [searchParams] = useSearchParams();
    const features = useUserStore((state) => state.features);
    const user = useUserStore((state) => state.user);
    const historyUnread = useTaskHistoryUnreadStore((state) => Boolean(user && state.byUser[taskHistoryUnreadKey(user.id)]?.length));
    const { handleLogout } = useWorkspaceLogout();
    const { t, i18n } = useTranslation();
    const sourcepoint = useThemePack()?.workspaceStyle === "sourcepoint";
    const canUseSkills = useSkillLibraryAccess();
    const publicFeatures = useQuery({
        queryKey: ["public-workspace-features"],
        queryFn: user ? skipToken : ({ signal }) => getPublicWorkspaceFeatures(signal),
    });
    const navFeatures = user ? features : (publicFeatures.data ?? features);
    const showSkills = navFeatures.skillLibraryNavVisible && (!user || canUseSkills);
    const personalNav = useMemo(() => buildNav(navFeatures, t, historyUnread, sourcepoint, showSkills), [navFeatures, t, i18n.language, historyUnread, sourcepoint, showSkills]);
    const teamId = features.teamsEnabled ? teamIdFromPath(pathname) : undefined;
    const teams = useQuery({ queryKey: teamKeys.list(user?.id ?? ""), queryFn: user && features.teamsEnabled ? ({ signal }) => listTeams(signal) : skipToken, staleTime: 15_000 });
    const activeSpace = teams.data?.find((space) => space.id === teamId);
    const managesCompany = activeSpace && canManageGroups(activeSpace);
    const base = teamId ? `/teams/${encodeURIComponent(teamId)}` : "";
    const groups: WorkspaceNavGroup[] = teamId
        ? [
              ...personalNav
                  .map((group) => ({
                      ...group,
                      items: group.items
                          .filter(
                              (item) =>
                                  item.id === "canvas" ||
                                  item.id === "assets" ||
                                  (features.shortDramaEnabled && item.id === "projects") ||
                                  (features.taskCenterEnabled && item.id === "tasks") ||
                                  (canUseSkills && item.id === "skills") ||
                                  (features.creditsEnabled && (item.id === "home" || workspaceWorkbenches.some(({ id }) => id === item.id))),
                          )
                          .map((item) => ({ ...item, to: `${base}${item.id === "home" ? "/create" : item.to}` })),
                  }))
                  .filter((group) => group.items.length > 0),
              {
                  heading: managesCompany ? "公司管理" : "空间管理",
                  items: [
                      ...(managesCompany ? [{ id: "team-groups", title: "小组管理", icon: Network, to: `${base}/groups` }] : []),
                      { id: "team-members", title: "成员与邀请", icon: Users, to: `${base}/members` },
                      ...(features.creditsEnabled ? [{ id: "team-consumption", title: "消费分析", icon: BarChart3, to: `${base}/consumption` }] : []),
                      ...(features.creditsEnabled ? [{ id: "team-billing", title: "账单明细", icon: ReceiptText, to: `${base}/billing` }] : []),
                      ...(features.creditsEnabled ? [{ id: "team-wallet", title: "空间积分", icon: Wallet, to: `${base}/wallet` }] : []),
                  ],
              },
          ]
        : personalNav;
    const section = pathname.slice(base.length).split("/")[1];
    const activeId =
        teamId && (section === "groups" || section === "members" || section === "wallet" || section === "consumption" || section === "billing")
            ? `team-${section}`
            : workspaceNavActiveId(pathname.slice(base.length) || "/canvas", searchParams.get("section"));

    const scrollRef = useRef<HTMLDivElement>(null);
    const sectionsRef = useRef<HTMLDivElement>(null);
    const [scrollState, setScrollState] = useState({ hasTopFade: false, hasBottomFade: false });
    const handleScroll = () => {
        const element = scrollRef.current;
        if (!element) return;
        const { scrollTop, scrollHeight, clientHeight } = element;
        const next = {
            hasTopFade: scrollTop > 0,
            hasBottomFade: scrollTop + clientHeight < scrollHeight - 1,
        };
        setScrollState((previous) => (previous.hasTopFade === next.hasTopFade && previous.hasBottomFade === next.hasBottomFade ? previous : next));
    };
    useEffect(() => {
        handleScroll();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(handleScroll);
        if (scrollRef.current) observer.observe(scrollRef.current);
        if (sectionsRef.current) observer.observe(sectionsRef.current);
        return () => observer.disconnect();
    }, []);

    return (
        <div className={cn("app-workspace-sidebar-nav flex h-full shrink-0 flex-col", collapsed && "is-collapsed")}>
            {user && features.teamsEnabled ? (
                <div className="app-workspace-sidebar-space">
                    <TeamSpaceSwitcher key={user.id} user={user} teams={teams} collapsed={collapsed} mobile={mobile} onNavigate={onNavigate} />
                </div>
            ) : null}
            <LayoutGroup id="workspace-sidebar-nav">
                <div
                    ref={scrollRef}
                    onScroll={handleScroll}
                    className={cn(
                        "app-workspace-sidebar-scroll-area flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-3 pb-3 pt-7",
                        collapsed && "is-collapsed",
                        scrollState.hasTopFade && "has-top-fade",
                        scrollState.hasBottomFade && "has-bottom-fade",
                    )}
                >
                    <div ref={sectionsRef} className="app-workspace-sidebar-sections">
                        <nav className="app-workspace-sidebar-navigation" aria-label={t("nav.sections.create")}>
                            {groups.map((group) => (
                                <NavGroup key={group.heading} group={group} activeId={activeId} onNavigate={onNavigate} onOpenSearch={onOpenSearch} onLogout={() => void handleLogout()} collapsed={collapsed} />
                            ))}
                        </nav>
                        {!user && publicFeatures.isError ? (
                            <p role="status" className={collapsed ? "sr-only" : "workspace-history-state"}>
                                {t("errors.unavailable")}
                            </p>
                        ) : null}
                        {!collapsed && user && !teamId ? <WorkspaceSidebarHistory key={user.id} userId={user.id} onNavigate={onNavigate} /> : null}
                    </div>
                </div>
            </LayoutGroup>

            {sourcepoint ? (
                user && !teamId ? (
                    <div className={cn("app-workspace-sidebar-footer shrink-0 px-3 py-3 empty:hidden", collapsed && "flex justify-center")}>
                        <WorkspaceSidebarCheckin collapsed={collapsed} />
                    </div>
                ) : null
            ) : (
                <div className="app-workspace-sidebar-footer shrink-0 px-3 py-3">
                    <WorkspaceSidebarProfile collapsed={collapsed} user={user} />
                </div>
            )}
        </div>
    );
}
