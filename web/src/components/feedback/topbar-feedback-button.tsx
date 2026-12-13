import { useState } from "react";
import { useTranslation } from "react-i18next";

import { MessageSquare } from "@/components/ui/icons";
import { useUserFeedbackEnabled } from "@/lib/plugins/builtin/user-feedback";
import { useUserStore } from "@/stores/use-user-store";
import { FeedbackModal } from "./feedback-modal";

export function TopbarFeedbackButton() {
    const { t } = useTranslation();
    const enabled = useUserFeedbackEnabled();
    const userId = useUserStore((state) => state.user?.id);
    const [open, setOpen] = useState(false);

    if (!enabled) return null;

    return (
        <>
            <button type="button" className="app-workspace-topbar-icon-button" aria-label={t("account.feedback.buttonLabel")} title={t("account.feedback.buttonTitle")} onClick={() => setOpen(true)}>
                <MessageSquare size={18} />
            </button>
            <FeedbackModal key={userId} open={open} onClose={() => setOpen(false)} />
        </>
    );
}
