import { useState } from "react";
import { Camera } from "@/components/ui/icons";
import { useTranslation } from "react-i18next";

import { AppModal } from "@/components/ui/product/app-modal/app-modal";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { CameraControlOptions } from "@/lib/canvas/camera-prompt-library";
import { cn } from "@/lib/utils";
import { CanvasNodeCameraPanel } from "./canvas-node-camera-dialog";

type CanvasCameraControlPopoverProps = {
    cameraControl?: CameraControlOptions;
    onCameraControlChange: (options: CameraControlOptions) => void;
    theme: CanvasTheme;
    compact?: boolean;
    composerHeader?: boolean;
};

export function CanvasCameraControlPopover({ cameraControl, onCameraControlChange, theme, compact = false, composerHeader = false }: CanvasCameraControlPopoverProps) {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    const cameraEnabled = cameraControl?.enabled === true;
    return (
        <>
            <button
                type="button"
                className={cn(
                    "canvas-node-composer-camera-tools-trigger",
                    composerHeader ? "canvas-node-composer-header-action is-labeled" : "inline-flex shrink-0 items-center gap-1 rounded-full px-2 text-[var(--fs-tiny)] transition-colors",
                    !composerHeader && (compact ? "is-compact size-8 justify-center" : "h-8"),
                )}
                style={composerHeader ? undefined : { background: cameraEnabled ? `${theme.node.activeStroke}66` : theme.node.fill, color: cameraEnabled ? theme.node.panel : theme.node.text }}
                aria-haspopup="dialog"
                aria-pressed={cameraEnabled}
                aria-label={t("canvasA.camera.label")}
                title={cameraEnabled ? t("canvasA.camera.labelEnabled") : t("canvasA.camera.label")}
                onClick={() => setOpen(true)}
            >
                <Camera className={composerHeader ? undefined : "size-3.5"} aria-hidden />
                {!compact ? <span>{t("canvasA.camera.short")}</span> : null}
            </button>
            {open ? (
                <AppModal title={null} closable={false} open centered footer={null} width={780} flush onCancel={() => setOpen(false)}>
                    <CanvasNodeCameraPanel
                        cameraControl={cameraControl}
                        onClose={() => setOpen(false)}
                        onConfirm={(options) => {
                            onCameraControlChange(options);
                            setOpen(false);
                        }}
                    />
                </AppModal>
            ) : null}
        </>
    );
}
