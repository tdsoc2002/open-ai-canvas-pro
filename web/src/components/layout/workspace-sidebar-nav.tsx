import { Popover } from "antd";
import { skipToken, useQuery } from "@tanstack/react-query";
import chevronDown from "react-useanimations/lib/chevronDown";
import chevronRight from "react-useanimations/lib/chevronRight";
import clock from "react-useanimations/lib/clock";
import creditCard from "react-useanimations/lib/creditCard";
import image from "react-useanimations/lib/image";
import shoppingBag from "react-useanimations/lib/shoppingBag";
import user from "react-useanimations/lib/user";
import users from "react-useanimations/lib/users";
import zap from "react-useanimations/lib/zap";
import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { EventProps } from "react-useanimations";

import { AuthLoginLink } from "@/components/auth/auth-login-link";
import { UserGroupAvatarRing, UserGroupBadge } from "@/components/layout/user-group-badge";
import { aceternityMotion } from "@/lib/aceternity-motion";
import { useThemePack } from "@/themes/use-theme-pack";
import { WorkspaceAccountCard } from "./workspace-account-card";
import { UserAvatar } from "./user-avatar";
import { BrandLogoFrame } from "@/components/brand/brand-logo";
import { Kbd } from "@/components/ui/base/kbd";
import { AntTooltip } from "@/components/ui/base/tooltip/ant-tooltip";
import { navigationTools, type NavigationToolSlug } from "@/constant/navigation-tools";
import { useWorkspaceLogout } from "@/hooks/use-workspace-logout";
import { cn } from "@/lib/utils";
import { preloadWorkspaceRoute } from "@/lib/workspace-route-modules";
import { useUserStore } from "@/stores/use-user-store";
import { useSkillLibraryAccess } from "@/lib/skill-access";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useTaskHistoryUnreadStore } from "@/stores/use-task-history-unread-store";
import { WorkspaceSidebarCheckin } from "./workspace-sidebar-checkin";
import { openWorkspaceWallet } from "@/lib/workspace-wallet";
import { AnimatedBrandMark, createAnimatedIcon } from "@/components/ui/animated-icon";
import { ChevronsLeft, ChevronsRight, Film } from "@/components/ui/icons";
import { trackSiteTrafficAction } from "@/services/site-traffic";
import { getPublicWorkspaceFeatures, type WorkspaceNavFeatures } from "@/services/api/auth";
import { WorkspaceSidebarHistory } from "./workspace-sidebar-history";
import { TeamSpaceSwitcher } from "./team-space-switcher";
import { teamIdFromPath } from "@/lib/team-query-keys";
import "./workspace-sidebar-history.css";

const ChevronRight = createAnimatedIcon(chevronRight);
const ChevronsUpDown = createAnimatedIcon(chevronDown);
const CircleUserRound = createAnimatedIcon(user);
const HistoryIcon = createAnimatedIcon(clock);
const ImageIcon = createAnimatedIcon(image);
const Lightbulb = createAnimatedIcon(zap);
const ShoppingBag = createAnimatedIcon(shoppingBag);
const Users = createAnimatedIcon(users);
const Wallet = createAnimatedIcon(creditCard);

