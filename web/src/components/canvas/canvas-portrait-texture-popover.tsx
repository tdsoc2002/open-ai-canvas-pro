import { Popover } from "antd";
import { SlidersHorizontal } from "@/components/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { usePopoverAnchorAlign } from "@/hooks/use-popover-anchor-align";

import { canvasThemes } from "@/lib/canvas-theme";
import { PORTRAIT_TEXTURE_GROUPS, normalizePortraitTextureSettings, type PortraitTextureSettingKey, type PortraitTextureSettings } from "@/lib/canvas/canvas-portrait-texture";
import { useActiveTheme } from "@/stores/use-theme-store";

type CanvasPortraitTexturePopoverProps = {
    value: unknown;
    placement?: "bottomLeft" | "bottomRight" | "topLeft" | "topRight";
    onChange: (settings: PortraitTextureSettings) => void;
};

export function CanvasPortraitTexturePopover({ value, placement = "bottomLeft", onChange }: CanvasPortraitTexturePopoverProps) {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    const popoverRef = usePopoverAnchorAlign(open);
    const theme = canvasThemes[useActiveTheme()];
    const settings = normalizePortraitTextureSettings(value);

    const updateSetting = (key: PortraitTextureSettingKey, nextValue: string) => {
        onChange(normalizePortraitTextureSettings({ ...settings, [key]: nextValue }));
    };

    const content = (
        <div className="w-[min(356px,calc(100vw-32px))] p-3" style={{ color: theme.node.text }}>
            <div className="space-y-1">
                {PORTRAIT_TEXTURE_GROUPS.map((group) => (
                    <div key={group.key} className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-2 py-0.5">
                        <span className="text-[var(--fs-caption)] font-semibold">{group.label}</span>
                        <div className="grid min-w-0 grid-cols-3 gap-1" role="radiogroup" aria-label={group.label}>
                            {group.options.map((option) => {
                                const selected = settings[group.key] === option.value;
                                return (
                                    <button
                                        key={option.value}
                                        type="button"
                                        role="radio"
                                        aria-checked={selected}
                                        className="h-7 min-w-0 rounded-[var(--r-md)] border px-1.5 text-[var(--fs-ui)] font-medium aria-checked:font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 motion-reduce:transition-none"
                                        style={{
                                            background: selected ? theme.toolbar.activeBg : "transparent",
                                            borderColor: selected ? theme.node.activeStroke : theme.node.edge,
                                            color: theme.node.text,
                                            outlineColor: theme.node.activeStroke,
                                        }}
                                        onClick={() => updateSetting(group.key, option.value)}
                                    >
                                        <span className="block truncate">{option.label}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );

    return (
        <Popover
            ref={popoverRef}
            open={open}
            onOpenChange={setOpen}
            trigger="click"
            placement={placement}
            arrow={false}
            classNames={{ container: "canvas-settings-popover-surface" }}
            content={content}
            styles={{ container: { padding: 0, overflow: "hidden", background: "var(--background)", border: "var(--stroke-1) solid var(--border)", borderRadius: "var(--r-2xl)", boxShadow: "var(--elevation-card-hover)" } }}
        >
            <button type="button" className="canvas-node-composer-header-action is-labeled" aria-expanded={open} aria-label={t("canvasB.portraitTexture.openPanel")}>
                <SlidersHorizontal aria-hidden />
                <span className="truncate">{t("canvasB.portraitTexture.title")}</span>
            </button>
        </Popover>
    );
}
