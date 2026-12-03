import { type FormEvent, useId, useRef, useState } from "react";
import { App, Button, Checkbox, Divider, Input } from "antd";
import { Info, MessageCircle, TriangleAlert } from "@/components/ui/icons";
import { useTranslation } from "react-i18next";

import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { getAuthSession, linuxDOLoginURL, login, oidcLoginURL } from "@/services/api/auth";
import { wechatLoginURL } from "@/services/api/wechat";
import { AuthAgreementDialog, AuthNotice, AuthSwitchPrompt, LinuxDOIcon, useAuthAgreement, type AuthFormProps } from "./auth-form-parts";

export function AuthLoginForm({ settings, settingsFailed, onReloadSettings, next, onAuthenticated, onViewChange }: AuthFormProps & { next: string }) {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const formId = useId();
    const accountId = `${formId}-account`;
    const passwordId = `${formId}-password`;
    const [account, setAccount] = useState("");
    const [password, setPassword] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const submissionRef = useRef(false);
    const [agreementAccepted, setAgreementAccepted] = useState(false);
    const [agreementOpen, setAgreementOpen] = useState(false);
    const [turnstileToken, setTurnstileToken] = useState("");
    const [turnstileResetKey, setTurnstileResetKey] = useState(0);
    const agreement = useAuthAgreement(settings);

    const showLinuxDO = Boolean(settings?.linuxdoEnabled && !settings.smsAndEmailRegistration);
    const showOIDC = Boolean(settings?.oidcEnabled);
    const showWechat = Boolean(settings?.wechatEnabled);
    const agreementReady = Boolean(settings && !settingsFailed);
    const canContinue = agreementReady && agreementAccepted && !submitting;
    const turnstileRequired = Boolean(settings?.turnstileEnabled && settings.turnstileSiteKey);
    const canSubmit = canContinue && (!turnstileRequired || Boolean(turnstileToken));

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (submissionRef.current || !canSubmit) return;
        submissionRef.current = true;
        setSubmitting(true);
        try {
            const { user } = await login({ username: account.trim(), password, turnstileToken: turnstileToken || undefined });
            const session = await getAuthSession();
            if (!user?.id || session.user?.id !== user.id || session.user.status !== "active") throw new Error(t("auth.login.sessionUnavailable"));
            const { applyUserSession } = await import("@/lib/user-session");
            await applyUserSession(session);
            message.success(t("auth.login.success"));
            onAuthenticated();
        } catch (error) {
            if (turnstileRequired) {
                setTurnstileToken("");
                setTurnstileResetKey((value) => value + 1);
            }
            message.error(error instanceof Error ? error.message : t("auth.login.failed"));
        } finally {
            submissionRef.current = false;
            setSubmitting(false);
        }
    };

    return (
        <form onSubmit={submit} className="auth-form">
            {settings?.firstUser ? (
                <AuthNotice icon={<Info className="size-3.5" />} tone="blue">
                    {t("auth.register.firstUser")}
                </AuthNotice>
            ) : null}
            {settingsFailed ? (
                <AuthNotice icon={<TriangleAlert className="size-3.5" />}>
                    <span>
                        {t("auth.register.settingsFailed")}{" "}
                        <button type="button" className="auth-form-link is-strong" onClick={onReloadSettings}>
                            {t("auth.register.reload")}
                        </button>
                    </span>
                </AuthNotice>
            ) : null}
            <div className="auth-form-fields">
                <div className="auth-credential-field">
                    <label htmlFor={accountId}>{t("auth.login.account")}</label>
                    <Input id={accountId} className="auth-credential-input" size="large" value={account} onChange={(event) => setAccount(event.target.value)} aria-label={t("auth.login.account")} autoComplete="username" required />
                </div>
                <div className="auth-credential-field">
                    <label htmlFor={passwordId}>{t("auth.login.passwordLabel")}</label>
                    <Input.Password
                        id={passwordId}
                        className="auth-credential-input"
                        size="large"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        aria-label={t("auth.login.passwordLabel")}
                        autoComplete="current-password"
                        required
                    />
                    <button type="button" className="auth-form-link auth-credential-recovery" disabled={submitting} onClick={() => onViewChange("recovery")}>
                        {t("auth.login.forgot")}
                    </button>
                </div>
            </div>
            {turnstileRequired ? <TurnstileWidget siteKey={settings?.turnstileSiteKey ?? ""} resetKey={turnstileResetKey} onToken={setTurnstileToken} /> : null}
            {agreementReady ? (
                <div className="auth-agreement-row" data-accepted={agreementAccepted ? "true" : "false"}>
                    <Checkbox checked={agreementAccepted} onChange={(event) => setAgreementAccepted(event.target.checked)} disabled={submitting}>
                        <span className="auth-agreement-label">{t("auth.register.agree")}</span>
                    </Checkbox>
                    <button type="button" className="auth-agreement-link" onClick={() => setAgreementOpen(true)}>
                        《{agreement.title}》
                    </button>
                </div>
            ) : null}
            <Button type="primary" htmlType="submit" size="large" block loading={submitting} disabled={!canSubmit}>
                {t("auth.login.submit")}
            </Button>
            <AuthSwitchPrompt prompt={t("auth.login.noAccount")} action={t("auth.login.toRegister")} disabled={submitting} onClick={() => onViewChange("register")} />
            {showLinuxDO || showOIDC || showWechat ? (
                <>
                    <Divider plain className="auth-scene-divider auth-form-divider">
                        {t("common.or")}
                    </Divider>
                    <div className="auth-oauth-list">
                        {showLinuxDO ? (
                            <Button size="large" block icon={<LinuxDOIcon />} disabled={!canContinue} href={canContinue ? linuxDOLoginURL(next, true) : undefined}>
                                {t("auth.login.linuxdo")}
                            </Button>
                        ) : null}
                        {showOIDC ? (
                            <Button size="large" block disabled={!canContinue} href={canContinue ? oidcLoginURL(next, true) : undefined}>
                                {t("auth.login.oidc")}
                            </Button>
                        ) : null}
                        {showWechat ? (
                            <Button size="large" block icon={<MessageCircle className="size-4" aria-hidden="true" />} disabled={!canContinue} href={canContinue ? wechatLoginURL(next, true) : undefined}>
                                {t("auth.login.wechat", { defaultValue: "使用微信登录" })}
                            </Button>
                        ) : null}
                    </div>
                </>
            ) : null}
            <AuthAgreementDialog open={agreementOpen} title={agreement.title} paragraphs={agreement.paragraphs} onClose={() => setAgreementOpen(false)} />
        </form>
    );
}
