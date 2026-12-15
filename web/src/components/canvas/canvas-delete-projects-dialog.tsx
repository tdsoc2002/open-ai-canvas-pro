import { App } from "antd";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { AppModal } from "@/components/ui/product/app-modal";

import { useAssetStore } from "@/stores/use-asset-store";
import { useCanvasUiStore } from "@/stores/canvas/use-canvas-ui-store";
import { deleteCanvasProjectsWithRemoteSync } from "@/services/user-data-sync";

export function CanvasDeleteProjectsDialog() {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const ids = useCanvasUiStore((state) => state.deleteProjectIds);
    const setDeleteIds = useCanvasUiStore((state) => state.setDeleteProjectIds);
    const removeSelectedIds = useCanvasUiStore((state) => state.removeSelectedProjectIds);
    const cleanupImages = useAssetStore((state) => state.cleanupImages);
    const [deleting, setDeleting] = useState(false);
    const confirm = async () => {
        setDeleting(true);
        try {
            await deleteCanvasProjectsWithRemoteSync(ids);
            void cleanupImages();
            removeSelectedIds(ids);
            setDeleteIds([]);
        } catch (error) {
            message.error(error instanceof Error ? t("canvasA.deleteProjects.failedWithReason", { reason: error.message }) : t("canvasA.deleteProjects.failed"));
        } finally {
            setDeleting(false);
        }
    };

    return (
        <AppModal
            title={t("canvasA.deleteProjects.title")}
            open={ids.length > 0}
            width={440}
            centered
            onCancel={() => !deleting && setDeleteIds([])}
            cancelText={t("common.cancel")}
            okText={t("common.delete")}
            okButtonProps={{ danger: true }}
            cancelButtonProps={{ disabled: deleting }}
            confirmLoading={deleting}
            onOk={() => void confirm()}
        >
            <p className="m-0 text-[var(--fs-ui)] text-muted-foreground">{t("canvasA.deleteProjects.body", { count: ids.length })}</p>
        </AppModal>
    );
}
