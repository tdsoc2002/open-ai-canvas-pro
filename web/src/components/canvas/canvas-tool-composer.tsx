import type { ReactNode } from "react";
import { canvasComposerStyle, canvasThemes } from "@/lib/canvas-theme";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";

// 节点工具的提示词卡片，沿用生成面板的控件样式及画布明暗配色。
export function CanvasToolComposer({ children, className }: { children: ReactNode; className?: string }) {
    const theme = canvasThemes[useActiveTheme()];
    return (
        <div className={`canvas-node-composer canvas-node-composer-content${className ? ` ${className}` : ""}`} style={{ ...canvasComposerStyle(theme), background: "var(--canvas-composer-surface)" }}>
            {children}
        </div>
    );
}
