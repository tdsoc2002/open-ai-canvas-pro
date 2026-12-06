import { useCallback, useId, useLayoutEffect, useState, type ReactElement, type ReactNode } from "react";
import { Button, Popover } from "antd";
import { ChevronDown, PictureInPicture2, Settings2 } from "@/components/ui/icons";
import { canvasThemes } from "@/lib/canvas-theme";
import { useActiveTheme } from "@/stores/use-theme-store";
import { usePopoverAnchorAlign } from "@/hooks/use-popover-anchor-align";

export type CanvasSettingsPlacement = "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";
const SETTINGS_POPOVER_VIEWPORT_GAP = 8;
const SETTINGS_POPOVER_CHROME_HEIGHT = SETTINGS_POPOVER_VIEWPORT_GAP * 2 + 40;
type SettingsPopoverProps = {
    label: string;
    summary: string;
    children: ReactNode;
    placement?: CanvasSettingsPlacement;
    buttonClassName?: string;
    composerValues?: string[];
    renderTrigger?: (props: { "aria-expanded": boolean; "aria-controls": string | undefined; "aria-label": string }, summary: string) => ReactElement;
    triggerStatus?: { icon: ReactNode; label: string };
    width?: number;
    onOpenChange?: (open: boolean) => void;
    getPopupContainer?: (trigger: HTMLElement) => HTMLElement;
    autoAdjustOverflow?: boolean;
};

export function CanvasSettingsPopover({ label, summary, children, placement = "bottomLeft", buttonClassName, composerValues, renderTrigger, triggerStatus, width = 356, onOpenChange, getPopupContainer, autoAdjustOverflow = true }: SettingsPopoverProps) {
    const [open, setOpen] = useState(false);
    const [availableHeight, setAvailableHeight] = useState(0);
    const popoverRef = usePopoverAnchorAlign(open);
    const id = useId();
    const theme = canvasThemes[useActiveTheme()];
    const triggerSummary = triggerStatus ? `${summary} · ${triggerStatus.label}` : summary;
    const triggerProps = { "aria-expanded": open, "aria-controls": open ? id : undefined, "aria-label": `${label}：${triggerSummary}` };
    const updateAvailableHeight = useCallback(() => {
        const anchor = popoverRef.current?.nativeElement;
        if (!anchor) return;
        const rect = anchor.getBoundingClientRect();
        const container = getPopupContainer?.(anchor);
        const bounds =
            container && container !== document.body && container !== document.documentElement
                ? container.getBoundingClientRect()
                : { top: 0, bottom: window.innerHeight };
        const spaceAbove = Math.max(0, rect.top - Math.max(0, bounds.top));
        const spaceBelow = Math.max(0, Math.min(bounds.bottom, window.innerHeight) - rect.bottom);
        setAvailableHeight(Math.max(spaceAbove, spaceBelow));
    }, [getPopupContainer, popoverRef]);
    useLayoutEffect(() => {
        if (!open) return;
        updateAvailableHeight();
        window.addEventListener("resize", updateAvailableHeight);
        window.addEventListener("scroll", updateAvailableHeight, true);
        return () => {
            window.removeEventListener("resize", updateAvailableHeight);
            window.removeEventListener("scroll", updateAvailableHeight, true);
        };
    }, [open, updateAvailableHeight]);
    useLayoutEffect(() => {
        if (!open) return;
        popoverRef.current?.forceAlign();
    }, [availableHeight, open, popoverRef]);
    const change = (next: boolean) => {
        if (next) updateAvailableHeight();
        setOpen(next);
        onOpenChange?.(next);
    };
    const sectionMaxHeight =
        autoAdjustOverflow && availableHeight > 0
            ? `min(560px, calc(100dvh - 100px), ${Math.max(88, Math.floor(availableHeight - SETTINGS_POPOVER_CHROME_HEIGHT))}px)`
            : "min(560px, calc(100dvh - 100px))";
    return (
        <Popover
            ref={popoverRef}
            open={open}
            onOpenChange={change}
            trigger="click"
            placement={placement}
            getPopupContainer={getPopupContainer}
            autoAdjustOverflow={autoAdjustOverflow}
            // align.overflow 会替换内置配置，显式启用上下翻转，再处理剩余的边缘溢出。
            align={autoAdjustOverflow ? { offset: [0, 0], overflow: { adjustY: true, shiftX: true, shiftY: true } } : undefined}
            arrow={false}
            destroyOnHidden
            classNames={{ container: "canvas-settings-popover-surface" }}
            // 外层透明内边距留出与视口、触发按钮的间距，且不接收指针。
            styles={{ root: { zIndex: "var(--z-dialog-popover)", paddingBlock: SETTINGS_POPOVER_VIEWPORT_GAP, pointerEvents: "none" }, container: { background: theme.canvas.background, color: theme.node.text, padding: 12, pointerEvents: "auto" } }}
            content={
                <section
                    id={id}
                    aria-label={label}
                    data-canvas-no-zoom
                    data-canvas-wheel-scroll
                    className="canvas-image-settings-popover thin-scrollbar overflow-y-auto overscroll-contain"
                    // 预留外层上下间距与容器内边距，按展开侧最大可用空间限制高度，避免翻转到上方后仍被压缩。
                    style={{ width: `min(${width}px, calc(100vw - 48px))`, maxHeight: sectionMaxHeight }}
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Escape") change(false);
                    }}
                >
                    {children}
                </section>
            }
        >
            {composerValues ? (
                <button {...triggerProps} type="button" className="canvas-node-composer-control" title={triggerProps["aria-label"]}>
                    <PictureInPicture2 className="canvas-node-composer-control-icon" aria-hidden />
                    <span className="canvas-node-composer-param-values" aria-hidden>
                        {composerValues.map((value, index) => (
                            <span className="canvas-node-composer-param" key={index}>
                                {value}
                            </span>
                        ))}
                        {triggerStatus ? (
                            <span className="canvas-node-composer-param" data-trigger-status>
                                {triggerStatus.icon}
                            </span>
                        ) : null}
                    </span>
                    <ChevronDown className="canvas-node-composer-control-chevron" aria-hidden />
                </button>
            ) : renderTrigger ? (
                renderTrigger(triggerProps, summary)
            ) : (
                <Button
                    {...triggerProps}
                    type="text"
                    size="small"
                    title={`${label} · ${triggerSummary}`}
                    data-has-trigger-status={triggerStatus ? true : undefined}
                    className={`canvas-generation-settings-trigger ${buttonClassName || "!h-8 !max-w-[180px] !justify-start !rounded-full !px-2"}`}
                    icon={<Settings2 className="size-3.5" />}
                >
                    <span className="truncate">{summary}</span>
                    {triggerStatus ? (
                        <span data-trigger-status className="inline-flex shrink-0" aria-hidden="true">
                            {triggerStatus.icon}
                        </span>
                    ) : null}
                </Button>
            )}
        </Popover>
    );
}
