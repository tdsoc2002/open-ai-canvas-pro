import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import { Input, Popover } from "antd";
import { LayoutTemplate, Search } from "@/components/ui/icons";

import { canvasThemes } from "@/lib/canvas-theme";
import { usePopoverAnchorAlign } from "@/hooks/use-popover-anchor-align";
import { CANVAS_BUILTIN_PRESETS, type CanvasPromptPreset } from "@/lib/prompts";
import { useActiveTheme } from "@/stores/use-theme-store";
import type { CanvasGenerationMode } from "@/types/canvas";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";

export type { CanvasPromptPreset };

export function CanvasPresetPicker({
    mode,
    skillReferences = [],
    open,
    onOpenChange,
    onSelect,
    compact = false,
    appearance = "default",
}: {
    mode: CanvasGenerationMode;
    skillReferences?: CanvasResourceReference[];
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    onSelect: (preset: CanvasPromptPreset) => void;
    compact?: boolean;
    appearance?: "default" | "quiet";
}) {
    const theme = canvasThemes[useActiveTheme()];
    const [internalOpen, setInternalOpen] = useState(false);
    const [availableHeight, setAvailableHeight] = useState(0);
    const [query, setQuery] = useState("");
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
    const setOpen = (next: boolean) => {
        if (next) updateAvailableHeight();
        if (!next) setQuery("");
        setInternalOpen(next);
        onOpenChange?.(next);
    };
    const presets = useMemo(() => {
        const skills = skillReferences.flatMap((reference): CanvasPromptPreset[] => {
            if (!reference.skill) return [];
            return [
                {
                    id: `skill:${reference.skill.skillId}`,
                    name: reference.skill.skillName,
                    description: reference.skill.description || reference.skill.instruction || "已加入技能",
                    prompt: `@${reference.skill.skillName} `,
                    modes: ["text", "image", "video", "audio"],
                    source: "skill",
                },
            ];
        });
        const normalized = query.trim().toLowerCase();
        return [...CANVAS_BUILTIN_PRESETS.filter((preset) => preset.modes.includes(mode)), ...skills].filter((preset) => !normalized || `${preset.name} ${preset.description}`.toLowerCase().includes(normalized));
    }, [mode, query, skillReferences]);

    const content = (
        <div data-canvas-no-zoom className="canvas-preset-picker-menu w-[var(--panel-width-compact)] max-w-[calc(100vw-24px)]" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
            <Input
                className="canvas-preset-picker-search"
                variant="borderless"
                autoFocus
                allowClear
                size="small"
                prefix={<Search className="size-3.5" />}
                placeholder="搜索预设或已加入技能"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
            />
            <div
                className="thin-scrollbar mt-1 max-h-72 space-y-0.5 overflow-y-auto"
                style={availableHeight > 0 ? { maxHeight: Math.min(288, Math.max(80, Math.floor(availableHeight - 68))) } : undefined}
            >
                {presets.length ? (
                    presets.map((preset) => (
                        <button
                            key={preset.id}
                            type="button"
                            className="canvas-preset-picker-option"
                            onClick={() => {
                                onSelect(preset);
                                setOpen(false);
                            }}
                        >
                            <span className="canvas-preset-picker-option-icon" style={{ background: theme.accent.primarySoft, color: theme.accent.primary }}>
                                <LayoutTemplate className="size-3.5" />
                            </span>
                            <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-2 text-xs font-semibold" style={{ color: theme.node.text }}>
                                    <span className="truncate">{preset.name}</span>
                                    <span className="shrink-0 text-[var(--fs-micro)] font-medium" style={{ color: theme.accent.primary }}>
                                        {preset.source === "skill" ? "技能" : "预设"}
                                    </span>
                                </span>
                                <span className="mt-0.5 block truncate text-[var(--fs-tiny)] leading-4" style={{ color: theme.node.muted }}>
                                    {preset.description}
                                </span>
                            </span>
                        </button>
                    ))
                ) : (
                    <div className="py-8 text-center text-xs" style={{ color: theme.node.muted }}>
                        没有匹配的预设
                    </div>
                )}
            </div>
        </div>
    );

    return (
        <Popover
            ref={popoverRef}
            open={actualOpen}
            onOpenChange={setOpen}
            trigger="click"
            placement="bottomLeft"
            align={{ overflow: { adjustX: true, adjustY: true, shiftX: true, shiftY: true } }}
            arrow={false}
            content={content}
            classNames={{ root: "canvas-preset-picker-popover", container: "canvas-composer-popover-surface", content: "canvas-composer-popover-content" }}
        >
            <button
                type="button"
                className={
                    appearance === "quiet"
                        ? `canvas-node-composer-header-action ${compact ? "is-icon" : "is-labeled"}`
                        : `canvas-preset-picker-trigger inline-flex shrink-0 items-center justify-center gap-1 rounded-lg transition focus-visible:outline-none ${compact ? "size-6" : "h-7 px-2"}`
                }
                style={appearance === "quiet" ? undefined : { background: theme.accent.primarySoft, color: theme.accent.primary }}
                title={appearance === "quiet" ? "提示词模板" : "打开提示词预设"}
                aria-label={appearance === "quiet" ? "提示词模板" : "打开提示词预设"}
                aria-expanded={actualOpen}
            >
                <LayoutTemplate aria-hidden className={appearance === "quiet" ? undefined : "size-3.5"} />
                {compact ? null : appearance === "quiet" ? "提示词模板" : <span className="text-[var(--fs-tiny)] font-medium">预设</span>}
            </button>
        </Popover>
    );
}
