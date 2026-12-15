import { useState } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import { useTranslation } from "react-i18next";

import { ImageSettingsPanel } from "@/components/image-settings-panel";
import { ModelPicker } from "@/components/model-picker";
import { canvasThemes } from "@/lib/canvas-theme";
import { useCanvasImageToolSettings } from "./use-canvas-image-tool-settings";
import { CanvasCameraControlPopover } from "./canvas-camera-control-popover";
import type { CameraControlOptions } from "@/lib/canvas/camera-prompt-library";
import { useActiveTheme } from "@/stores/use-theme-store";
import type { AiConfig } from "@/stores/use-config-store";

export type BatchGenerationSettings = Pick<AiConfig, "model" | "imageModel" | "imageResolution" | "imageParameters" | "quality" | "size" | "transparentBackground" | "count"> & { cameraControl?: CameraControlOptions };

type BatchGenerationSettingsDialogProps = {
    open: boolean;
    config: AiConfig;
    rowCount: number;
    concurrency: number;
    onClose: () => void;
    onConfirm: (settings: BatchGenerationSettings) => void;
};

export function BatchGenerationSettingsDialog(props: BatchGenerationSettingsDialogProps) {
    return props.open ? <BatchSettingsEditor {...props} /> : null;
}

function BatchSettingsEditor({ open, config, rowCount, concurrency, onClose, onConfirm }: BatchGenerationSettingsDialogProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useActiveTheme()];
    const { settings: generationConfig, selectModel: handleModelChange, changeSetting: handleConfigChange } = useCanvasImageToolSettings("batch-image", config);
    const [cameraControl, setCameraControl] = useState<CameraControlOptions | undefined>(undefined);

    const imageModel = generationConfig.imageModel || generationConfig.model;

    return (
        <AppModal
            open={open}
            onCancel={onClose}
            centered
            destroyOnHidden
            width={520}
            title={t("canvasA.batchSettings.title")}
            cancelText={t("common.cancel")}
            okText={t("canvasA.batchSettings.start", { count: rowCount })}
            onOk={() =>
                onConfirm({
                    model: generationConfig.model,
                    imageModel: generationConfig.imageModel,
                    imageResolution: generationConfig.imageResolution,
                    imageParameters: generationConfig.imageParameters,
                    quality: generationConfig.quality,
                    size: generationConfig.size,
                    transparentBackground: generationConfig.transparentBackground,
                    count: "1",
                    cameraControl,
                })
            }
        >
            <div className="flex flex-col gap-4">
                <div className="rounded-[var(--r-lg)] bg-foreground/4 px-3.5 py-3 text-[var(--fs-ui)] inset-ring inset-ring-foreground/8">
                    <div className="font-medium text-foreground">{t("canvasA.batchSettings.summary", { count: rowCount, concurrency })}</div>
                    <div className="mt-1 text-[var(--fs-caption)] text-muted-foreground">{t("canvasA.batchSettings.costNote")}</div>
                </div>

                <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-3">
                    <div className="text-[var(--fs-ui)] whitespace-nowrap text-muted-foreground">{t("canvasA.approval.model")}</div>
                    <ModelPicker config={generationConfig} value={imageModel} capability="image" fullWidth variant="creation" showConfiguredModelName showSelectedPrice={false} onChange={handleModelChange} />
                </div>

                <div className="border-t border-border/60 pt-3">
                    <ImageSettingsPanel config={generationConfig} onConfigChange={handleConfigChange} theme={theme} showTitle={false} showCount={false} quickCount={4} maxCount={10} className="w-full space-y-3" showSizeAsRatio />
                </div>

                <div className="flex items-center justify-between border-t border-border/60 pt-3">
                    <div className="text-[var(--fs-ui)] text-muted-foreground">{t("canvasA.camera.label")}</div>
                    <CanvasCameraControlPopover cameraControl={cameraControl} onCameraControlChange={setCameraControl} theme={theme} compact />
                </div>
            </div>
        </AppModal>
    );
}
