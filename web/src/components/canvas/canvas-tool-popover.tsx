import { useCallback, useLayoutEffect, useState, type ReactNode } from "react";
import { Popover, type PopoverProps } from "antd";
import { usePopoverAnchorAlign } from "@/hooks/use-popover-anchor-align";

/** 浮层与视口边缘的最小间距；AntD 的 shift 只会贴边，因此用外层透明内边距留出。 */
const TOOL_POPOVER_VIEWPORT_GAP = 8;

/** 搜索、筛选和预览卡片持续跟随锚点，定位、翻转与边缘避让由 AntD 完成。 */
export function CanvasToolPopover({ open, onOpenChange, content, label, ...props }: Pick<PopoverProps, "children" | "open" | "onOpenChange" | "trigger" | "autoAdjustOverflow"> & { content: ReactNode; label: string }) {
    const [internalOpen, setInternalOpen] = useState(false);
    const [availableHeight, setAvailableHeight] = useState(0);
    const actualOpen = open ?? internalOpen;
    const popoverRef = usePopoverAnchorAlign(actualOpen);
    const updateAvailableHeight = useCallback(() => {
        const anchor = popoverRef.current?.nativeElement;
        if (!anchor) return;
        const rect = anchor.getBoundingClientRect();
        const spaceAbove = Math.max(0, rect.top);
        const spaceBelow = Math.max(0, window.innerHeight - rect.bottom);
        setAvailableHeight(Math.max(spaceAbove, spaceBelow));
    }, [popoverRef]);
    useLayoutEffect(() => {
        if (!actualOpen) return;
        updateAvailableHeight();
        window.addEventListener("resize", updateAvailableHeight);
        window.addEventListener("scroll", updateAvailableHeight, true);
        return () => {
            window.removeEventListener("resize", updateAvailableHeight);
            window.removeEventListener("scroll", updateAvailableHeight, true);
        };
    }, [actualOpen, updateAvailableHeight]);
    useLayoutEffect(() => {
        if (!actualOpen) return;
        popoverRef.current?.forceAlign();
    }, [actualOpen, availableHeight, popoverRef]);
    const change = (next: boolean) => {
        if (next) updateAvailableHeight();
        setInternalOpen(next);
        onOpenChange?.(next);
    };
    const maxHeight = availableHeight > 0 ? `min(calc(100dvh - 32px), ${Math.max(96, Math.floor(availableHeight - TOOL_POPOVER_VIEWPORT_GAP * 2 - 8))}px)` : "calc(100dvh - 32px)";
    return (
        <Popover
            placement="bottomLeft"
            trigger="click"
            {...props}
            ref={popoverRef}
            open={actualOpen}
            onOpenChange={change}
            arrow={false}
            getPopupContainer={() => document.body}
            // align.overflow 会整体替换内置档位，必须同时写 adjust（空间不足时翻转）与 shift（贴边平移）。
            align={{ offset: [0, 0], overflow: { adjustX: true, adjustY: true, shiftX: true, shiftY: true } }}
            // 外层内边距不接收指针，点击它等同点击浮层外部。
            styles={{ root: { padding: TOOL_POPOVER_VIEWPORT_GAP, pointerEvents: "none" }, container: { padding: 0, background: "transparent", boxShadow: "none", pointerEvents: "auto" } }}
            content={
                <div
                    role="dialog"
                    aria-label={label}
                    className="thin-scrollbar overflow-auto overscroll-contain"
                    data-canvas-wheel-scroll
                    style={{ maxWidth: `calc(100vw - ${TOOL_POPOVER_VIEWPORT_GAP * 2}px)`, maxHeight }}
                    onKeyDownCapture={(event) => {
                        if (event.key !== "Escape") return;
                        event.stopPropagation();
                        change(false);
                        popoverRef.current?.nativeElement?.focus();
                    }}
                >
                    {content}
                </div>
            }
        />
    );
}
