import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Switch } from "@/components/ui/base/switch";
import { Ellipsis, GitBranch, Info, LayoutGrid, Palette } from "@/components/ui/icons";

import { FloatingDock } from "@/components/ui/aceternity/floating-dock";
import { SpotlightSurface } from "@/components/ui/aceternity/spotlight-surface";
import { CanvasAppearanceControls } from "@/components/canvas/canvas-appearance-controls";
import { useCanvasOverlayLayer } from "@/components/canvas/canvas-overlay-layer";
import { CanvasCreateMenu, type CanvasCreateCommand } from "@/components/canvas/canvas-create-menu";
import { useCanvasCreateCommands } from "@/components/canvas/use-canvas-create-commands";
import { CanvasToolbarMoreMenu } from "./toolbars/canvas-toolbar-more-menu";
import { aceternityMotion } from "@/lib/aceternity-motion";
import { canvasDockStyle } from "@/lib/canvas/canvas-aceternity-style";
import type { CanvasAppearance } from "@/lib/canvas/canvas-appearance";
import { canvasThemes, type CanvasBackgroundMode, type CanvasTheme } from "@/lib/canvas-theme";
import { resolveMainToolbarLayout, type ToolContext, type ToolbarHandlers } from "@/lib/canvas/tool-registry";
import { useActiveTheme } from "@/stores/use-theme-store";
import { useTranslation } from "react-i18next";
import type { CanvasNodeTypeId, CanvasToolMode, CanvasWorkspaceMode } from "@/types/canvas";
import "./canvas-bottom-toolbar.css";

