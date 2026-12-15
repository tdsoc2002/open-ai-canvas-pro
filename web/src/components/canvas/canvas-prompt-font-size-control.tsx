import { Type } from "@/components/ui/icons";
import { Popover } from "antd";
import { useTranslation } from "react-i18next";
import { useCanvasPromptPreferencesStore } from "@/stores/canvas/use-canvas-prompt-preferences-store";

export function CanvasPromptFontSizeControl({ compact = false }: { compact?: boolean }) {
    const { t } = useTranslation();
    const fontSize = useCanvasPromptPreferencesStore((state) => state.fontSize);
    const setFontSize = useCanvasPromptPreferencesStore((state) => state.setFontSize);
    const slider = (
        <label
            className="flex h-7 shrink-0 items-center gap-2 px-1 text-[var(--fs-ui)]"
            data-canvas-no-drag
            data-canvas-no-zoom
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            title={t("canvasB.promptFontSize.title")}
        >
            <Type className="size-3.5" aria-hidden="true" />
            <input
                type="range"
                min={10}
                max={20}
                step={1}
                value={fontSize}
                onChange={(event) => setFontSize(Number(event.currentTarget.value))}
                aria-label={t("canvasB.promptFontSize.label")}
                aria-valuetext={t("canvasB.promptFontSize.valueText", { size: fontSize })}
                className="w-20 cursor-ew-resize"
            />
            <span className="w-8 tabular-nums text-[var(--fs-caption)]">{fontSize}px</span>
        </label>
    );
    if (!compact) return slider;
    return (
        <Popover
            trigger="click"
            arrow={false}
            placement="bottomRight"
            content={slider}
            classNames={{ container: "canvas-settings-popover-surface" }}
            getPopupContainer={(trigger) => trigger.closest<HTMLElement>(".ant-modal") ?? document.body}
            styles={{
                root: { zIndex: "var(--z-dialog-popover)" },
                container: { padding: "var(--space-2)", background: "var(--background)", border: "var(--stroke-1) solid var(--border)", borderRadius: "var(--r-xl)", boxShadow: "var(--elevation-card-hover)" },
            }}
        >
            <button type="button" className="canvas-node-composer-header-action is-icon" aria-label={t("canvasB.promptFontSize.label")} title={t("canvasB.promptFontSize.title")}>
                <Type aria-hidden />
            </button>
        </Popover>
    );
}
