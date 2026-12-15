import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { matchPath, useLocation } from "react-router";
import { ConfigProvider } from "antd";
import { ChevronDown } from "@/components/ui/icons";

import { AppWorkspaceShell } from "@/components/layout/app-top-nav";
import { useAgentPanelDock } from "@/components/canvas/use-agent-panel-dock";
import { cn } from "@/lib/utils";
import { isSpatialWorkbenchPath, workspacePagePath } from "@/lib/workspace-routes";
import { getWorkspaceAntThemeConfig } from "@/lib/app-theme";
import { useThemePack } from "@/themes/use-theme-pack";
import { useGlobalAgentStore } from "@/stores/use-global-agent-store";
import { useUserStore } from "@/stores/use-user-store";
import { TeamJoinDialog } from "@/components/layout/team-code-dialog";
import { TeamCreationDialog } from "@/components/layout/team-creation-dialog";
import { TeamSpaceDirectoryHost } from "@/components/layout/team-space-directory";
import { getFeatureAvailability } from "@/services/api/auth";
import "@/styles/workspace-product.css";
import "@/styles/workspace-menus.css";

// 平台唯一的 Agent 面板按需加载，不拖慢首屏；画布编辑器只发布画布上下文，不再自己渲染面板。
const GlobalAgentPanel = lazy(() => import("@/components/canvas/canvas-cloud-agent-panel").then((module) => ({ default: module.CanvasCloudAgentPanel })));

export default function UserLayout({ children }: { children: ReactNode }) {
    const workspaceStyle = useThemePack()?.workspaceStyle;
    const workspaceTheme = useMemo(() => getWorkspaceAntThemeConfig(workspaceStyle), [workspaceStyle]);
    const { pathname, search } = useLocation();
    const adminWorkspace = pathname === "/admin" || pathname.startsWith("/admin/");
    const teamWorkspace = pathname.startsWith("/teams/");
    const spatialWorkbench = isSpatialWorkbenchPath(pathname);
    const canvasEditor = /^\/canvas\/[^/]+(?:\/|$)/.test(workspacePagePath(pathname));
    const canvasAssetView = canvasEditor && new URLSearchParams(search).get("view") === "assets";
    const productWorkspace = !adminWorkspace && !canvasEditor;
    const userId = useUserStore((state) => state.user?.id);
    const teamsEnabled = useUserStore((state) => state.features.teamsEnabled);
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const teamCanvasId = matchPath("/teams/:teamId/canvas/:id", pathname)?.params.id;
    const publishedCanvasId = useGlobalAgentStore((state) => state.canvas?.canvasId);
    const showAgent = Boolean(userId) && (!teamWorkspace || (teamsEnabled && creditsEnabled && Boolean(teamCanvasId) && teamCanvasId === publishedCanvasId));
    useEffect(() => {
        if (!userId || adminWorkspace) return;
        let active = true;
        const refresh = async () => {
            if (document.visibilityState !== "visible") return;
            try {
                const { features } = await getFeatureAvailability();
                if (active && useUserStore.getState().user?.id === userId) useUserStore.getState().setFeatures(features);
            } catch (error) {
                if (active) console.warn("工作台功能开放状态刷新失败", error);
            }
        };
        document.addEventListener("visibilitychange", refresh);
        return () => {
            active = false;
            document.removeEventListener("visibilitychange", refresh);
        };
    }, [userId, adminWorkspace]);
    // Agent 停靠在画布右侧时，工作区让出同样的宽度，画布、顶栏和角落控件都不被遮挡。
    const agentDock = useAgentPanelDock();
    const agentDocked = showAgent && canvasEditor && !canvasAssetView && agentDock.active;
    const creationWorkspace = pathname === "/" || pathname === "/create";
    const wasCanvasEditorRef = useRef(canvasEditor);
    useLayoutEffect(() => {
        if (teamWorkspace && !teamCanvasId) useGlobalAgentStore.getState().closeAgent();
    }, [teamWorkspace, teamCanvasId]);
    // 从画布编辑器回到创作首页时收起 Agent：画布里停靠在右侧的面板到首页会变成浮窗，挡住首页。
    // 只收起面板，对话和运行照常继续；在绘制前收起，首页不会先闪出浮窗。
    useLayoutEffect(() => {
        const leftCanvasEditor = wasCanvasEditorRef.current && !canvasEditor;
        wasCanvasEditorRef.current = canvasEditor;
        if (leftCanvasEditor && creationWorkspace) useGlobalAgentStore.getState().closeAgent();
    }, [canvasEditor, creationWorkspace]);

    useLayoutEffect(() => {
        // Ant Design 浮层挂载在 body，必须用路由级标记隔离用户工作台与画布编辑器、运营后台。
        document.body.classList.toggle("app-user-overlays", !adminWorkspace);
        document.body.classList.toggle("app-spatial-overlays", spatialWorkbench);
        document.body.classList.toggle("app-product-overlays", productWorkspace);
        return () => {
            document.body.classList.remove("app-user-overlays");
            document.body.classList.remove("app-spatial-overlays");
            document.body.classList.remove("app-product-overlays");
        };
    }, [adminWorkspace, spatialWorkbench, productWorkspace]);

    // 团队空间等当前路由与已发布的画布上下文一致后再挂载。
    const globalAgent = showAgent ? (
        <Suspense fallback={null}>
            <GlobalAgentPanel key={userId} hidden={canvasAssetView} />
        </Suspense>
    ) : null;

    if (adminWorkspace)
        return (
            <>
                {children}
                {globalAgent}
            </>
        );

    return (
        <ConfigProvider
            theme={productWorkspace ? workspaceTheme : undefined}
            select={productWorkspace ? { suffixIcon: <ChevronDown aria-hidden />, classNames: { popup: { root: "workspace-quiet-popup" } } } : undefined}
            dropdown={productWorkspace ? { classNames: { root: "workspace-quiet-popup" } } : undefined}
            popover={productWorkspace ? { classNames: { root: "workspace-quiet-popup" } } : undefined}
        >
            <div
                className={cn("app-user-workspace h-dvh overflow-hidden text-foreground", spatialWorkbench && "app-spatial-workspace", productWorkspace && "app-product-workspace")}
                style={agentDocked ? { paddingRight: agentDock.width } : undefined}
                data-agent-docked={agentDocked || undefined}
            >
                <AppWorkspaceShell>{children}</AppWorkspaceShell>
            </div>
            {globalAgent}
            <TeamJoinDialog />
            {userId && teamsEnabled ? (
                <>
                    <TeamCreationDialog key={`creation:${userId}`} userId={userId} />
                    <TeamSpaceDirectoryHost key={`directory:${userId}`} userId={userId} />
                </>
            ) : null}
        </ConfigProvider>
    );
}
