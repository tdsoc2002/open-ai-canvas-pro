import { preserveVideoSettings } from "@/lib/media-settings";
import { VideoSettingsPanel, videoResolutionLabel, videoSecondsLabel, videoSizeLabel } from "@/components/video-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { modelCapabilityConfigFor, videoProfileForOperation } from "@/lib/model-capabilities";
import { boolConfig } from "@/lib/seedance-video";
import { useActiveTheme } from "@/stores/use-theme-store";
import { resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";
import { Volume2, VolumeX } from "@/components/ui/icons";
import { useTranslation } from "react-i18next";
import type { ComponentProps } from "react";
import { CanvasSettingsPopover, type CanvasSettingsPlacement } from "./canvas-settings-popover";

type VideoPopoverProps = {
    config: AiConfig;
    operation?: string;
    compact?: boolean;
    composerTrigger?: boolean;
    countLimit?: number;
    videoCount?: number;
    onConfigChange: (key: keyof AiConfig | "videoCount", value: string) => void;
    buttonClassName?: string;
    placement?: CanvasSettingsPlacement;
    getPopupContainer?: (triggerNode: HTMLElement) => HTMLElement;
    autoAdjustOverflow?: boolean;
} & Pick<ComponentProps<typeof CanvasSettingsPopover>, "renderTrigger">;

export function CanvasVideoSettingsPopover({ config, operation, compact = false, composerTrigger = false, countLimit, videoCount = 1, onConfigChange, renderTrigger, ...popover }: VideoPopoverProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useActiveTheme()];
    const modelProfile = modelCapabilityConfigFor(config, config.model).video;
    const profile = modelProfile && operation ? videoProfileForOperation(modelProfile, operation) : modelProfile;
    const selected = profile ? preserveVideoSettings(profile, { seconds: config.videoSeconds, ratio: config.size, resolution: config.vquality }, resolveModelRequestConfig(config, config.model).interfaceType) : undefined;
    const label = t("canvasC.videoSettings.label");
    const supportsAudio = !compact && profile?.generateAudio.supported === true;
    const audioEnabled = boolConfig(config.videoGenerateAudio, profile?.generateAudio.default ?? false);
    const AudioIcon = audioEnabled ? Volume2 : VolumeX;
    const audioStatusLabel = `${t("library.tasks.params.audio")}：${t(audioEnabled ? "library.tasks.params.enabled" : "library.tasks.params.disabled")}`;
    const triggerStatus =
        supportsAudio && !composerTrigger
            ? {
                  icon: <AudioIcon className="size-3.5" />,
                  label: `${t("library.tasks.params.audio")} · ${t(audioEnabled ? "library.tasks.params.enabled" : "library.tasks.params.disabled")}`,
              }
            : undefined;
    const resolution = profile?.resolutions.length && selected ? videoResolutionLabel(selected.resolution) : undefined;
    const ratio = profile?.ratios.length && selected ? videoSizeLabel(selected.ratio) : undefined;
    const seconds = compact || profile?.durationSupported === false ? undefined : videoSecondsLabel(selected?.seconds || config.videoSeconds);
    const parts = [resolution, ratio, seconds].filter(Boolean);
    if (compact && !parts.length) return null;
    const resolvedCount = Math.max(1, Math.min(4, countLimit ?? 1, Math.floor(Number(videoCount)) || 1));
    const outputCount = composerTrigger ? t("canvasC.videoSettings.outputCount", { count: resolvedCount }) : undefined;
    const composerRatio = selected?.ratio === "auto" || selected?.ratio === "adaptive" ? ratio && "Auto" : ratio;
    const composerValues = [composerRatio, resolution, seconds, outputCount].filter((value): value is string => Boolean(value));
    const settingsPopover = (
        <CanvasSettingsPopover {...popover} label={label} summary={[...parts, outputCount].filter(Boolean).join(" · ")} triggerStatus={triggerStatus} composerValues={composerTrigger ? composerValues : undefined} renderTrigger={renderTrigger} width={300}>
            <VideoSettingsPanel config={config} operation={operation} compact={compact} countLimit={countLimit} videoCount={resolvedCount} onConfigChange={onConfigChange} theme={theme} className="canvas-video-settings space-y-2" />
        </CanvasSettingsPopover>
    );
    if (!composerTrigger || !supportsAudio) return settingsPopover;
    return (
        <div className="inline-flex items-center gap-[var(--space-half)]">
            {settingsPopover}
            <button
                type="button"
                className="canvas-node-composer-control"
                aria-pressed={audioEnabled}
                aria-label={audioStatusLabel}
                title={audioStatusLabel}
                onClick={() => onConfigChange("videoGenerateAudio", String(!audioEnabled))}
            >
                <AudioIcon className="canvas-node-composer-control-icon" aria-hidden />
            </button>
        </div>
    );
}
