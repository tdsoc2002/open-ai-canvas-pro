import { useTranslation } from "react-i18next";
import { ImageSettingsPanel, imageQualityLabel, imageSizeLabel } from "@/components/image-settings-panel";
import { Info } from "@/components/ui/icons";
import { canvasThemes } from "@/lib/canvas-theme";
import { imagePixelSizeDisplayPresets } from "@/lib/image-size-presets";
import { imageSizePresentation, pixelDimensions } from "@/lib/image-resolution-tiers";
import { parseImageParameters } from "@/lib/image-parameters";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import { preserveImageSettings as normalizeImageValue } from "@/lib/media-settings";
import { useActiveTheme } from "@/stores/use-theme-store";
import { resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";
import { CanvasSettingsPopover, type CanvasSettingsPlacement } from "./canvas-settings-popover";

type CanvasImageSettingsPopoverProps = {
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    onMissingConfig?: () => void;
    onOpenChange?: (open: boolean) => void;
    buttonClassName?: string;
    composerTrigger?: boolean;
    getPopupContainer?: (triggerNode: HTMLElement) => HTMLElement;
    placement?: CanvasSettingsPlacement;
    autoAdjustOverflow?: boolean;
    showCount?: boolean;
    /** 画布节点的张数是拆单数，传值时按账号同时任务数显示上限。 */
    countLimit?: number;
};

export function CanvasImageSettingsPopover({ config, onConfigChange, showCount = true, countLimit, composerTrigger = false, onMissingConfig: _unused, ...popover }: CanvasImageSettingsPopoverProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useActiveTheme()];
    const model = config.model || config.imageModel;
    const profile = modelCapabilityConfigFor(config, model).image;
    if (!profile) return null;
    const current = normalizeImageValue(profile, config, resolveModelRequestConfig(config, model).interfaceType);
    const parts: string[] = [];
    const resolution = profile.resolution.supported && current.imageResolution && current.imageResolution.toLowerCase() !== "auto" ? current.imageResolution.toUpperCase() : "";
    const size = profile.size.parameter !== "none" ? current.size : parseImageParameters(current.imageParameters).aspectRatio;
    const pixels = profile.size.parameter === "size" && typeof size === "string" ? pixelDimensions(size) : undefined;
    const sizeNotice = pixels ? t("canvasPage.common.requestedPixels", { requested: pixels.join("×") }) : undefined;
    if (typeof size === "string" && size) {
        const pixelPreset = imagePixelSizeDisplayPresets(profile).find((preset) => preset.size === size);
        const declaredPixelPreset = profile.size.presets?.find((preset) => preset.size === size);
        const ratio = imageSizePresentation(size, pixelPreset ?? declaredPixelPreset)?.ratio;
        parts.push(ratio ?? imageSizeLabel(size));
        if (!resolution && pixelPreset) parts.push(pixelPreset.tier.toUpperCase());
    }
    if (resolution) parts.push(resolution);
    if (profile.quality.supported) parts.push(imageQualityLabel(current.quality));
    // 传了 countLimit 时摘要用原始 config.count，不受单模型 maxOutputs=1 影响。
    if (showCount && (countLimit === undefined ? profile.maxOutputs > 1 : countLimit > 1))
        parts.push(t("canvasB.imageSettings.count", { count: countLimit === undefined ? current.count : Math.max(1, Math.min(15, countLimit, Math.floor(Number(config.count)) || 1)) }));
    if (profile.transparentBackground.supported && current.transparentBackground === "true") parts.push(t("canvasB.imageSettings.transparent"));
    if (!parts.length && !profile.transparentBackground.supported && !profile.parameters?.some((p) => p.enabled !== false)) return null;
    const values = parts.length ? parts : [t("canvasB.imageSettings.background")];
    return (
        <CanvasSettingsPopover
            {...popover}
            label={t("canvasB.imageSettings.label")}
            summary={values.join(" · ")}
            triggerStatus={sizeNotice ? { icon: <Info className="size-3.5" />, label: sizeNotice } : undefined}
            composerValues={composerTrigger ? values : undefined}
            width={356}
        >
            {sizeNotice ? (
                <div className="mb-2 text-[var(--fs-label)] tabular-nums" style={{ color: theme.node.muted }}>
                    {sizeNotice}
                </div>
            ) : null}
            <ImageSettingsPanel config={config} onConfigChange={onConfigChange} theme={theme} showTitle={false} showCount={showCount} quickCount={3} className="canvas-image-settings-panel space-y-2" countLimit={countLimit} showSizeAsRatio />
        </CanvasSettingsPopover>
    );
}
