import { Popover } from "antd";
import { Switch } from "@/components/ui/base/switch";
import moon from "react-useanimations/lib/moon";
import sun from "react-useanimations/lib/sun";
import user from "react-useanimations/lib/user";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { AuthLoginLink } from "@/components/auth/auth-login-link";
import { AnimatedIcon } from "@/components/ui/animated-icon";
import { WorkspaceAccountCard } from "./workspace-account-card";
import { UserAvatar } from "./user-avatar";
import { UserGroupAvatarRing } from "./user-group-badge";
import { openWorkspaceWallet } from "@/lib/workspace-wallet";
import { useThemeStore, type ThemeName } from "@/stores/use-theme-store";
import { useUserStore } from "@/stores/use-user-store";

/** 顶部账户菜单可跟随当前工作区的主题偏好。 */
export function WorkspaceAccountMenu({ themePreference }: { themePreference?: { theme: ThemeName; onChange: (theme: ThemeName) => void } }) {
    const workspaceTheme = useThemeStore((state) => state.theme);
    const setWorkspaceTheme = useThemeStore((state) => state.setTheme);
    const theme = themePreference?.theme ?? workspaceTheme;
    const setTheme = themePreference?.onChange ?? setWorkspaceTheme;
    const user = useUserStore((state) => state.user);
    const hydrated = useUserStore((state) => state.hydrated);
    const [menuOpen, setMenuOpen] = useState(false);
    const { t } = useTranslation();
    if (!hydrated) {
        return <span className="size-9 animate-pulse rounded-[var(--r-md)] bg-foreground/[.06]" aria-hidden />;
    }

    return user ? (
        <>
            <Popover
                trigger="click"
                placement="bottomRight"
                arrow={false}
                rootClassName="workspace-account-popover"
                open={menuOpen}
                onOpenChange={setMenuOpen}
                content={
                    <WorkspaceAccountCard
                        onNavigate={() => setMenuOpen(false)}
                        onWallet={() => {
                            setMenuOpen(false);
                            openWorkspaceWallet();
                        }}
                    >
                        <div className="workspace-account-menu-footer">
                            <label className="workspace-account-menu-row">
                                <AnimatedIcon animation={theme === "dark" ? moon : sun} size={18} />
                                <span className="workspace-account-menu-label">{t(themePreference ? "canvasC.toolbar.appearance" : "shell.darkMode")}</span>
                                {themePreference ? <span className="workspace-account-menu-theme-state">{t(theme === "dark" ? "settings.preferences.themeDark" : "settings.preferences.themeLight")}</span> : null}
                                <Switch size="sm" checked={theme === "dark"} onChange={(checked) => setTheme(checked ? "dark" : "light")} aria-label={t("shell.darkMode")} />
                            </label>
                        </div>
                    </WorkspaceAccountCard>
                }
            >
                <button type="button" className="app-workspace-topbar-icon-button app-workspace-account-trigger" aria-label={t("shell.accountMenu")} aria-expanded={menuOpen} title={user.displayName || user.username}>
                    <UserGroupAvatarRing>
                        <UserAvatar user={user} className="size-6 rounded-[var(--r-md)]" />
                    </UserGroupAvatarRing>
                </button>
            </Popover>
        </>
    ) : (
        <AuthLoginLink className="inline-flex items-center gap-2 px-2 text-xs text-foreground/55" aria-label={t("shell.login")} title={t("shell.login")}>
            <AnimatedIcon animation={user} size={20} />
            <span className="hidden sm:inline">{t("shell.guestShort")}</span>
        </AuthLoginLink>
    );
}
