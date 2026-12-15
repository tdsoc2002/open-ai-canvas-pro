import { useEffect, useLayoutEffect, useRef, useState, type AriaAttributes, type AriaRole, type ReactNode, type RefObject } from "react";
import { App } from "antd";
import { AntTooltip as Tooltip } from "@/components/ui/base/tooltip/ant-tooltip";
import { CanvasAnchoredDropdown as Dropdown } from "./canvas-anchored-dropdown";
import type { MenuProps } from "antd";
import { Camera, Check, ChevronDown, ChevronRight, Ellipsis, Palette, SlidersHorizontal, SquareDashed, Wrench } from "@/components/ui/icons";

import { canvasDockStyle } from "@/lib/canvas/canvas-aceternity-style";
import { avoidCanvasNodePanels, canvasNodePanelBounds, canvasToolbarLayoutLevel, observeCanvasOverlayBounds, subscribeCanvasNodePanelBounds, type CanvasOverlayBounds } from "@/lib/canvas/canvas-overlay-layout";
import { canvasThemes } from "@/lib/canvas-theme";
import { resolveNodeToolbarPlacement, resolveToolbarTools, type NodeToolbarGroup, type ToolContext, type ToolbarHandlers } from "@/lib/canvas/tool-registry";
import { subscribeCanvasGraphicsViewportPreview, subscribeCanvasNodeDragPreview } from "@/lib/canvas/canvas-live-viewport";
import type { ImageSplitParams } from "@/lib/canvas/canvas-image-data";
import { useCopyText } from "@/hooks/use-copy-text";
import { nodeGenerationPrompt } from "@/lib/canvas/generation-contract";
import { useActiveTheme } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData, type CanvasWorkspaceMode, type Position, type ViewportTransform } from "@/types/canvas";
import { buildImageToolbarTools } from "./canvas-image-toolbar-tools";
import { CanvasGridSplitPicker } from "./canvas-grid-split-picker";
import { CanvasNineGridPicker } from "./canvas-nine-grid-picker";
import { useCanvasNodeResizeMotion } from "./canvas-node-resize-motion";

type CanvasNodeToolbarProps = {
    node: CanvasNodeData | null;
    viewport: ViewportTransform;
    containerRef: RefObject<HTMLDivElement | null>;
    onKeep: (nodeId: string) => void;
    onLeave: () => void;
    onEditText: (node: CanvasNodeData) => void;
    onOpenDrawing?: (node: CanvasNodeData) => void;
    onDecreaseFont: (node: CanvasNodeData) => void;
    onIncreaseFont: (node: CanvasNodeData) => void;
    onToggleDialog: (node: CanvasNodeData) => void;
    dialogOpen?: boolean;
    onAnnotate: (node: CanvasNodeData) => void;
    onAnnotationEdit: (node: CanvasNodeData) => void;
    onTextEdit: (node: CanvasNodeData) => void;
    onGenerateImage: (node: CanvasNodeData) => void;
    onUpload: (node: CanvasNodeData) => void;
    onDownload: (node: CanvasNodeData) => void;
    onDownloadSubtitles?: (node: CanvasNodeData) => void;
    onSaveAsset: (node: CanvasNodeData) => void;
    onRegionEdit: (node: CanvasNodeData) => void;
    onRemoveBackground: (node: CanvasNodeData) => void;
    onLayerDecomposition: (node: CanvasNodeData) => void;
    onEmotion: (node: CanvasNodeData) => void;
    onPortraitTexture: (node: CanvasNodeData) => void;
    onCrop: (node: CanvasNodeData) => void;
    onCreateEditCopy?: (node: CanvasNodeData) => void;
    onRotateImage?: (node: CanvasNodeData, direction: -1 | 0 | 1) => void;
    rotatingImage?: boolean;
    onSplit: (node: CanvasNodeData, params: ImageSplitParams) => void;
    onUpscale: (node: CanvasNodeData) => void;
    onSuperResolve?: (node: CanvasNodeData) => void;
    onAngle: (node: CanvasNodeData) => void;
    onLighting: (node: CanvasNodeData) => void;
    onPanorama: (node: CanvasNodeData) => void;
    onPrevis?: (node: CanvasNodeData) => void;
    onViewImage: (node: CanvasNodeData) => void;
    onViewVideo?: (node: CanvasNodeData) => void;
    onSendVideoToAgent?: (node: CanvasNodeData) => void;
    onExtractVideoFrames: (node: CanvasNodeData) => void;
    onExtractAudioFromVideo: (node: CanvasNodeData) => void;
    onUpgradeVideoDraft?: (node: CanvasNodeData) => void;
    onRemakeVideo?: (node: CanvasNodeData) => void;
    onTrimVideoSegments: (node: CanvasNodeData) => void;
    onEnhanceVideo?: (node: CanvasNodeData) => void;
    onDepthVideo?: (node: CanvasNodeData) => void;
    onEraseVideoSubtitles?: (node: CanvasNodeData) => void;
    onEraseVideoSubtitleRegion?: (node: CanvasNodeData) => void;
    onVersions?: (node: CanvasNodeData) => void;
    onAdoptToDrama?: (node: CanvasNodeData) => void;
    onRefreshFromDrama?: (node: CanvasNodeData) => void;
    extractingVideoFrames: boolean;
    extractingAudio: boolean;
    trimmingVideo: boolean;
    onReversePrompt: (node: CanvasNodeData) => void;
    onRetry: (node: CanvasNodeData) => void;
    onToggleFreeResize: (node: CanvasNodeData) => void;
    onToggleLocked: (node: CanvasNodeData) => void;
    onDelete: (node: CanvasNodeData) => void;
    onNineGrid: (node: CanvasNodeData, toolId: number, label: string, icon: string) => void;
    workspaceMode?: CanvasWorkspaceMode;
};

