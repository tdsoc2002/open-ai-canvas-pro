import { useState } from "react";
import { App, Button } from "antd";
import { useTranslation } from "react-i18next";
import { Download } from "@/components/ui/icons";
import { resourceFileUrl } from "@/services/api/resources";
import { downloadTaskOriginal } from "@/services/task-original-download";

export function TaskOriginalDownload({ resourceId, number }: { resourceId: string; number?: number }) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const [downloading, setDownloading] = useState(false);
    const download = async () => {
        if (downloading) return;
        setDownloading(true);
        try {
            await downloadTaskOriginal(resourceId);
        } catch (error) {
            if (!(error instanceof DOMException && error.name === "AbortError")) message.error(t("library.assets.downloadFailed"));
        } finally {
            setDownloading(false);
        }
    };
    return (
        <>
            <Button icon={<Download />} loading={downloading} onClick={() => void download()}>
                {t("library.tasks.detail.downloadOriginal")}
                {number === undefined ? "" : ` ${number}`}
            </Button>
            <Button type="link" href={resourceFileUrl(resourceId) + "?download=1&fallback=1"} download>
                {t("library.tasks.detail.fallbackDownload")}
                {number === undefined ? "" : ` ${number}`}
            </Button>
        </>
    );
}
