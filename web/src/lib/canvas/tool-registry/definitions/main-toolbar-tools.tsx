import { PanelsTopLeft, Eraser, FolderOpen, PersonStanding, Plus, Redo2, Undo2 } from "@/components/ui/icons";

import { registerToolbarTools, type ToolDefinition } from "@/lib/canvas/tool-registry";
import type { CanvasToolMode } from "@/types/canvas";

const canvasSelectionIcon = (
    <svg viewBox="0 0 24 24" data-icon="canvas-select" aria-hidden="true" focusable="false">
        <path
            fill="currentColor"
            stroke="none"
            d="M5.3 3.2a.8.8 0 0 0-1.1.9l3.1 15.3a.8.8 0 0 0 1.4.4l3.2-4.2 3.9 4.5a1 1 0 0 0 1.4.1l1.1-1a1 1 0 0 0 .1-1.4l-3.8-4.4 5.2-1.3a.8.8 0 0 0 .2-1.5L5.3 3.2Z"
        />
    </svg>
);

const canvasPanIcon = (
    <svg viewBox="0 0 24 24" data-icon="canvas-pan" aria-hidden="true" focusable="false">
        <path
            fill="currentColor"
            stroke="none"
            d="M7.6 18.8v-.4c0-1.1-.4-2.1-1.2-3l-2.5-2.9a1.9 1.9 0 0 1 2.8-2.5l1.5 1.6V6.7a1.9 1.9 0 0 1 3.8 0V4.9a1.9 1.9 0 0 1 3.8 0v1.8a1.9 1.9 0 0 1 3.8 0v6c0 3.2-1.9 4.2-1.9 5.7v.4H7.6ZM9 20.2h7.4a1.1 1.1 0 1 1 0 2.2H9a1.1 1.1 0 1 1 0-2.2Z"
        />
    </svg>
);

const canvasModeOptions = [
    { id: "box-select", label: "区域选择", icon: canvasSelectionIcon, value: "box-select" },
    { id: "move", label: "抓手工具", icon: canvasPanIcon, value: "move" },
];

export const mainToolbarTools: ToolDefinition[] = [
    {
        id: "tool-workspace",
        toolbar: "main",
        category: "navigation",
        label: "工作区",
        icon: <PanelsTopLeft />,
        defaultVisible: true,
        defaultOrder: 65,
        run: (ctx) => ctx.handlers.onOpenWorkspace?.(),
    },
    {
        id: "tool-canvas-mode",
        toolbar: "main",
        category: "navigation",
        label: (ctx) => (ctx.singleCanvasModeButton ? "抓手工具" : "抓手 / 框选"),
        icon: (ctx) => (ctx.singleCanvasModeButton && ctx.canvasTool === "move" ? canvasPanIcon : canvasSelectionIcon),
        defaultVisible: true,
        defaultOrder: 10,
        active: (ctx) => ctx.canvasTool === "move",
        switchGroup: {
            when: (ctx) => !ctx.singleCanvasModeButton,
            value: (ctx) => ctx.canvasTool,
            options: canvasModeOptions,
            onChange: (ctx, value) => ctx.handlers.onToolChange(value as CanvasToolMode),
        },
        run: (ctx) => ctx.handlers.onToolChange(ctx.canvasTool === "move" ? "box-select" : "move"),
    },
    {
        id: "tool-undo",
        toolbar: "main",
        category: "history",
        label: "撤销",
        icon: <Undo2 />,
        defaultVisible: true,
        defaultOrder: 30,
        disabled: (ctx) => !ctx.canUndo,
        run: (ctx) => ctx.handlers.onUndo(),
    },
    {
        id: "tool-redo",
        toolbar: "main",
        category: "history",
        label: "重做",
        icon: <Redo2 />,
        defaultVisible: true,
        defaultOrder: 40,
        disabled: (ctx) => !ctx.canRedo,
        run: (ctx) => ctx.handlers.onRedo(),
    },
    {
        id: "tool-add",
        toolbar: "main",
        category: "create",
        label: "添加节点",
        icon: <Plus />,
        defaultVisible: true,
        defaultOrder: 20,
        expands: true,
        active: (ctx) => ctx.addPanelOpen,
        run: (ctx, event) => ctx.handlers.onToggleAddPanel(event!),
    },
    {
        id: "tool-assets",
        toolbar: "main",
        category: "resource",
        label: "素材库",
        icon: <FolderOpen />,
        defaultVisible: true,
        defaultOrder: 25,
        applicable: (ctx) => !ctx.isProjectLinked,
        run: (ctx) => ctx.handlers.onOpenMyAssets(),
    },
    {
        id: "tool-pose-library",
        toolbar: "main",
        category: "resource",
        label: "姿势库",
        icon: <PersonStanding />,
        defaultVisible: true,
        defaultOrder: 62,
        applicable: (ctx) => Boolean(ctx.handlers.onOpenPoseLibrary),
        run: (ctx) => ctx.handlers.onOpenPoseLibrary?.(),
    },
    {
        id: "tool-style",
        toolbar: "main",
        category: "appearance",
        label: "画布外观",
        icon: (
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path
                    fill="currentColor"
                    fillRule="evenodd"
                    stroke="none"
                    d="M12 3a9 9 0 1 0 0 18h.9a2.2 2.2 0 0 0 1.6-3.7 1.1 1.1 0 0 1 .8-1.9h2a3.8 3.8 0 0 0 3.7-4C21 6.8 17 3 12 3ZM7.5 10.5a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm2.6-4a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm5.2.1a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Z"
                />
            </svg>
        ),
        defaultVisible: true,
        defaultOrder: 70,
        expands: true,
        active: (ctx) => ctx.appearancePanelOpen,
        run: (ctx, event) => ctx.handlers.onToggleAppearancePanel(event!),
    },
    {
        id: "tool-clear",
        toolbar: "main",
        category: "danger",
        label: "清空画布",
        icon: <Eraser />,
        defaultVisible: true,
        defaultOrder: 100,
        danger: true,
        run: (ctx) => ctx.handlers.onClear(),
    },
];

registerToolbarTools(mainToolbarTools);