export function CanvasToolbar({
    selectedCount,
    workspaceMode,
    canvasTool,
    onToolChange,
    isProjectLinked,
    canUndo,
    canRedo,
    appearance,
    backgroundMode,
    showImageInfo,
    onAddImage,
    onAddVideo,
    onAddAudio,
    onAddText,
    onChooseStyle,
    onAddScript,
    onAddFrame,
    onAddFolder,
    onAddDrawing,
    onAddExtensionNode,
    onAddWorkflow,
    onOpenPrevis,
    onUndo,
    onRedo,
    onUpload,
    onClear,
    onDeselect,
    onAppearanceChange,
    onSaveAppearanceDefault,
    onBackgroundModeChange,
    onShowImageInfoChange,
    onOpenWorkspace,
    onOpenMyAssets,
    onOpenProjectCharacters,
    onOpenPoseLibrary,
    viewControls,
    viewSwitch,
    railToolsHost,
    onOpenRailTools,
    compactRailTools = false,
    vertical = false,
    compact = false,
}: {
    selectedCount: number;
    workspaceMode: CanvasWorkspaceMode;
    canvasTool: CanvasToolMode;
    onToolChange: (tool: CanvasToolMode) => void;
    isProjectLinked: boolean;
    canUndo: boolean;
    canRedo: boolean;
    appearance: CanvasAppearance;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    onAddImage: () => void;
    onAddVideo: () => void;
    onAddAudio: () => void;
    onAddText: () => void;
    onChooseStyle: () => void;
    onAddScript: () => void;
    onAddFrame: () => void;
    onAddFolder: () => void;
    onAddDrawing: () => void;
    onAddExtensionNode: (type: CanvasNodeTypeId) => void;
    onAddWorkflow: () => void;
    onOpenPrevis: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onUpload: () => void;
    onClear: () => void;
    onDeselect: () => void;
    onAppearanceChange: (appearance: CanvasAppearance) => void;
    onSaveAppearanceDefault: (appearance: CanvasAppearance) => void;
    onBackgroundModeChange: (mode: CanvasBackgroundMode) => void;
    onShowImageInfoChange: (show: boolean) => void;
    onOpenWorkspace?: () => void;
    onOpenMyAssets: () => void;
    onOpenProjectCharacters: () => void;
    onOpenPoseLibrary?: () => void;
    viewControls?: ReactNode;
    viewSwitch?: ReactNode;
    railToolsHost?: HTMLDivElement | null;
    onOpenRailTools?: () => void;
    compactRailTools?: boolean;
    vertical?: boolean;
    /** 紧凑尺寸：短剧精修画布把视野留给节点。 */
    compact?: boolean;
}) {
    const { t } = useTranslation();
    const reducedMotion = useReducedMotion();
    const rootRef = useRef<HTMLDivElement>(null);
    const dockRef = useRef<HTMLDivElement>(null);
    const { bringToFront, zIndex } = useCanvasOverlayLayer("main-toolbar", "var(--z-toolbar)");
    const colorTheme = useActiveTheme();
    const theme = canvasThemes[colorTheme];
    const [panel, setPanel] = useState<"add" | "appearance" | "more" | null>(null);
    const panelAnchor = useRef<HTMLElement | null>(null);
    const [railPanelAnchor, setRailPanelAnchor] = useState<{ right: number; top: number } | null>(null);
    const addPanelId = useId();
    const moreId = useId();
    const moreLabel = t("canvasC.toolbar.moreTools", "更多工具");
    const [panelX, setPanelX] = useState("50%");

    useEffect(() => {
        if (panel) bringToFront();
    }, [panel, bringToFront]);

    const togglePanel = (next: NonNullable<typeof panel>, event: ReactMouseEvent<HTMLElement>, width: number) => {
        const trigger = event.currentTarget;
        if (railToolsHost?.contains(trigger)) {
            const { right, top } = trigger.getBoundingClientRect();
            onOpenRailTools?.();
            panelAnchor.current = trigger;
            setRailPanelAnchor({ right, top });
        } else if (dockRef.current?.contains(trigger)) {
            panelAnchor.current = trigger;
            setRailPanelAnchor(null);
        }
        if (!vertical && panelAnchor.current && !railToolsHost?.contains(panelAnchor.current)) setPanelX(getPanelX(rootRef.current, panelAnchor.current, width));
        setPanel((current) => (current === next ? null : next));
    };
    const runAddAction = (action: () => void) => {
        if (railPanelAnchor) panelAnchor.current?.focus({ preventScroll: true });
        action();
        setPanel(null);
    };

    // 点击外部关闭浮层面板
    useEffect(() => {
        if (!panel) return;
        const closeFloatingPanels = (event: PointerEvent) => {
            const element = event.target instanceof Element ? event.target : null;
            if (panelAnchor.current?.contains(element)) return;
            if (rootRef.current?.contains(element) && !element?.closest(".joysee-canvas-dock") && !dockRef.current?.contains(element)) return;
            if (element?.closest(".ant-color-picker,.ant-popover")) return;
            setPanel(null);
        };
        document.addEventListener("pointerdown", closeFloatingPanels, true);
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setPanel(null);
            panelAnchor.current?.focus({ preventScroll: true });
        };
        document.addEventListener("keydown", closeOnEscape, true);
        const rail = railPanelAnchor ? railToolsHost?.closest("nav") : null;
        const closeRailPanel = () => setPanel(null);
        if (rail) {
            rail.addEventListener("scroll", closeRailPanel);
            window.addEventListener("resize", closeRailPanel);
        }
        return () => {
            document.removeEventListener("pointerdown", closeFloatingPanels, true);
            document.removeEventListener("keydown", closeOnEscape, true);
            if (rail) {
                rail.removeEventListener("scroll", closeRailPanel);
                window.removeEventListener("resize", closeRailPanel);
            }
        };
    }, [panel, railPanelAnchor, railToolsHost]);

    // 构建 handlers（主工具栏只需要部分回调，其余用 no-op 占位满足类型）
    const handlers: ToolbarHandlers = {
        onToolChange,
        onDeselect,
        onUndo,
        onRedo,
        onClear,
        onAddText,
        onAddImage,
        onAddVideo,
        onAddAudio,
        onAddScript,
        onAddFrame,
        onAddFolder,
        onAddDrawing,
        onAddExtensionNode,
        onAddWorkflow,
        onChooseStyle,
        onOpenPrevis,
        onUpload,
        onOpenWorkspace,
        onOpenMyAssets,
        onOpenProjectCharacters,
        onOpenPoseLibrary,
        onBackgroundModeChange,
        onShowImageInfoChange,
        onToggleAddPanel: (event) => togglePanel("add", event, 420),
        onToggleAppearancePanel: (event) => togglePanel("appearance", event, 296),
        // 以下为多选/节点悬停工具栏回调，主工具栏不使用，用 no-op 占位
        onAlign: () => {},
        onArrange: () => {},
        onCreateStoryboard: () => {},
        onCreateFrame: () => {},
        onCreateReferenceGroup: () => {},
        onBatchConnect: () => {},
        onSendSelectionToAgent: () => {},
        onNodeInfo: () => {},
        onNodeDelete: () => {},
        onNodeRetry: () => {},
        onNodeEditText: () => {},
        onNodeDecreaseFont: () => {},
        onNodeIncreaseFont: () => {},
        onNodeToggleDialog: () => {},
        onNodeAnnotate: () => {},
        onNodeGenerateImage: () => {},
        onNodeUpload: () => {},
        onNodeDownload: () => {},
        onNodeSaveAsset: () => {},
        onNodeRegionEdit: () => {},
        onNodeImageEdit: () => {},
        onNodeRemoveBackground: () => {},
        onNodeEmotion: () => {},
        onNodePortraitTexture: () => {},
        onNodeCrop: () => {},
        onNodeSplit: () => {},
        onNodeUpscale: () => {},
        onNodeSuperResolve: () => {},
        onNodeAngle: () => {},
        onNodeViewImage: () => {},
        onNodeExtractVideoFrames: () => {},
        onNodeExtractAudioFromVideo: () => {},
        onNodeTrimVideoSegments: () => {},
        onNodeSubtitles: () => {},
        onNodeTimeline: () => {},
        onNodeReversePrompt: () => {},
        onNodeToggleFreeResize: () => {},
        onNodeToggleLocked: () => {},
        onNodeCopyPrompt: () => {},
    } as ToolbarHandlers;

    const ctx: ToolContext = {
        singleCanvasModeButton: Boolean(viewControls),
        selectedCount,
        selectedNodeTypes: new Set(),
        selectedVideoCount: 0,
        canvasTool,
        workspaceMode,
        isProjectLinked,
        canUndo,
        canRedo,
        extractingVideoFrames: false,
        extractingAudio: false,
        trimmingVideo: false,
        mergingVideos: false,
        addPanelOpen: panel === "add",
        appearancePanelOpen: panel === "appearance",
        handlers,
    };

    const { dock, more, destructive, railAdd } = resolveMainToolbarLayout(ctx, { rail: Boolean(railToolsHost), compact: Boolean(railToolsHost && compactRailTools) });
    const hasMoreCommands = more.length > 0 || destructive.length > 0;
    const moreCommand = { id: "tool-more", label: moreLabel, icon: <Ellipsis />, expands: true, menuId: moreId, active: panel === "more", onClick: (event: ReactMouseEvent<HTMLElement>) => togglePanel("more", event, 192) };
    const dockItems = railToolsHost || !hasMoreCommands ? dock : [...dock, moreCommand];

    // 中央空白起点与主工具栏共用同一份命令解析，避免素材类型和插件节点逐渐分叉。
    const createCommands = useCanvasCreateCommands(ctx, runAddAction);
    const toolbarStyle = { zIndex, "--canvas-rail-popup-right": railPanelAnchor ? `${railPanelAnchor.right}px` : undefined, "--canvas-rail-popup-trigger-top": railPanelAnchor ? `${railPanelAnchor.top}px` : undefined } as CSSProperties;

    return (
        <div
            ref={rootRef}
            data-canvas-no-zoom
            data-rail-popup={railPanelAnchor ? "" : undefined}
            className={`canvas-main-toolbar pointer-events-none absolute flex ${vertical ? "canvas-focus-tool-rail" : "inset-x-[var(--canvas-inset-x)] bottom-[var(--canvas-inset-y)] justify-center"} ${viewControls ? "has-view-controls" : ""} ${railToolsHost ? "is-left-aligned" : ""}`}
            style={toolbarStyle}
            onPointerDownCapture={bringToFront}
            onFocusCapture={bringToFront}
            onWheel={vertical || viewControls ? (event) => event.stopPropagation() : undefined}
        >
            {railToolsHost
                ? createPortal(
                      <>
                          {railAdd ? (
                              <button type="button" className="canvas-workspace-rail-button" aria-expanded={panel === "add"} aria-controls={panel === "add" ? addPanelId : undefined} onClick={railAdd.onClick}>
                                  <GitBranch aria-hidden="true" />
                                  <span>{railAdd.label}</span>
                              </button>
                          ) : null}
                          {hasMoreCommands ? (
                              <button type="button" className="canvas-workspace-rail-button" aria-haspopup="menu" aria-expanded={panel === "more"} aria-controls={panel === "more" ? moreId : undefined} onClick={moreCommand.onClick}>
                                  <LayoutGrid aria-hidden="true" />
                                  <span>{moreLabel}</span>
                              </button>
                          ) : null}
                      </>,
                      railToolsHost,
                  )
                : null}
            <AnimatePresence>{panel === "add" ? <AddNodeMenu id={addPanelId} x={panelX} vertical={vertical} fromRail={Boolean(railPanelAnchor)} label={t("canvasA.createMenu.title")} theme={theme} commands={createCommands} /> : null}</AnimatePresence>

            {viewControls ? (
                <div className="canvas-floating-dock joysee-canvas-dock pointer-events-auto relative" style={canvasDockStyle(theme)}>
                    <FloatingDock ref={dockRef} items={dockItems} variant="toolbar" size="compact" className="joysee-canvas-dock-group" />
                    <span className="joysee-canvas-dock-divider" aria-hidden />
                    {viewSwitch}
                    {viewControls}
                </div>
            ) : (
                <FloatingDock
                    ref={dockRef}
                    items={dockItems}
                    variant="toolbar"
                    vertical={vertical}
                    size={compact || vertical ? "compact" : "default"}
                    className={`canvas-floating-dock pointer-events-auto relative ${vertical ? "canvas-focus-rail-dock" : "canvas-bottom-dock left-[var(--canvas-main-toolbar-shift,0px)] max-w-full"}`}
                    style={canvasDockStyle(theme)}
                />
            )}

            <AnimatePresence>
                {hasMoreCommands && panel === "more" ? (
                    <CanvasToolbarMoreMenu
                        id={moreId}
                        label={moreLabel}
                        x={railPanelAnchor ? undefined : panelX}
                        commands={more}
                        destructive={destructive}
                        onDismiss={() => setPanel(null)}
                        onChoose={(command, event) => {
                            setPanel(null);
                            panelAnchor.current?.focus({ preventScroll: true });
                            command.onClick?.(event);
                        }}
                    />
                ) : null}
            </AnimatePresence>

            <AnimatePresence>
                {panel === "appearance" ? (
                    <motion.div
                        initial={reducedMotion ? false : { opacity: 0, scale: 0.96, y: 4 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={reducedMotion ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, scale: 0.98, y: 2, pointerEvents: "none" }}
                        transition={{ duration: aceternityMotion.duration.enter, ease: aceternityMotion.easing.enter }}
                        className="canvas-toolbar-popup pointer-events-auto absolute bottom-[var(--canvas-dock-popover-offset)] z-[var(--dock-z-popover)] w-[296px] max-w-full"
                        style={vertical || railPanelAnchor ? undefined : { left: panelX || "50%", transformOrigin: "bottom center", x: "-50%" }}
                    >
                        <SpotlightSurface
                            role="region"
                            aria-label={t("canvasC.toolbar.appearance")}
                            spotlightColor={theme.toolbar.itemHover}
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0, transition: { duration: 0 } }}
                            transition={{ duration: aceternityMotion.duration.instant, ease: aceternityMotion.easing.enter }}
                            className="aceternity-floating-panel flex flex-col overflow-hidden rounded-[var(--panel-radius)] border p-2 backdrop-blur-2xl"
                            contentClassName="relative z-[1] min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain thin-scrollbar"
                            data-canvas-wheel-scroll
                            style={{
                                maxHeight: "var(--canvas-toolbar-popup-max-height, calc(100dvh - var(--canvas-inset-y) - var(--canvas-dock-popover-offset) - 12px))",
                                background: theme.spatial.elevated,
                                borderColor: theme.toolbar.border,
                                color: theme.toolbar.item,
                            }}
                            onWheel={(event) => event.stopPropagation()}
                        >
                            <PanelHeading icon={<Palette className="size-4" />} title={t("canvasC.toolbar.appearance")} theme={theme} />
                            <CanvasAppearanceControls
                                appearance={appearance}
                                backgroundMode={backgroundMode}
                                colorTheme={colorTheme}
                                theme={theme}
                                onAppearanceChange={onAppearanceChange}
                                onSaveAppearanceDefault={onSaveAppearanceDefault}
                                onBackgroundModeChange={onBackgroundModeChange}
                            />
                            <div className="mt-2 flex items-center justify-between gap-2 rounded-[var(--dock-item-radius-labeled)] border px-2 py-2" style={{ background: theme.spatial.surface, borderColor: theme.toolbar.border }}>
                                <span className="inline-flex min-w-0 items-center gap-2 text-[var(--fs-caption)] font-semibold">
                                    <Info className="size-3" />
                                    {t("canvasC.toolbar.mediaInfo")}
                                </span>
                                <Switch size="sm" checked={showImageInfo} onChange={onShowImageInfoChange} />
                            </div>
                        </SpotlightSurface>
                    </motion.div>
                ) : null}
            </AnimatePresence>
        </div>
    );
}

