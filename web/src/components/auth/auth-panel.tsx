import { useId } from "react";
import { useTranslation } from "react-i18next";

import { useAuthSettings } from "@/hooks/use-auth-entry";
import type { AuthDialogView, AuthView } from "@/lib/auth-entry";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useThemePack } from "@/themes/use-theme-pack";
import { AuthLoginForm } from "./auth-login-form";
import { AuthRecoveryForm } from "./auth-recovery-form";
import { AuthRegistrationForm } from "./auth-registration-form";
import { WechatRegistrationForm } from "./wechat-registration-form";
import "./auth-panel.css";

export type AuthPanelProps = {
    view: AuthDialogView;
    onViewChange: (view: AuthView) => void;
    next: string;
    onAuthenticated: (next?: string) => void;
};

export function AuthPanel({ view, onViewChange, next, onAuthenticated }: AuthPanelProps) {
    const { t } = useTranslation();
    const titleId = useId();
    const brand = useAppearanceStore((state) => state.appearance.brandName) || t("auth.register.platform");
    const { settings, failed, reload } = useAuthSettings(view === "register" ? 0 : undefined);
    const themeLoginTitle = useThemePack()?.copy?.loginTitle;
    const titles: Record<AuthDialogView, string> = {
        login: themeLoginTitle || t("auth.panel.loginTitle", { brand }),
        register: t("auth.panel.registerTitle", { brand }),
        recovery: t("auth.panel.recoveryTitle"),
        "wechat-registration": t("auth.wechat.completeTitle"),
    };
    const formProps = { settings, settingsFailed: failed, onReloadSettings: () => void reload(), onAuthenticated, onViewChange };

    return (
        <section className="auth-panel" aria-labelledby={titleId}>
            <header className="auth-panel-header">
                <h2 id={titleId} className="auth-panel-title">
                    {titles[view]}
                </h2>
                {view === "recovery" ? <p className="auth-panel-description">{t("auth.panel.recoveryDescription")}</p> : null}
            </header>
            <div key={view} className="auth-panel-body">
                {view === "wechat-registration" ? (
                    <WechatRegistrationForm settings={settings} settingsFailed={failed} onReloadSettings={() => void reload()} next={next} onAuthenticated={onAuthenticated} />
                ) : view === "recovery" ? (
                    <AuthRecoveryForm settings={settings} onViewChange={onViewChange} />
                ) : view === "register" ? (
                    <AuthRegistrationForm {...formProps} />
                ) : (
                    <AuthLoginForm {...formProps} next={next} />
                )}
            </div>
        </section>
    );
}
