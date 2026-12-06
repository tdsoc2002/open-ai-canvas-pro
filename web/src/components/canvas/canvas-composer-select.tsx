import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RefSelectProps } from "antd/es/select";
import { Select, type SelectProps } from "@/components/ui/base/select";
import { ChevronDown, type IconComponent } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

const COMPOSER_POPUP_GAP = 8;
const COMPOSER_MIN_DOWNWARD_SPACE = 220;
const COMPOSER_SELECTOR = ".canvas-node-composer, .creation-chat-composer, .wb-composer";

type CanvasComposerSelectProps<Value extends string> = Omit<SelectProps<Value>, "size" | "appearance" | "variant" | "prefix" | "suffixIcon"> & {
    icon: IconComponent;
    ariaLabel: string;
};

export function CanvasComposerSelect<Value extends string>({
    icon: Icon,
    className,
    classNames,
    placement = "bottomLeft",
    builtinPlacements: customPlacements,
    menuItemSelectedIcon = null,
    virtual = false,
    getPopupContainer,
    onMouseDown,
    onOpenChange,
    ...props
}: CanvasComposerSelectProps<Value>) {
    const selectRef = useRef<RefSelectProps>(null);
    const [popupLayout, setPopupLayout] = useState({ preferBelow: true, offsetY: COMPOSER_POPUP_GAP });

    const syncPopupLayout = useCallback(() => {
        const anchor = selectRef.current?.nativeElement;
        if (!anchor) return;
        const { top, bottom } = anchor.getBoundingClientRect();
        const container = getPopupContainer?.(anchor);
        const bounds = container && container !== document.body && container !== document.documentElement ? container.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
        const topLimit = Math.max(0, bounds.top);
        const bottomLimit = Math.min(bounds.bottom, window.innerHeight);
        const composerRect = anchor.closest<HTMLElement>(COMPOSER_SELECTOR)?.getBoundingClientRect();
        const anchorBottom = composerRect && composerRect.bottom >= bottom && composerRect.bottom - bottom <= 40 ? composerRect.bottom : bottom;
        const anchorTop = composerRect && top >= composerRect.top && composerRect.top - topLimit >= 180 ? composerRect.top : top;
        const spaceAbove = Math.max(0, anchorTop - topLimit);
        const spaceBelow = Math.max(0, bottomLimit - anchorBottom);
        const preferBelow = spaceBelow >= COMPOSER_MIN_DOWNWARD_SPACE || spaceBelow >= spaceAbove;
        const offsetY = preferBelow ? Math.round(anchorBottom - bottom + COMPOSER_POPUP_GAP) : -Math.round(top - anchorTop + COMPOSER_POPUP_GAP);
        setPopupLayout((prev) => (prev.preferBelow === preferBelow && prev.offsetY === offsetY ? prev : { preferBelow, offsetY }));
    }, [getPopupContainer]);

    useLayoutEffect(() => {
        syncPopupLayout();
    }, [syncPopupLayout]);

    const resolvedPlacement = placement.endsWith("Right") ? (popupLayout.preferBelow ? "bottomRight" : "topRight") : popupLayout.preferBelow ? "bottomLeft" : "topLeft";

    const builtinPlacements = useMemo(() => {
        if (customPlacements) return customPlacements;
        const shared = {
            overflow: { adjustX: true, adjustY: false, shiftY: true },
            htmlRegion: "visible" as const,
            dynamicInset: true,
        };
        return {
            bottomLeft: { ...shared, points: ["tl", "bl"], offset: [0, popupLayout.offsetY] },
            bottomRight: { ...shared, points: ["tr", "br"], offset: [0, popupLayout.offsetY] },
            topLeft: { ...shared, points: ["bl", "tl"], offset: [0, popupLayout.offsetY] },
            topRight: { ...shared, points: ["br", "tr"], offset: [0, popupLayout.offsetY] },
        };
    }, [customPlacements, popupLayout.offsetY]);

    const mergedClassNames: SelectProps<Value>["classNames"] =
        typeof classNames === "function"
            ? classNames
            : {
                  ...classNames,
                  popup: {
                      ...classNames?.popup,
                      root: cn("canvas-node-composer-select-popup", classNames?.popup?.root),
                  },
              };

    return (
        <Select<Value>
            ref={selectRef}
            {...props}
            classNames={mergedClassNames}
            menuItemSelectedIcon={menuItemSelectedIcon}
            virtual={virtual}
            placement={resolvedPlacement}
            builtinPlacements={builtinPlacements}
            getPopupContainer={getPopupContainer}
            onMouseDown={(event) => {
                syncPopupLayout();
                onMouseDown?.(event);
            }}
            onOpenChange={(next) => {
                if (next) syncPopupLayout();
                onOpenChange?.(next);
            }}
            className={cn("canvas-node-composer-select", className)}
            size="sm"
            appearance="field"
            variant="borderless"
            prefix={<Icon className="canvas-node-composer-control-icon" aria-hidden />}
            suffixIcon={<ChevronDown className="canvas-node-composer-control-chevron" aria-hidden />}
        />
    );
}
