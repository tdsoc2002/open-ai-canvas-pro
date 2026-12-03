import { App } from "antd";
import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router";

import { authDialogLanding, rememberReferralCode, safeAuthNext, type AuthView } from "@/lib/auth-entry";
import { useAuthDialogStore } from "@/stores/use-auth-dialog-store";
import { useUserStore } from "@/stores/use-user-store";

export function AuthDialogRoute({ view }: { view: AuthView }) {
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const { message } = App.useApp();
    const hydrated = useUserStore((state) => state.hydrated);
    const signedIn = useUserStore((state) => Boolean(state.user));
    const next = safeAuthNext(params.get("next"));
    const referralCode = params.get("ref");
    const oauthError = params.get("oauth_error");
    const dialogView = params.get("wechat_register") === "1" ? "wechat-registration" : view;
    const handled = useRef(false);

    useEffect(() => {
        if (!hydrated || handled.current) return;
        handled.current = true;
        if (signedIn) {
            void navigate(next, { replace: true });
            return;
        }

        rememberReferralCode(referralCode);
        if (oauthError) message.error(oauthError);
        const landing = authDialogLanding(next);
        if (dialogView === "wechat-registration") {
            // 回跳后的微信补全票据可以在刷新后继续使用。
            void navigate(landing, { replace: true, state: { wechatRegistrationNext: next } });
            return;
        }
        useAuthDialogStore.getState().openDialog(dialogView, next);
        void navigate(landing, { replace: true });
    }, [dialogView, hydrated, message, navigate, next, oauthError, referralCode, signedIn]);

    return null;
}
