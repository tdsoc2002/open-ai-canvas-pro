import { useState } from "react";
import messageSquare from "react-useanimations/lib/messageSquare";
import { useTranslation } from "react-i18next";

import { AnimatedIcon } from "@/components/ui/animated-icon";
import { useUserFeedbackEnabled } from "@/lib/plugins/builtin/user-feedback";
import { FeedbackModal } from "./feedback-modal";

export function TopbarFeedbackButton() {
    const { t } = useTranslation();
    const enabled = useUserFeedbackEnabled();
    const [open, setOpen] = useState(false);

    if (!enabled) return null;

    return (
        <>
            <button type="button" className="app-workspace-topbar-icon-button" aria-label={t("account.feedback.buttonLabel")} title={t("account.feedback.buttonTitle")} onClick={() => setOpen(true)}>
                <AnimatedIcon animation={messageSquare} size={18} />
            </button>
            <FeedbackModal open={open} onClose={() => setOpen(false)} />
        </>
    );
}