type ToolbarTool = {
    section?: string;
    description?: string;
    id: string;
    label: string;
    icon: ReactNode;
    onClick: () => void;
    group: NodeToolbarGroup;
    order: number;
    active?: boolean;
    danger?: boolean;
    disabled?: boolean;
};

export function CanvasNodeToolbar({
    node,
    viewport,
    containerRef,
    onKeep,
    onLeave,
    onEditText,
    onOpenDrawing,
    onDecreaseFont,
    onIncreaseFont,
    onToggleDialog,
    dialogOpen = false,
    onAnnotate,
    onAnnotationEdit,
    onTextEdit,
    onGenerateImage,
    onUpload,
    onDownload,
    onDownloadSubtitles,
    onSaveAsset,
    onRegionEdit,
    onRemoveBackground,
    onLayerDecomposition,
    onEmotion,
    onPortraitTexture,
    onCrop,
    onCreateEditCopy,
    onRotateImage,
    rotatingImage = false,
    onSplit,
    onUpscale,
    onSuperResolve,
    onAngle,
    onLighting,
    onPanorama,
    onPrevis,
    onViewImage,
    onViewVideo,
    onSendVideoToAgent,
    onExtractVideoFrames,
    onExtractAudioFromVideo,
    onUpgradeVideoDraft,
    onRemakeVideo,
    onTrimVideoSegments,
    onEnhanceVideo,
    onDepthVideo,
    onEraseVideoSubtitles,
    onEraseVideoSubtitleRegion,
    onVersions,
    onAdoptToDrama,
    onRefreshFromDrama,
    extractingVideoFrames,
    extractingAudio,
    trimmingVideo,
    onReversePrompt,
    onRetry,
    onToggleFreeResize,
    onToggleLocked,
    onDelete,
    onNineGrid,
    workspaceMode = "professional",
}: CanvasNodeToolbarProps) {
    const [openMenuId, setOpenMenuId] = useState<string | null>(null);
    const [containerWidth, setContainerWidth] = useState(1000);
    const [layoutLevel, setLayoutLevel] = useState(0);
    const measuredToolbarWidths = useRef<number[]>([0, 0, 0]);
    const toolbarSize = useRef({ width: 0, height: 44 });
    const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null);
    const toolbarRef = useRef<HTMLDivElement>(null);
    const { message } = App.useApp();
    const copyText = useCopyText();
    const themeName = useActiveTheme();
    const theme = canvasThemes[themeName];
    const simpleMode = workspaceMode === "simple";
    const resizeMotion = useCanvasNodeResizeMotion();

    useEffect(() => {
        setOpenMenuId(null);
    }, [node?.id]);

    useEffect(() => {
        measuredToolbarWidths.current = [0, 0, 0];
        setLayoutLevel(0);
    }, [node?.id, workspaceMode]);

    useLayoutEffect(() => {
        const container = containerRef.current;
        if (!node || !container) {
            setAnchor(null);
            return;
        }
        const element = container.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(node.id)}"]`);
        if (!element) {
            setAnchor(null);
            return;
        }
        let disposed = false;
        let queued = false;
        let liveViewport = viewport;
        let liveDragOffset: Position | null = null;
        let availableBounds: CanvasOverlayBounds | undefined;
        const update = () => {
            if (!availableBounds) return;
            const { width: toolbarWidth, height: toolbarHeight } = toolbarSize.current;
            // 视口预览帧已经修改了世界层 transform；直接用节点世界坐标计算，
            // 避免随后读取 getBoundingClientRect() 强制同步布局。
            const scale = Math.max(liveViewport.k, 0.05);
            const offsetX = liveDragOffset?.x || 0;
            const offsetY = liveDragOffset?.y || 0;
            const visualNode = resizeMotion?.resolveNode(node) || node;
            const nodeLeft = liveViewport.x + (visualNode.position.x + offsetX) * scale;
            const nodeTop = liveViewport.y + (visualNode.position.y + offsetY) * scale;
            const nodeWidth = visualNode.width * scale;
            const preferredLeft = nodeLeft + nodeWidth / 2;
            const halfToolbar = toolbarWidth / 2;
            const preferredAnchorLeft = Math.min(Math.max(preferredLeft, availableBounds.left + halfToolbar), Math.max(availableBounds.left + halfToolbar, availableBounds.right - halfToolbar));
            const hasBatchHeader = Boolean(visualNode.metadata?.isBatchRoot && ((visualNode.metadata.batchChildIds?.length || 0) > 1 || visualNode.metadata.imageLayerGroup));
            const above = nodeTop - (hasBatchHeader ? 40 : 30);
            const preferredAnchorTop = Math.max(availableBounds.top + toolbarHeight, Math.min(above, availableBounds.bottom));
            // 面板在定位时发布矩形；这里不读取 DOM，可在实时平移和尺寸收敛后继续避让。
            const { left, top } = avoidCanvasNodePanels({ left: preferredAnchorLeft, top: preferredAnchorTop }, { width: toolbarWidth, height: toolbarHeight }, availableBounds, canvasNodePanelBounds(container));
            if (toolbarRef.current) {
                toolbarRef.current.style.transform = `translate3d(${left}px, ${top}px, 0)`;
                return;
            }
            setAnchor((current) => (current?.left === left && current.top === top ? current : { left, top }));
        };
        const scheduleUpdate = (nextViewport?: ViewportTransform) => {
            if (nextViewport) liveViewport = nextViewport;
            if (queued || disposed) return;
            queued = true;
            queueMicrotask(() => {
                queued = false;
                if (!disposed) update();
            });
        };
        const layout = () => {
            if (!availableBounds) return;
            const availableWidth = Math.max(0, availableBounds.right - availableBounds.left);
            setLayoutLevel(canvasToolbarLayoutLevel(availableWidth, measuredToolbarWidths.current, layoutLevel));
            setContainerWidth(availableWidth);
            scheduleUpdate();
        };
        const resizeObserver = new ResizeObserver(([entry]) => {
            const box = entry.borderBoxSize[0];
            toolbarSize.current = { width: box.inlineSize, height: box.blockSize };
            const dock = entry.target.firstElementChild;
            if (dock) measuredToolbarWidths.current[layoutLevel] = dock.scrollWidth;
            layout();
        });
        if (toolbarRef.current) resizeObserver.observe(toolbarRef.current);
        const stopBounds = observeCanvasOverlayBounds(container, (bounds) => {
            availableBounds = bounds;
            layout();
        });
        const unsubscribePanels = subscribeCanvasNodePanelBounds(container, () => scheduleUpdate());
        const unsubscribeViewport = subscribeCanvasGraphicsViewportPreview(container, scheduleUpdate);
        const unsubscribeResize = resizeMotion?.subscribeNode(node.id, () => scheduleUpdate());
        const unsubscribeDrag = subscribeCanvasNodeDragPreview(container, (preview) => {
            liveDragOffset = preview?.nodeIds.has(node.id) ? { x: preview.x, y: preview.y } : null;
            scheduleUpdate();
        });
        return () => {
            disposed = true;
            resizeObserver.disconnect();
            stopBounds();
            unsubscribePanels();
            unsubscribeViewport();
            unsubscribeResize?.();
            unsubscribeDrag();
        };
    }, [anchor === null, containerRef, layoutLevel, node, resizeMotion, viewport.k, viewport.x, viewport.y]);

    if (!node || !anchor) return null;

    const isImage = node.type === CanvasNodeType.Image;
    const isVideo = node.type === CanvasNodeType.Video;
    const isAudio = node.type === CanvasNodeType.Audio;
    const isMedia = isImage || isVideo || isAudio;
    const hasImage = isImage && Boolean(node.metadata?.content);
    const copyImagePrompt = (target: CanvasNodeData) => {
        const prompt = nodeGenerationPrompt(target).trim();
        if (!prompt) {
            message.warning("暂无可复制的提示词");
            return;
        }
        copyText(prompt, "提示词已复制");
    };
    const imageTools = buildImageToolbarTools(node, {
        onUpload,
        onToggleFreeResize,
        onAnnotate,
        onAnnotationEdit,
        onTextEdit,
        onRegionEdit,
        onRemoveBackground,
        onLayerDecomposition,
        onEmotion,
        onPortraitTexture,
        onCrop,
        onUpscale,
        onSuperResolve,
        onAngle,
        onLighting,
        onPanorama,
        onPrevis,
        onViewImage,
        onCopyPrompt: copyImagePrompt,
        onReversePrompt,
    });

    // 构建 ToolContext——供注册表解析工具
    const nodeHoverHandlers = {
        onNodeDelete: onDelete,
        onNodeRetry: onRetry,
        onNodeEditText: onEditText,
        onNodeOpenDrawing: onOpenDrawing,
        onNodeDecreaseFont: onDecreaseFont,
        onNodeIncreaseFont: onIncreaseFont,
        onNodeToggleDialog: onToggleDialog,
        onNodeAnnotate: onAnnotate,
        onNodeGenerateImage: onGenerateImage,
        onNodeUpload: onUpload,
        onNodeDownload: onDownload,
        onNodeSaveAsset: onSaveAsset,
        onNodeRegionEdit: onRegionEdit,
        onNodeRemoveBackground: onRemoveBackground,
        onNodeEmotion: onEmotion,
        onNodePortraitTexture: onPortraitTexture,
        onNodeCrop: onCrop,
        onNodeCreateEditCopy: onCreateEditCopy,
        onNodeRotateImage: onRotateImage,
        onNodeSplit: (target) => onSplit(target, { rows: 2, columns: 2 }),
        onNodeUpscale: onUpscale,
        onNodeSuperResolve: onSuperResolve,
        onNodeAngle: onAngle,
        onNodeViewImage: onViewImage,
        onNodeViewVideo: onViewVideo,
        onNodeSendVideoToAgent: onSendVideoToAgent,
        onNodeExtractVideoFrames: onExtractVideoFrames,
        onNodeExtractAudioFromVideo: onExtractAudioFromVideo,
        onNodeUpgradeVideoDraft: onUpgradeVideoDraft,
        onNodeRemakeVideo: onRemakeVideo,
        onNodeTrimVideoSegments: onTrimVideoSegments,
        onNodeEnhanceVideo: onEnhanceVideo,
        onNodeDepthVideo: onDepthVideo,
        onNodeEraseVideoSubtitles: onEraseVideoSubtitles,
        onNodeEraseVideoSubtitleRegion: onEraseVideoSubtitleRegion,
        onNodeReversePrompt: onReversePrompt,
        onNodeToggleFreeResize: onToggleFreeResize,
        onNodeDownloadSubtitles: onDownloadSubtitles,
        onNodeVersions: onVersions,
        onNodeToggleLocked: onToggleLocked,
        onNodeCopyPrompt: copyImagePrompt,
        onNodeAdoptToDrama: onAdoptToDrama,
        onNodeRefreshFromDrama: onRefreshFromDrama,
    } as Partial<ToolbarHandlers> as ToolbarHandlers;

    const nodeHoverCtx: ToolContext = {
        selectedCount: 0,
        selectedNodeTypes: new Set(),
        selectedVideoCount: 0,
        canvasTool: "move",
        workspaceMode: workspaceMode || "professional",
        isProjectLinked: false,
        canUndo: false,
        canRedo: false,
        node,
        nodeMetadata: node.metadata,
        dialogOpen,
        extractingVideoFrames,
        extractingAudio,
        trimmingVideo,
        rotatingImage,
        mergingVideos: false,
        addPanelOpen: false,
        appearancePanelOpen: false,
        handlers: nodeHoverHandlers,
    };

    // 注册表统一提供动作合同、适用性和节点 Dock 层级。
    const registryTools = resolveToolbarTools("node-hover", nodeHoverCtx);
    const registryToolbarTools: ToolbarTool[] = registryTools.map((tool) => {
        const placement = resolveNodeToolbarPlacement(tool, nodeHoverCtx);
        return {
            id: tool.id,
            label: tool.displayLabel ? (typeof tool.displayLabel === "function" ? tool.displayLabel(nodeHoverCtx) : tool.displayLabel) : typeof tool.label === "function" ? tool.label(nodeHoverCtx) : tool.label,
            icon: typeof tool.icon === "function" ? tool.icon(nodeHoverCtx) : tool.icon,
            group: placement.group,
            order: placement.order,
            section: tool.nodeToolbar?.section,
            description: tool.nodeToolbar?.description,
            active: tool.active?.(nodeHoverCtx),
            danger: tool.danger,
            disabled: tool.disabled?.(nodeHoverCtx),
            onClick: () => tool.run(nodeHoverCtx),
        };
    });
    const availableImageTools = !hasImage && isImage && node.metadata?.storageKey ? imageTools.filter((tool) => tool.id === "view") : hasImage ? imageTools : [];
    const allTools: ToolbarTool[] = simpleMode ? registryToolbarTools : [...registryToolbarTools, ...availableImageTools];
    const compact = layoutLevel >= 1;
    const narrow = layoutLevel >= 2;
    const inGroup = (group: NodeToolbarGroup) => allTools.filter((tool) => tool.group === group).sort(compareToolbarTools);
    const primary = inGroup("primary");
    const primaryTools = narrow
        ? primary.filter((tool, index) => index === 0 || tool.id === "superResolve" || tool.id === "enhanceVideo" || tool.id === "rotateClockwise" || tool.id === "rotateCounterclockwise" || tool.id === "eraseVideoSubtitles" || tool.id === "remakeVideo")
        : primary;
    const adjustTools = compact ? [] : inGroup("adjust");
    const cameraTools = compact ? [] : inGroup("camera");
    const showImagePresets = hasImage && !simpleMode;
    const processing = compact ? [...inGroup("adjust"), ...inGroup("camera"), ...inGroup("process")] : inGroup("process");
    const processTools = isVideo ? [] : processing;
    const workspaceTools = narrow ? [] : inGroup("workspace");
    const utilityTools = narrow ? [] : inGroup("utility");
    const moreTools = [...(isVideo ? processing : []), ...(narrow ? [...primary.filter((tool) => !primaryTools.includes(tool)), ...inGroup("workspace"), ...inGroup("utility")] : []), ...inGroup("more")];
    const hasEditingTools = Boolean(primaryTools.length || adjustTools.length || cameraTools.length || showImagePresets || processTools.length);
    const processMenuLabel = compact ? "工具" : isImage ? "图片工具" : isAudio ? "音频工具" : "文本调整";
    const handleMenuOpenChange = (menuId: string, open: boolean) => {
        setOpenMenuId((current) => (open ? menuId : current === menuId ? null : current));
        if (open) onKeep(node.id);
        else if (!toolbarRef.current?.contains(document.activeElement)) onLeave();
    };
    const dockStyle = canvasDockStyle(theme, theme.node.text);
    const moreMenu = moreTools.length > 0 && <NodeDockMenuButton menuId="more" label="更多" icon={<Ellipsis className="size-3.5" />} tools={moreTools} openMenuId={openMenuId} onOpenChange={handleMenuOpenChange} iconOnly={!isVideo || narrow} />;
    const hasLeadingTools = hasEditingTools || workspaceTools.length > 0 || (isVideo && Boolean(moreMenu));
    const hasTrailingTools = utilityTools.length > 0 || (!isVideo && Boolean(moreMenu));

    return (
        <div
            ref={toolbarRef}
            data-popover-anchor-container
            className="canvas-node-toolbar absolute z-[var(--z-node-toolbar)] -translate-x-1/2 -translate-y-full"
            style={{ left: 0, top: 0, transform: `translate3d(${anchor.left}px, ${anchor.top}px, 0)`, width: "max-content", maxWidth: containerWidth, color: theme.node.text }}
            onMouseEnter={() => onKeep(node.id)}
            onMouseLeave={() => {
                if (!openMenuId) onLeave();
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            data-canvas-no-zoom
            onKeyDown={(event) => event.stopPropagation()}
            onFocus={() => onKeep(node.id)}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget) && !openMenuId) onLeave();
            }}
        >
            <div
                role="toolbar"
                aria-label="节点快捷工具"
                className="canvas-node-toolbar-dock flex h-11 max-w-full items-center gap-0.5 overflow-visible rounded-[var(--dock-radius-tight)] border px-2 backdrop-blur-2xl"
                style={{ ...dockStyle, borderColor: "color-mix(in srgb, currentColor 8%, transparent)" }}
            >
                {primaryTools.map((tool) => {
                    const iconOnly = narrow || (isVideo && compact);
                    if (tool.id !== "eraseVideoSubtitles") return <NodeDockToolButton key={tool.id} tool={tool} iconOnly={iconOnly} />;
                    return (
                        <NodeDockMenuButton
                            key={tool.id}
                            menuId={tool.id}
                            label={tool.label}
                            icon={tool.icon}
                            iconOnly={iconOnly}
                            disabled={tool.disabled}
                            openMenuId={openMenuId}
                            onOpenChange={handleMenuOpenChange}
                            tools={[
                                { ...tool, id: "smartEraseSubtitles", label: "智能去字幕", disabled: !onEraseVideoSubtitles, description: onEraseVideoSubtitles ? undefined : "管理员尚未启用智能去字幕模型" },
                                {
                                    ...tool,
                                    id: "regionEraseSubtitles",
                                    label: "框选去字幕",
                                    icon: <SquareDashed className="size-3.5" />,
                                    disabled: !onEraseVideoSubtitleRegion,
                                    description: onEraseVideoSubtitleRegion ? undefined : "管理员尚未启用框选去字幕模型",
                                    onClick: () => onEraseVideoSubtitleRegion?.(node),
                                },
                            ]}
                        />
                    );
                })}
                {/* 直接编辑类（primary）与生成/调整菜单分组，长工具条更易扫读。 */}
                {primaryTools.length > 0 && (adjustTools.length || cameraTools.length || showImagePresets || processTools.length) ? <span aria-hidden className="aceternity-dock-separator mx-1 h-5 w-px shrink-0" /> : null}
                {adjustTools.length ? <NodeDockMenuButton menuId="adjust" label="画面调整" icon={<Palette className="size-3.5" />} tools={adjustTools} openMenuId={openMenuId} onOpenChange={handleMenuOpenChange} /> : null}
                {cameraTools.length ? <NodeDockMenuButton menuId="camera" label="镜头" icon={<Camera className="size-3.5" />} tools={cameraTools} openMenuId={openMenuId} onOpenChange={handleMenuOpenChange} /> : null}
                {showImagePresets ? <CanvasNineGridPicker toolbar iconOnly={compact} open={openMenuId === "sheet"} onOpenChange={(open) => handleMenuOpenChange("sheet", open)} onSelect={(id, label, icon) => onNineGrid(node, id, label, icon)} /> : null}
                {processTools.length ? (
                    <NodeDockMenuButton
                        menuId="process"
                        label={processMenuLabel}
                        icon={isMedia ? <Wrench className="size-3.5" /> : <SlidersHorizontal className="size-3.5" />}
                        tools={processTools}
                        openMenuId={openMenuId}
                        onOpenChange={handleMenuOpenChange}
                        split={hasImage && !simpleMode ? { node, onSplit } : undefined}
                    />
                ) : null}
                {hasEditingTools && workspaceTools.length ? <span aria-hidden className="aceternity-dock-separator mx-1 h-5 w-px shrink-0" /> : null}
                {workspaceTools.map((tool) => (
                    <NodeDockToolButton key={tool.id} tool={tool} />
                ))}
                {isVideo ? moreMenu : null}
                {hasLeadingTools && hasTrailingTools ? <span aria-hidden className="aceternity-dock-separator mx-1 h-5 w-px shrink-0" /> : null}
                {utilityTools.map((tool) => (
                    <NodeDockToolButton key={tool.id} tool={tool} iconOnly />
                ))}
                {!isVideo ? moreMenu : null}
            </div>
        </div>
    );
}

