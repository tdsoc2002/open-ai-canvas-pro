import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { App } from "antd";
import { useLocation, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";

import { BannerAnnouncementsSlider } from "@/components/layout/banner-announcements-slider";
import { ModelSetupGuide } from "@/components/layout/model-setup-guide";
import { WorkspaceSidebarNav } from "@/components/layout/workspace-sidebar-nav";
import { readWorkspaceSidebarCollapsed, writeWorkspaceSidebarCollapsed } from "@/components/layout/workspace-sidebar-state";
import { WorkspaceTopBar } from "@/components/layout/workspace-top-bar";
import { WorkspaceTopBarExtensionProvider } from "@/components/layout/workspace-top-bar-extension";
import { WorkspaceStorageLimitNotice } from "@/components/layout/workspace-storage-limit-notice";
import { WorkspaceWalletHost } from "@/components/layout/workspace-wallet-modal";
import { GenerationSuccessNotifier } from "@/components/layout/generation-success-notifier";
import { useWorkspaceDocumentTitle } from "@/hooks/use-workspace-document-title";
import { settingsPath } from "@/lib/settings-navigation";
import { cn } from "@/lib/utils";
import { isSpatialWorkbenchPath, workspacePagePath } from "@/lib/workspace-routes";

const WorkspaceCommandPalette = lazy(() => import("@/components/layout/workspace-command-palette").then((module) => ({ default: module.WorkspaceCommandPalette })));
const MOBILE_SIDEBAR_QUERY = "(width < 1024px)";

export function AppWorkspaceShell({ children }: { children: ReactNode }) {
    const { t } = useTranslation();
    const { pathname } = useLocation();
    const navigate = useNavigate();
    const { message } = App.useApp();
    const [mobileSidebarExpanded, setMobileSidebarExpanded] = useState(false);
    const [isMobile, setIsMobile] = useState(() => typeof window !== "undefined" && window.matchMedia(MOBILE_SIDEBAR_QUERY).matches);
    const [desktopSidebarCollapsed, setDesktopSidebarCollapsed] = useState(readWorkspaceSidebarCollapsed);
    const [paletteOpen, setPaletteOpen] = useState(false);
    useWorkspaceDocumentTitle();

    const pagePath = workspacePagePath(pathname);
    const hideChrome = pathname.startsWith("/admin") || /^\/canvas\/[^/]+/.test(pagePath);
    const showGlobalTopBar = !hideChrome;
    const spatialWorkbench = isSpatialWorkbenchPath(pathname);
    const creationWorkspace = pagePath === "/" || pagePath === "/create";
    const teamWorkspace = pathname.startsWith("/teams/");

    const sidebarCollapsed = !isMobile && desktopSidebarCollapsed;

    useEffect(() => {
        const query = window.matchMedia(MOBILE_SIDEBAR_QUERY);
        const syncViewport = () => {
            setIsMobile(query.matches);
            if (!query.matches) setMobileSidebarExpanded(false);
        };
        syncViewport();
        query.addEventListener("change", syncViewport);
        return () => query.removeEventListener("change", syncViewport);
    }, []);

    const toggleSidebar = () => {
        if (isMobile) {
            setMobileSidebarExpanded((current) => !current);
            return;
        }
        setDesktopSidebarCollapsed((current) => {
            const next = !current;
            writeWorkspaceSidebarCollapsed(next);
            return next;
        });
    };

    const handleNavClick = () => {
        if (isMobile) setMobileSidebarExpanded(false);
    };

    // ⌘K / Ctrl+K 全局呼出搜索面板。
    useEffect(() => {
        const handler = (event: KeyboardEvent) => {
            if (teamWorkspace) return;
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
                event.preventDefault();
                setPaletteOpen((open) => !open);
            }
        };
        window.addEventListener("keydown", handler);
        return () => window.removeEventListener("keydown", handler);
    }, [teamWorkspace]);

    useEffect(() => {
        const handleWorkspaceNavigation = (rawEvent: Event) => {
            const event = rawEvent as CustomEvent<{ to?: string }>;
            if (!event.detail?.to) return;
            event.preventDefault();
            if (teamWorkspace && event.detail.to === settingsPath("models", true)) {
                void message.warning("当前模型不可用，请在团队画布中选择可用的系统模型");
                return;
            }
            navigate(event.detail.to);
        };
        window.addEventListener("workspace:navigate", handleWorkspaceNavigation);
        return () => window.removeEventListener("workspace:navigate", handleWorkspaceNavigation);
    }, [message, navigate, teamWorkspace]);

    return (
        <>
            <WorkspaceTopBarExtensionProvider>
                <div className={cn("app-workspace-shell flex h-dvh min-h-0 w-full flex-col overflow-hidden", spatialWorkbench && "is-spatial", creationWorkspace && "is-creation-workspace", sidebarCollapsed && "is-sidebar-collapsed")}>
                    {showGlobalTopBar ? <BannerAnnouncementsSlider /> : null}
                    {showGlobalTopBar ? <WorkspaceTopBar sidebarOpen={isMobile ? mobileSidebarExpanded : !desktopSidebarCollapsed} onToggleSidebar={toggleSidebar} onNavigate={handleNavClick} /> : null}

                    <div className="app-workspace-main-row relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
                        {!hideChrome && mobileSidebarExpanded ? <button type="button" className="app-workspace-sidebar-scrim lg:hidden" aria-label={t("shell.collapseSidebar")} onClick={() => setMobileSidebarExpanded(false)} /> : null}
                        {!hideChrome ? (
                            <aside id="workspace-sidebar" className={cn("app-workspace-sidebar flex h-full shrink-0 flex-col overflow-hidden", mobileSidebarExpanded && "is-mobile-expanded", sidebarCollapsed && "is-collapsed")}>
                                <WorkspaceSidebarNav collapsed={sidebarCollapsed} mobile={isMobile} onNavigate={handleNavClick} onOpenSearch={() => setPaletteOpen(true)} />
                            </aside>
                        ) : null}

                        <div className="app-workspace-stage relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                            <div className={cn("relative min-h-0 min-w-0 flex-1 overflow-hidden", showGlobalTopBar && "workspace-route-content")}>{children}</div>
                        </div>
                    </div>

                    {paletteOpen && !teamWorkspace ? (
                        <Suspense fallback={null}>
                            <WorkspaceCommandPalette open onClose={() => setPaletteOpen(false)} />
                        </Suspense>
                    ) : null}
                </div>
            </WorkspaceTopBarExtensionProvider>
            <WorkspaceWalletHost />
            <WorkspaceStorageLimitNotice />
            <GenerationSuccessNotifier />
            <ModelSetupGuide hidden={pathname === "/login" || pathname === "/register" || pathname.startsWith("/admin") || pathname.startsWith("/teams")} />
        </>
    );
}
