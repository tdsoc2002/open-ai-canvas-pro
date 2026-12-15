import { useTranslation } from "react-i18next";

import { CanvasSelectionToolbar, type CanvasSelectionToolbarAnchor } from "@/components/canvas/canvas-workspace-overlays";
import { FloatingDock } from "@/components/ui/aceternity/floating-dock";
import { canvasThemes } from "@/lib/canvas-theme";
import { canvasDockStyle } from "@/lib/canvas/canvas-aceternity-style";
import { resolveToolbarEntries, type ToolContext, type ToolbarHandlers } from "@/lib/canvas/tool-registry";
import type { CanvasAlignmentMode } from "@/lib/canvas/canvas-layout";
import { useActiveTheme } from "@/stores/use-theme-store";

type CanvasProjectSelectionToolbarProps = CanvasSelectionToolbarAnchor & {
    selectedVideoCount: number;
    mergingVideos: boolean;
    onAlign: (mode: CanvasAlignmentMode) => void;
    onArrange: (mode: "row" | "column" | "grid" | "flow") => void;
    onCreateStoryboard: () => void;
    onCreateFrame: () => void;
    onCreateReferenceGroup: () => void;
    onBatchConnect: () => void;
    onCompareImages?: () => void;
    onSendSelectionToAgent: () => void;
};

export function CanvasProjectSelectionToolbar({
    bounds,
    containerRef,
    viewport,
    viewportSize,
    selectedVideoCount,
    mergingVideos,
    onAlign,
    onArrange,
    onCreateStoryboard,
    onCreateFrame,
    onCreateReferenceGroup,
    onBatchConnect,
    onCompareImages,
    onSendSelectionToAgent,
}: CanvasProjectSelectionToolbarProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useActiveTheme()];

    const handlers = {
        onAlign,
        onArrange,
        onCreateStoryboard,
        onCreateFrame,
        onCreateReferenceGroup,
        onBatchConnect,
        onCompareImages,
        onSendSelectionToAgent,
    } as Partial<ToolbarHandlers> as ToolbarHandlers;

    const ctx: ToolContext = {
        selectedCount: bounds.count,
        selectedNodeTypes: new Set(),
        selectedVideoCount,
        canvasTool: "move",
        workspaceMode: "professional",
        isProjectLinked: false,
        canUndo: false,
        canRedo: false,
        extractingVideoFrames: false,
        extractingAudio: false,
        trimmingVideo: false,
        mergingVideos,
        addPanelOpen: false,
        appearancePanelOpen: false,
        handlers,
    };

    const items = resolveToolbarEntries("selection", ctx);

    return (
        <CanvasSelectionToolbar bounds={bounds} containerRef={containerRef} viewport={viewport} viewportSize={viewportSize}>
            <FloatingDock items={items} size="compact" className="canvas-floating-dock" style={canvasDockStyle(theme)} ariaLabel={t("canvasPage.selectionToolbar.ariaLabel")} />
        </CanvasSelectionToolbar>
    );
}