function NodeDockToolButton({ tool, iconOnly = false }: { tool: ToolbarTool; iconOnly?: boolean }) {
    const showActiveStyle = tool.active && !(tool.id === "edit" && tool.group === "workspace");
    return (
        // 默认 250px 宽度会把“名称：说明”折成两行，放宽到 360px 让常见说明单行显示。
        <Tooltip title={tool.description ? `${tool.label}：${tool.description}` : tool.label} styles={{ root: { maxWidth: 360 } }}>
            <button
                type="button"
                className={`aceternity-dock-command is-labeled pointer-events-auto inline-flex h-8 shrink-0 items-center justify-center gap-2 rounded-[var(--dock-item-radius)] outline-none ${iconOnly ? "w-8 px-0" : "px-2"} ${showActiveStyle ? "is-active" : ""} ${tool.danger ? "is-danger" : ""}`}
                aria-label={tool.label}
                aria-pressed={tool.active}
                disabled={tool.disabled}
                onClick={tool.onClick}
            >
                <span className="grid size-3.5 shrink-0 place-items-center">{tool.icon}</span>
                {!iconOnly ? <span className="inline-flex h-4 items-center whitespace-nowrap text-[var(--fs-label)] font-medium leading-none">{tool.label}</span> : null}
            </button>
        </Tooltip>
    );
}

