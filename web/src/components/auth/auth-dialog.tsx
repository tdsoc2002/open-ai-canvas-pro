import { useReducedMotion } from "motion/react";
import { useState } from "react";
import { Clapperboard, LayoutGrid, Sparkles } from "@/components/ui/icons";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { BrandLogo } from "@/components/brand/brand-logo";
import { SiteComplianceFooter } from "@/components/layout/site-compliance-footer";
import { AnimatedBrandMark } from "@/components/ui/animated-icon";
import { AppModal } from "@/components/ui/product/app-modal";
import { useAuthDialogStore } from "@/stores/use-auth-dialog-store";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useUserStore } from "@/stores/use-user-store";
import { AuthPanel } from "./auth-panel";
import "./auth-dialog.css";

const DEFAULT_AUTH_STAGE_IMAGE = "/images/auth-stage-canyon.webp";

const STAGE_FEATURES = [
    { key: "drama", icon: Clapperboard },
    { key: "canvas", icon: LayoutGrid },
    { key: "agent", icon: Sparkles },
] as const;

function currentPath() {
    return window.location.pathname + window.location.search + window.location.hash;
}

export default function AuthDialog() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const open = useAuthDialogStore((state) => state.open);
    const view = useAuthDialogStore((state) => state.view);
    const next = useAuthDialogStore((state) => state.next);
    const setView = useAuthDialogStore((state) => state.setView);
    const closeDialog = useAuthDialogStore((state) => state.closeDialog);
    const signedIn = useUserStore((state) => Boolean(state.user));

    const dismiss = () => {
        closeDialog();
        if (view === "wechat-registration") void navigate(currentPath(), { replace: true });
    };

    // 登录过程中会话切换会重挂整棵应用，这里在提交时捕获 next，不依赖弹窗仍在渲染。
    const finish = (target = next) => {
        closeDialog();
        if (view === "wechat-registration") {
            void navigate(target ?? currentPath(), { replace: true });
        } else if (target && target !== currentPath()) {
            void navigate(target);
        }
    };

    return (
        <AppModal
            flush
            centered
            open={open && !signedIn}
            onCancel={dismiss}
            footer={null}
            width="min(940px, calc(100vw - 32px))"
            className="auth-dialog"
            // 视觉标题在右侧面板内；这里只为对话框提供无障碍名称。
            title={<span className="sr-only">{t("auth.panel.dialogLabel")}</span>}
            styles={{ header: { margin: 0, padding: 0 } }}
        >
            <div className="auth-dialog-layout">
                <AuthDialogStage />
                <div className="auth-dialog-form">
                    <div className="auth-dialog-form-inner">
                        <AuthPanel view={view} onViewChange={setView} next={next ?? currentPath()} onAuthenticated={finish} />
                    </div>
                    <SiteComplianceFooter className="auth-dialog-footer" />
                </div>
            </div>
        </AppModal>
    );
}

function AuthDialogStage() {
    const { t } = useTranslation();
    const appearance = useAppearanceStore((state) => state.appearance);
    const reducedMotion = useReducedMotion();
    const [failedImageSrc, setFailedImageSrc] = useState("");

    const videoActive = Boolean(appearance.authVideoUrl && appearance.authVideoAutoplay && !reducedMotion);
    const usesDefaultMedia = !videoActive && !appearance.authVideoPosterUrl;
    const imageSrc = appearance.authVideoPosterUrl || DEFAULT_AUTH_STAGE_IMAGE;

    return (
        <aside className="auth-dialog-stage" data-default-media={usesDefaultMedia}>
            {videoActive ? (
                <video
                    className="auth-dialog-stage-media"
                    src={appearance.authVideoUrl}
                    poster={imageSrc}
                    autoPlay
                    muted
                    loop
                    playsInline
                    preload="metadata"
                />
            ) : failedImageSrc !== imageSrc ? (
                <img
                    className="auth-dialog-stage-media"
                    src={imageSrc}
                    alt=""
                    decoding="async"
                    onError={() => setFailedImageSrc(imageSrc)}
                />
            ) : null}
            <div aria-hidden className="auth-dialog-stage-scrim" />

            <div className="auth-dialog-brand">
                <BrandLogo theme="dark" className="auth-dialog-brand-logo" alt="" fallback={<AnimatedBrandMark size={26} />} />
                <span>{appearance.brandName}</span>
            </div>

            <div className="auth-dialog-stage-bottom">
                <div className="auth-dialog-stage-copy">
                    <p className="auth-dialog-stage-title">{appearance.authHeroTitle}</p>
                    <p className="auth-dialog-stage-tagline">{appearance.authHeroDescription || t("auth.panel.tagline")}</p>
                </div>

                <ul className="auth-dialog-features">
                    {STAGE_FEATURES.map(({ key, icon: Icon }) => (
                        <li key={key} className="auth-dialog-feature">
                            <Icon aria-hidden />
                            <span>{t(`auth.panel.features.${key}.title`)}</span>
                        </li>
                    ))}
                </ul>
            </div>
        </aside>
    );
}
