import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { App, Button, Checkbox, Input, Skeleton } from "antd";
import { Info, TriangleAlert } from "@/components/ui/icons";
import { useTranslation } from "react-i18next";

import { clearReferralCode, readReferralCode } from "@/lib/auth-entry";
import { getAuthSession, invalidateAuthSessionCache, register } from "@/services/api/auth";
import { ApiError } from "@/services/api/request";
import { emptyVerification, registrationMethods, registrationVerificationRequired, type VerificationDraft, type VerificationMethod } from "@/services/api/verification";
import { AuthAgreementDialog, AuthNotice, AuthSwitchPrompt, AuthTabs, authTabId, authTabPanelId, useAuthAgreement, type AuthFormProps } from "./auth-form-parts";
import { TurnstileWidget } from "./turnstile-widget";
import { VerificationFields } from "./verification-fields";

export function AuthRegistrationForm({ settings, settingsFailed, onReloadSettings, onAuthenticated, onViewChange }: AuthFormProps) {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const tabsId = useId();
    const [username, setUsername] = useState("");
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [verificationByMethod, setVerificationByMethod] = useState<Partial<Record<VerificationMethod, VerificationDraft>>>({});
    const [chosenMethod, setChosenMethod] = useState<VerificationMethod | null>(null);
    const [agreementAccepted, setAgreementAccepted] = useState(false);
    const [agreementOpen, setAgreementOpen] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [retryCountdown, setRetryCountdown] = useState(0);
    const [createdUserId, setCreatedUserId] = useState<string | null>(null);
    const [turnstileToken, setTurnstileToken] = useState("");
    const [turnstileResetKey, setTurnstileResetKey] = useState(0);
    const [referralCode] = useState(readReferralCode);
    const submissionRef = useRef(false);
    const recoveryNoticeRef = useRef<HTMLSpanElement>(null);
    const agreement = useAuthAgreement(settings);

    const canRegister = Boolean(settings && (settings.firstUser || settings.registrationEnabled));
    const verificationRequired = Boolean(settings && registrationVerificationRequired(settings));
    const methods = settings && verificationRequired ? registrationMethods(settings) : [];
    const method = chosenMethod && methods.includes(chosenMethod) ? chosenMethod : methods[0];
    const verification = method ? (verificationByMethod[method] ?? emptyVerification) : emptyVerification;
    const useUsername = !method || method === "sms";
    const turnstileRequired = Boolean(settings?.turnstileEnabled && settings.turnstileSiteKey);

    useEffect(() => {
        if (retryCountdown <= 0) return;
        const timer = window.setTimeout(() => setRetryCountdown((value) => Math.max(0, value - 1)), 1000);
        return () => window.clearTimeout(timer);
    }, [retryCountdown]);

    useEffect(() => {
        if (createdUserId !== null) recoveryNoticeRef.current?.focus();
    }, [createdUserId]);

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (submissionRef.current || retryCountdown > 0) return;
        if (createdUserId === null) {
            if (!canRegister || settingsFailed || (verificationRequired && !method) || (turnstileRequired && !turnstileToken)) return;
            if (!agreementAccepted) {
                message.warning(t("auth.register.agreeFirst", { title: agreement.title }));
                return;
            }
            if (password !== confirmPassword) {
                message.error(t("auth.register.mismatch"));
                return;
            }
            if (method && !verification.ticket) {
                message.error(t("auth.register.needCode"));
                return;
            }
        }

        submissionRef.current = true;
        setSubmitting(true);
        let userId = createdUserId;
        try {
            if (userId === null) {
                const result = await register({
                    ...(method ? verification : {}),
                    username: useUsername ? username.trim() : "",
                    email: useUsername ? email.trim() : verification.email,
                    password,
                    acceptedTerms: agreementAccepted,
                    referralCode: referralCode || undefined,
                    turnstileToken: turnstileToken || undefined,
                });
                // 注册已成功，恢复会话失败时只允许重试读取已创建的账号。
                userId = result.user?.id || "";
                setCreatedUserId(userId);
                clearReferralCode();
                if (!settings?.firstUser) window.sessionStorage.setItem("yingce:model-setup-guide", "1");
            }

            invalidateAuthSessionCache();
            const session = await getAuthSession();
            if (!userId || session.user?.id !== userId || session.user.status !== "active") throw new Error(t("auth.login.sessionUnavailable"));
            const { applyUserSession } = await import("@/lib/user-session");
            await applyUserSession(session);
            message.success(settings?.firstUser ? t("auth.register.adminCreated") : t("auth.register.success"));
            onAuthenticated();
        } catch (error) {
            if (userId === null) {
                if (error instanceof ApiError && error.status === 429) setRetryCountdown(Math.max(1, Math.ceil((error.retryAfterMs ?? 60000) / 1000)));
                if (turnstileRequired) {
                    setTurnstileToken("");
                    setTurnstileResetKey((value) => value + 1);
                }
            }
            message.error(error instanceof Error ? error.message : t("auth.register.failed"));
        } finally {
            submissionRef.current = false;
            setSubmitting(false);
        }
    };

    const backToLogin = <AuthSwitchPrompt prompt={t("auth.register.hasAccount")} action={t("auth.register.toLogin")} disabled={submitting} onClick={() => onViewChange("login")} />;

    if (createdUserId !== null) {
        return (
            <form onSubmit={submit} className="auth-form">
                <AuthNotice icon={<Info className="size-3.5" />} tone="blue">
                    <span ref={recoveryNoticeRef} role="status" tabIndex={-1}>
                        {t("auth.login.registrationSessionPending")}
                    </span>
                </AuthNotice>
                <Button type="primary" htmlType="submit" size="large" block loading={submitting} disabled={submitting}>
                    {t("auth.login.retrySession")}
                </Button>
                {backToLogin}
            </form>
        );
    }

    if (settingsFailed || !canRegister || (verificationRequired && !method)) {
        return (
            <div className="auth-form">
                {!settings && !settingsFailed ? (
                    <Skeleton active title={false} paragraph={{ rows: 3 }} />
                ) : (
                    <AuthNotice icon={<TriangleAlert className="size-3.5" />}>
                        {settingsFailed ? (
                            <span>
                                {t("auth.register.settingsFailed")}{" "}
                                <button type="button" className="auth-form-link is-strong" onClick={onReloadSettings}>
                                    {t("auth.register.reload")}
                                </button>
                            </span>
                        ) : (
                            t(canRegister ? "auth.register.noMethod" : "auth.register.closed")
                        )}
                    </AuthNotice>
                )}
                {backToLogin}
            </div>
        );
    }

    return (
        <form onSubmit={submit} className="auth-form">
            {settings?.firstUser ? (
                <AuthNotice icon={<Info className="size-3.5" />} tone="blue">
                    {t("auth.register.firstUser")}
                </AuthNotice>
            ) : null}
            {method && methods.length > 1 ? (
                <AuthTabs
                    id={tabsId}
                    label={t("auth.register.method")}
                    items={methods.map((value) => ({ value, label: t(value === "sms" ? "auth.register.smsTab" : "auth.register.emailTab") }))}
                    value={method}
                    disabled={submitting}
                    onChange={setChosenMethod}
                />
            ) : null}
            <div {...(method && methods.length > 1 ? { role: "tabpanel", id: authTabPanelId(tabsId), "aria-labelledby": authTabId(tabsId, method) } : {})} className="auth-form-fields">
                {method ? <VerificationFields key={method} purpose="register" method={method} value={verification} onChange={(value) => setVerificationByMethod((drafts) => ({ ...drafts, [method]: value }))} disabled={submitting} /> : null}
                {useUsername ? (
                    <Input
                        size="large"
                        value={username}
                        onChange={(event) => setUsername(event.target.value)}
                        aria-label={t("auth.register.username")}
                        placeholder={t("auth.register.usernamePlaceholder")}
                        autoComplete="username"
                        required
                        disabled={submitting}
                    />
                ) : null}
                {useUsername ? (
                    <Input
                        size="large"
                        type="email"
                        value={email}
                        onChange={(event) => setEmail(event.target.value)}
                        aria-label={settings?.emailRequired ? t("auth.verification.email") : t("auth.register.emailOptional")}
                        placeholder={settings?.emailRequired ? t("auth.login.emailRequiredPlaceholder") : t("auth.register.emailPlaceholder")}
                        autoComplete="email"
                        required={settings?.emailRequired}
                        disabled={submitting}
                    />
                ) : null}
                <Input.Password
                    size="large"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    aria-label={t("auth.register.password")}
                    placeholder={t("auth.register.passwordPlaceholder")}
                    autoComplete="new-password"
                    required
                    disabled={submitting}
                />
                <Input.Password
                    size="large"
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    aria-label={t("auth.register.confirmPassword")}
                    placeholder={t("auth.register.confirmPlaceholder")}
                    autoComplete="new-password"
                    required
                    disabled={submitting}
                />
            </div>
            {turnstileRequired ? <TurnstileWidget siteKey={settings?.turnstileSiteKey ?? ""} resetKey={turnstileResetKey} onToken={setTurnstileToken} /> : null}
            <div className="auth-agreement-row" data-accepted={agreementAccepted ? "true" : "false"}>
                <Checkbox checked={agreementAccepted} onChange={(event) => setAgreementAccepted(event.target.checked)} disabled={submitting}>
                    <span className="auth-agreement-label">{t("auth.register.agree")}</span>
                </Checkbox>
                <button type="button" className="auth-agreement-link" onClick={() => setAgreementOpen(true)}>
                    《{agreement.title}》
                </button>
            </div>
            <Button type="primary" htmlType="submit" size="large" block loading={submitting} disabled={retryCountdown > 0 || !agreementAccepted || (turnstileRequired && !turnstileToken)}>
                {retryCountdown > 0 ? t("auth.register.retryIn", { seconds: retryCountdown }) : t("auth.register.submit")}
            </Button>
            {backToLogin}
            <AuthAgreementDialog open={agreementOpen} title={agreement.title} paragraphs={agreement.paragraphs} onClose={() => setAgreementOpen(false)} />
        </form>
    );
}