function AddNodeMenu({ id, x, vertical, fromRail, label, theme, commands }: { id: string; x: string; vertical: boolean; fromRail: boolean; label: string; theme: CanvasTheme; commands: CanvasCreateCommand[] }) {
    const menuRef = useRef<HTMLDivElement>(null);
    const isPresent = useIsPresent();
    const reducedMotion = useReducedMotion();
    useLayoutEffect(() => {
        if (fromRail) menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    }, [fromRail]);
    return (
        <motion.div
            ref={menuRef}
            id={isPresent ? id : undefined}
            role={fromRail && isPresent ? "dialog" : undefined}
            aria-hidden={!isPresent || undefined}
            aria-label={fromRail && isPresent ? label : undefined}
            initial={reducedMotion ? false : { opacity: 0, scale: 0.96, y: 4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, scale: 0.98, y: 2, pointerEvents: "none" }}
            transition={{
                duration: isPresent ? aceternityMotion.duration.enter : aceternityMotion.duration.exit,
                ease: isPresent ? aceternityMotion.easing.enter : aceternityMotion.easing.exit,
            }}
            className="canvas-toolbar-popup pointer-events-auto absolute bottom-[var(--canvas-dock-popover-offset)] z-[var(--dock-z-popover)] w-[420px] max-w-full"
            style={vertical || fromRail ? undefined : { left: x || "50%", transformOrigin: "bottom center", x: "-50%" }}
        >
            <SpotlightSurface
                spotlightColor={theme.toolbar.itemHover}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, transition: { duration: 0 } }}
                transition={{ duration: aceternityMotion.duration.instant, ease: aceternityMotion.easing.enter }}
                className="aceternity-floating-panel flex flex-col overflow-hidden rounded-[var(--panel-radius)] border p-2 backdrop-blur-2xl"
                contentClassName="relative z-[1] min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain thin-scrollbar"
                data-canvas-wheel-scroll
                style={{ maxHeight: "var(--canvas-toolbar-popup-max-height, calc(100dvh - var(--canvas-inset-y) - var(--canvas-dock-popover-offset) - 12px))", background: theme.spatial.elevated, borderColor: theme.toolbar.border, color: theme.node.text }}
                onWheel={(event) => event.stopPropagation()}
            >
                <CanvasCreateMenu commands={commands} />
            </SpotlightSurface>
        </motion.div>
    );
}

function PanelHeading({ icon, title, theme }: { icon: ReactNode; title: string; theme: CanvasTheme }) {
    return (
        <div className="flex items-center gap-2">
            <span className="grid size-8 shrink-0 place-items-center rounded-[var(--dock-item-radius)] border opacity-75 [&_svg]:size-3.5" style={{ background: theme.spatial.surface, borderColor: theme.toolbar.border }}>
                {icon}
            </span>
            <span className="text-xs font-semibold">{title}</span>
        </div>
    );
}

function getPanelX(root: HTMLDivElement | null, target: HTMLElement, panelWidth: number) {
    if (!root) return "50%";
    const rootBox = root.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    const center = box.left - rootBox.left + box.width / 2;
    // CSS keeps the anchor in bounds when the Agent or viewport resizes an open panel.
    return `clamp(min(50%, ${panelWidth / 2}px), ${center}px, max(50%, calc(100% - ${panelWidth / 2}px)))`;
}