export type WorkspaceNavItem = {
    id: string;
    title: string;
    icon?: ReturnType<typeof createAnimatedIcon>;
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

function buildNav(features: WorkspaceNavFeatures, t: TFunction, historyUnread: boolean, joysee: boolean, showSkills: boolean): WorkspaceNavGroup[] {
    const assets = { ...toolItem("assets", "/assets", t), title: t("nav.sidebar.assets") };
    const canvas = { ...toolItem("canvas", "/canvas", t), title: t(joysee ? "nav.sidebar.canvasLibrary" : "nav.sidebar.canvas") };
    const projects = features.shortDramaEnabled ? [{ ...toolItem("projects", "/projects", t), title: t("nav.sidebar.projects") }] : [];
    const skills = { ...toolItem("skills", "/skills", t), title: t("nav.sidebar.skills") };
    const inspirations = { id: "inspirations", title: t(joysee ? "nav.sidebar.inspirationLibrary" : "nav.sidebar.inspirations"), icon: Lightbulb, to: "/inspirations" };
    const tasks = features.taskCenterEnabled ? [{ id: "tasks", title: t(joysee ? "nav.sidebar.generationHistory" : "nav.sidebar.history"), icon: HistoryIcon, to: "/tasks", unread: historyUnread }] : [];
    const groups: WorkspaceNavGroup[] = [
        {
            heading: t("nav.sections.create"),
            items: [
                { ...toolItem("create", "/", t), id: "home", title: t(joysee ? "nav.sidebar.creationWorkbench" : "nav.sidebar.home") },
                ...(joysee ? [canvas, ...projects] : [assets, canvas, ...projects]),
                ...(features.teamsEnabled ? [{ id: "teams", title: "公司与团队", icon: Users, to: "/teams" }] : []),
                ...(features.ecommerceEnabled ? [{ id: "ecommerce", title: t("nav.sidebar.ecommerce"), icon: ShoppingBag, to: "/ecommerce" }] : []),
            ],
        },
        {
            heading: t(joysee ? "nav.sidebar.headingGenerate" : "nav.sidebar.headingGeneration"),
            items: [
                ...(features.imageWorkbenchEnabled ? [{ id: "toolbox-image", title: t("nav.sidebar.toolboxImage"), icon: ImageIcon, to: "/toolbox/image" }] : []),
                ...(features.videoWorkbenchEnabled ? [{ id: "toolbox-video", title: t("nav.sidebar.toolboxVideo"), icon: Film, to: "/toolbox/video" }] : []),
                ...(!joysee && showSkills ? [skills] : []),
                ...tasks,
                ...(joysee ? [] : [inspirations]),
            ],
        },
        ...(joysee ? [{ heading: t("nav.sidebar.headingResources"), items: [assets, inspirations, ...(showSkills ? [skills] : [])] }] : []),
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
                <Popover open={menuOpen} onOpenChange={setMenuOpen} trigger="click" placement="topLeft" arrow={false} rootClassName="workspace-account-popover" content={content}>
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

function WorkspaceSwitcher({ collapsed, onNavigate, onExpand, onCollapse }: { collapsed: boolean; onNavigate: () => void; onExpand: () => void; onCollapse: () => void }) {
    const joysee = useThemePack()?.workspaceStyle === "joysee";
    const appearance = useAppearanceStore((state) => state.appearance);
    const { t } = useTranslation();
    const toggleLabel = t(collapsed ? "shell.expandSidebarMenu" : "shell.collapseSidebar");
    const ToggleIcon = collapsed ? ChevronsRight : ChevronsLeft;
    const user = useUserStore((state) => state.user);
    const teamsEnabled = useUserStore((state) => state.features.teamsEnabled);
    // 未上传自定义 Logo 时使用内置动态图标，放在墨色实底方块里；
    // 自定义 Logo 的配色不可预知，改用中性浅底方块承托。
    const mark = <BrandLogoFrame className={cn("app-workspace-brand-mark grid shrink-0 place-items-center", !appearance.logoConfigured && "is-builtin")} logoClassName="size-5 object-contain" alt="" fallback={<AnimatedBrandMark size={18} />} />;
    return (
        <div className={cn("app-workspace-sidebar-brand-row relative shrink-0", collapsed && "is-collapsed")}>
            {user && teamsEnabled ? (
                <TeamSpaceSwitcher collapsed={collapsed} onNavigate={onNavigate} />
            ) : (
                <Link to="/" onClick={onNavigate} className="app-workspace-sidebar-brand-button group" aria-label={t("shell.brandHome", { brand: appearance.brandName })}>
                    {mark}
                    {!collapsed ? <span className="app-workspace-brand-wordmark truncate">{appearance.brandName}</span> : null}
                </Link>
            )}
            <button
                type="button"
                className={cn("product-icon-button app-workspace-brand-toggle", joysee && "app-workspace-sidebar-collapse-toggle")}
                aria-label={toggleLabel}
                aria-expanded={!collapsed}
                title={toggleLabel}
                onClick={collapsed ? onExpand : onCollapse}
            >
                <ToggleIcon aria-hidden strokeWidth={1.7} />
            </button>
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
    const joysee = useThemePack()?.workspaceStyle === "joysee";
    const reducedMotion = useReducedMotion();
    const activePill = isActive && !joysee ? <motion.span layoutId="workspace-nav-active-pill" className="app-workspace-nav-active-pill" aria-hidden transition={reducedMotion ? { duration: 0 } : aceternityMotion.spring.dock} /> : null;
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
        if (item.to === "/ecommerce") trackSiteTrafficAction("open_ecommerce");
        onSelect(item.id);
    };

    // 局部 const：闭包内 TS 保留窄化，供 preload 回调使用。
    const linkTo = item.to;

    const renderRow = (icon?: ReactElement, events?: EventProps) => (
        <AntTooltip title={collapsed ? accessibleTitle : null} placement="right" trigger={["hover", "focus"]}>
            {linkTo ? (
                <Link
                    {...events}
                    to={linkTo}
                    viewTransition
                    className={rowClassName}
                    data-nav-id={item.id}
                    style={rowStyle}
                    aria-label={collapsed || item.unread ? accessibleTitle : undefined}
                    aria-current={isActive ? "page" : undefined}
                    onClick={handleClick}
                    onFocus={(event) => {
                        events?.onFocus(event);
                        preloadWorkspaceRoute(linkTo);
                    }}
                    onPointerDown={() => preloadWorkspaceRoute(linkTo)}
                    onPointerEnter={(event) => {
                        events?.onPointerEnter(event);
                        preloadWorkspaceRoute(linkTo);
                    }}
                >
                    {activePill}
                    {rowContent(icon)}
                </Link>
            ) : (
                <button {...events} type="button" className={rowClassName} data-nav-id={item.id} style={rowStyle} aria-label={collapsed ? item.title : undefined} onClick={handleClick} aria-expanded={hasChildren ? isOpen : undefined}>
                    {activePill}
                    {rowContent(icon)}
                </button>
            )}
        </AntTooltip>
    );

    return (
        <div className="flex w-full flex-col">
            {Icon ? <Icon strokeWidth={2.2} renderTrigger={renderRow} /> : renderRow()}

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

export function WorkspaceSidebarNav({ collapsed, onNavigate, onOpenSearch, onExpand, onCollapse }: { collapsed: boolean; onNavigate: () => void; onOpenSearch: () => void; onExpand: () => void; onCollapse: () => void }) {
    const { pathname } = useLocation();
    const [searchParams] = useSearchParams();
    const features = useUserStore((state) => state.features);
    const user = useUserStore((state) => state.user);
    const historyUnread = useTaskHistoryUnreadStore((state) => Boolean(user && state.byUser[user.id]?.length));
    const { handleLogout } = useWorkspaceLogout();
    const { t, i18n } = useTranslation();
    const joysee = useThemePack()?.workspaceStyle === "joysee";
    const canUseSkills = useSkillLibraryAccess();
    const publicFeatures = useQuery({
        queryKey: ["public-workspace-features"],
        queryFn: user ? skipToken : ({ signal }) => getPublicWorkspaceFeatures(signal),
    });
    const navFeatures = user ? features : (publicFeatures.data ?? features);
    const showSkills = !user || canUseSkills;
    const personalNav = useMemo(() => buildNav(navFeatures, t, historyUnread, joysee, showSkills), [navFeatures, t, i18n.language, historyUnread, joysee, showSkills]);
    const teamId = features.teamsEnabled ? teamIdFromPath(pathname) : undefined;
    const base = teamId ? `/teams/${encodeURIComponent(teamId)}` : "";
    const groups: WorkspaceNavGroup[] = teamId
        ? [
              {
                  heading: "团队空间",
                  items: [
                      ...personalNav
                          .flatMap((group) => group.items)
                          .filter((item) => item.id === "canvas" || item.id === "assets" || (features.creditsEnabled && item.id === "home"))
                          .map((item) => ({ ...item, to: `${base}${item.id === "home" ? "/create" : item.to}` })),
                      { id: "team-members", title: "成员与邀请", icon: Users, to: `${base}/members` },
                      ...(features.creditsEnabled ? [{ id: "team-wallet", title: "团队积分", icon: Wallet, to: `${base}/wallet` }] : []),
                  ],
              },
          ]
        : personalNav;
    const section = pathname.slice(base.length).split("/")[1];
    const activeId = teamId && (section === "members" || section === "wallet") ? `team-${section}` : pathname === "/teams" ? "teams" : workspaceNavActiveId(pathname.slice(base.length) || "/canvas", searchParams.get("section"));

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
            <WorkspaceSwitcher collapsed={collapsed} onNavigate={onNavigate} onExpand={onExpand} onCollapse={onCollapse} />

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

            {joysee ? (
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
