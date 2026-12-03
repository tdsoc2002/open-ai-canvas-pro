import { preserveVideoSettings } from "@/lib/media-settings";
import { VideoSettingsPanel, videoResolutionLabel, videoSecondsLabel, videoSizeLabel } from "@/components/video-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { modelCapabilityConfigFor, videoProfileForOperation } from "@/lib/model-capabilities";
import { boolConfig } from "@/lib/seedance-video";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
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
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    buttonClassName?: string;
    placement?: CanvasSettingsPlacement;
    getPopupContainer?: (triggerNode: HTMLElement) => HTMLElement;
    autoAdjustOverflow?: boolean;
} & Pick<ComponentProps<typeof CanvasSettingsPopover>, "renderTrigger">;

export function CanvasVideoSettingsPopover({ config, operation, compact = false, composerTrigger = false, onConfigChange, renderTrigger, ...popover }: VideoPopoverProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useActiveTheme()];
    const modelProfile = modelCapabilityConfigFor(config, config.model).video;
    const profile = modelProfile && operation ? videoProfileForOperation(modelProfile, operation) : modelProfile;
    const selected = profile ? preserveVideoSettings(profile, { seconds: config.videoSeconds, ratio: config.size, resolution: config.vquality }, resolveModelRequestConfig(config, config.model).interfaceType) : undefined;
    const label = t("canvasC.videoSettings.label");
    const supportsAudio = !compact && profile?.generateAudio.supported === true;
    const audioEnabled = boolConfig(config.videoGenerateAudio, profile?.generateAudio.default ?? false);
    const AudioIcon = audioEnabled ? Volume2 : VolumeX;
    const triggerStatus = supportsAudio
        ? {
              icon: <AudioIcon className={composerTrigger ? "canvas-node-composer-control-icon" : "size-3.5"} />,
              label: `${t("library.tasks.params.audio")} · ${t(audioEnabled ? "library.tasks.params.enabled" : "library.tasks.params.disabled")}`,
          }
        : undefined;
    const resolution = profile?.resolutions.length && selected ? videoResolutionLabel(selected.resolution) : undefined;
    const ratio = profile?.ratios.length && selected ? videoSizeLabel(selected.ratio) : undefined;
    const seconds = compact ? undefined : videoSecondsLabel(selected?.seconds || config.videoSeconds);
    const parts = [resolution, ratio, seconds].filter(Boolean);
    if (compact && !parts.length) return null;
    const outputCount = composerTrigger ? t("canvasC.videoSettings.outputCount", { count: 1 }) : undefined;
    const composerRatio = selected?.ratio === "auto" || selected?.ratio === "adaptive" ? ratio && "Auto" : ratio;
    const composerValues = [composerRatio, resolution, outputCount].filter((value): value is string => Boolean(value));
    return (
        <CanvasSettingsPopover
            {...popover}
            label={label}
            summary={[...parts, outputCount].filter(Boolean).join(" · ")}
            triggerStatus={triggerStatus}
            composerValues={composerTrigger ? composerValues : undefined}
            renderTrigger={renderTrigger}
        >
            <VideoSettingsPanel config={config} operation={operation} compact={compact} onConfigChange={onConfigChange} theme={theme} className="canvas-video-settings space-y-4" />
        </CanvasSettingsPopover>
    );
}