function compareToolbarTools(left: ToolbarTool, right: ToolbarTool) {
    if (left.danger !== right.danger) return left.danger ? 1 : -1;
    return left.order - right.order;
}

const firstEnabledMenuItem = '[role^="menuitem"]:not([aria-disabled="true"])';

function NodeDockMenuButton({
    menuId,
    label,
    icon,
    tools,
    openMenuId,
    onOpenChange,
    placement = "bottomLeft",
    iconOnly = false,
    disabled,
    split,
}: {
    menuId: string;
    label: string;
    icon: ReactNode;
    tools: ToolbarTool[];
    openMenuId: string | null;
    onOpenChange: (menuId: string, open: boolean) => void;
    placement?: "bottomLeft" | "bottom" | "bottomRight" | "topLeft" | "top" | "topRight";
    iconOnly?: boolean;
    disabled?: boolean;
    split?: { node: CanvasNodeData; onSplit: (node: CanvasNodeData, params: ImageSplitParams) => void };
}) {
    const open = !disabled && openMenuId === menuId;
    const triggerRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const keyboardOpen = useRef(false);
    const [splitPanelOpen, setSplitPanelOpen] = useState(false);
    useEffect(() => {
        if (!open) {
            setSplitPanelOpen(false);
            return;
        }
        const frame = requestAnimationFrame(() => {
            if (keyboardOpen.current) menuRef.current?.querySelector<HTMLElement>(firstEnabledMenuItem)?.focus();
            else triggerRef.current?.focus();
            keyboardOpen.current = false;
        });
        return () => cancelAnimationFrame(frame);
    }, [open]);
    useLayoutEffect(() => {
        if (!open || !splitPanelOpen) return;
        const menu = menuRef.current;
        const picker = menu?.querySelector<HTMLElement>(".canvas-grid-split-picker");
        if (!menu || !picker) return;
        let frame = 0;
        const placePicker = () => {
            frame = 0;
            const anchor = menu.getBoundingClientRect();
            const width = picker.offsetWidth;
            const height = picker.offsetHeight;
            const gap = 4;
            const inset = 12;
            const preferredLeft = anchor.right + gap + width <= window.innerWidth - inset ? anchor.right + gap : anchor.left - width - gap;
            const left = Math.max(inset, Math.min(preferredLeft, window.innerWidth - width - inset));
            const top = Math.max(inset, Math.min(anchor.top, window.innerHeight - height - inset));
            picker.style.left = `${left - anchor.left}px`;
            picker.style.top = `${top - anchor.top}px`;
        };
        const schedule = () => {
            if (!frame) frame = requestAnimationFrame(placePicker);
        };
        const resizeObserver = new ResizeObserver(schedule);
        resizeObserver.observe(menu);
        resizeObserver.observe(picker);
        const popup = menu.closest(".ant-dropdown");
        const positionObserver = new MutationObserver(schedule);
        if (popup) positionObserver.observe(popup, { attributes: true, attributeFilter: ["style"] });
        window.addEventListener("resize", schedule);
        window.addEventListener("scroll", schedule, true);
        placePicker();
        picker.querySelector("button")?.focus({ preventScroll: true });
        return () => {
            if (frame) cancelAnimationFrame(frame);
            resizeObserver.disconnect();
            positionObserver.disconnect();
            window.removeEventListener("resize", schedule);
            window.removeEventListener("scroll", schedule, true);
        };
    }, [open, splitPanelOpen]);
    const sections = new Map<string, ToolbarTool[]>();
    for (const tool of tools) {
        const section = tool.danger ? "危险操作" : tool.section || "常用操作";
        const group = sections.get(section);
        if (group) group.push(tool);
        else sections.set(section, [tool]);
    }
    const orderedSections = [...sections].sort(([left], [right]) => Number(left === "危险操作") - Number(right === "危险操作"));
    const items: MenuProps["items"] = [];
    orderedSections.forEach(([section, entries], sectionIndex) => {
        if (sectionIndex > 0) {
            items.push({ type: "divider", key: `divider-${section}` });
        }
        for (const tool of entries) {
            const isSplit = Boolean(split && tool.id === "split");
            const accessibility: AriaAttributes & { role: AriaRole } = {
                role: tool.active === undefined ? "menuitem" : "menuitemcheckbox",
                "aria-checked": tool.active,
                "aria-description": tool.description,
                "aria-haspopup": isSplit ? "dialog" : undefined,
                "aria-expanded": isSplit ? splitPanelOpen : undefined,
            };
            items.push({
                key: tool.id,
                ...accessibility,
                label: (
                    <span className="canvas-node-action-menu-row">
                        <span aria-hidden className="canvas-node-action-menu-icon">
                            {tool.icon}
                        </span>
                        <span className="canvas-node-action-menu-text">{tool.label}</span>
                        {tool.active ? <Check aria-hidden className="canvas-node-action-menu-end" /> : isSplit ? <ChevronRight aria-hidden className="canvas-node-action-menu-end is-chevron" /> : null}
                    </span>
                ),
                disabled: tool.disabled,
                danger: tool.danger,
                onClick: (info) => {
                    if (isSplit) {
                        info.domEvent.preventDefault();
                        info.domEvent.stopPropagation();
                        setSplitPanelOpen((current) => !current);
                        return;
                    }
                    onOpenChange(menuId, false);
                    tool.onClick();
                },
            });
        }
    });
    return (
        <Dropdown
            disabled={disabled}
            open={open}
            trigger={["click"]}
            placement={placement}
            autoAdjustOverflow
            // rc-trigger preserves the placement offset while shifting. Use measured
            // padding for the gap so either flipped placement stays inside the viewport.
            align={{ offset: [0, 0], overflow: { adjustX: true, adjustY: true, shiftX: 68, shiftY: 12 } }}
            styles={{ root: { paddingBlock: 8 } }}
            onOpenChange={(nextOpen, info) => {
                if (info.source === "trigger") onOpenChange(menuId, nextOpen);
            }}
            menu={{ items, "aria-label": label }}
            autoFocus
            popupRender={(menu) => (
                <div
                    ref={menuRef}
                    className={`canvas-node-toolbar-menu canvas-node-toolbar-menu-actions${split ? " canvas-node-toolbar-menu-split" : ""}`}
                    data-canvas-no-zoom
                    data-canvas-wheel-scroll
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                    onKeyDownCapture={(event) => {
                        if (event.key === "Escape") {
                            event.preventDefault();
                            event.stopPropagation();
                            if (splitPanelOpen) {
                                setSplitPanelOpen(false);
                                menuRef.current?.querySelector<HTMLElement>('[aria-haspopup="dialog"]')?.focus({ preventScroll: true });
                                return;
                            }
                            triggerRef.current?.focus();
                            onOpenChange(menuId, false);
                        }
                    }}
                    onKeyDown={(event) => event.stopPropagation()}
                >
                    <div className="canvas-node-toolbar-menu-stack">{menu}</div>
                    {splitPanelOpen && split ? (
                        <CanvasGridSplitPicker
                            onPick={(params) => {
                                setSplitPanelOpen(false);
                                onOpenChange(menuId, false);
                                split.onSplit(split.node, params);
                            }}
                        />
                    ) : null}
                </div>
            )}
        >
            <button
                ref={triggerRef}
                type="button"
                className={`aceternity-dock-command is-labeled pointer-events-auto inline-flex h-8 shrink-0 items-center justify-center rounded-[var(--dock-item-radius)] outline-none ${iconOnly ? "w-8 gap-2 px-0" : "gap-1 pl-2 pr-2"}`}
                aria-label={label}
                aria-expanded={open}
                aria-haspopup="menu"
                disabled={disabled}
                title={label}
                onKeyDown={(event) => {
                    if (event.key === "ArrowDown") {
                        event.preventDefault();
                        if (open) menuRef.current?.querySelector<HTMLElement>(firstEnabledMenuItem)?.focus();
                        else {
                            keyboardOpen.current = true;
                            onOpenChange(menuId, true);
                        }
                    }
                    if (event.key === "Escape" && open) {
                        event.preventDefault();
                        event.stopPropagation();
                        onOpenChange(menuId, false);
                    }
                }}
            >
                <span className="grid size-3.5 shrink-0 place-items-center">{icon}</span>
                {!iconOnly ? (
                    <>
                        <span className="ml-0.5 inline-flex h-4 items-center whitespace-nowrap text-[var(--fs-label)] font-medium leading-none">{label}</span>
                        <ChevronDown className="canvas-node-toolbar-chevron size-3 shrink-0" aria-hidden />
                    </>
                ) : null}
            </button>
        </Dropdown>
    );
}
