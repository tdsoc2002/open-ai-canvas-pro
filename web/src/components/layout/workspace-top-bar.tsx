import { Link, useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import { currentLocale } from "@/i18n";
import { formatCreditDisplay } from "@/constant/credits";

import { BrandLogoFrame } from "@/components/brand/brand-logo";
import { TopbarFeedbackButton } from "@/components/feedback/topbar-feedback-button";
import { SystemAnnouncementCenter } from "@/components/layout/system-announcement-center";
import { WorkspaceAccountMenu } from "@/components/layout/workspace-account-menu";
import { useThemePack } from "@/themes/use-theme-pack";
import { WorkspaceTopBarExtensionSlot } from "@/components/layout/workspace-top-bar-extension";
import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { LanguageMenu } from "@/components/layout/language-menu";
import { useThemeStore } from "@/stores/use-theme-store";
import { useUserStore } from "@/stores/use-user-store";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useWalletBalance } from "@/hooks/use-wallet-balance";
import { useSpaceCreditOverview } from "@/hooks/use-space-credit-overview";
import { cn } from "@/lib/utils";
import { openWorkspaceWallet } from "@/lib/workspace-wallet";
import { workspacePageTitleKey } from "@/lib/workspace-page-title";
import { workspacePagePath } from "@/lib/workspace-routes";
import { teamCredits, teamIdFromPath } from "@/lib/team-query-keys";
import { openTeamInvitations } from "./team-invitation-center";
import { openSpaceDirectory } from "./team-space-directory";
import { TeamSpaceSwitcher } from "./team-space-switcher";
import { BrandMark, Coins, PanelLeftClose, PanelLeftOpen, UserPlus } from "@/components/ui/icons";

const TEAM_PAGE_TITLES: Record<string, string> = { "/members": "成员与邀请", "/wallet": "团队积分" };

export function WorkspaceTopBar({ sidebarOpen, onToggleSidebar, onNavigate }: { sidebarOpen: boolean; onToggleSidebar: () => void; onNavigate: () => void }) {
    const brandName = useAppearanceStore((state) => state.appearance.brandName);
    const logoConfigured = useAppearanceStore((state) => state.appearance.logoConfigured);
    const { t } = useTranslation();
    const theme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    const user = useUserStore((state) => state.user);
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const teamsEnabled = useUserStore((state) => state.features.teamsEnabled);
    const BalanceMark = useThemePack()?.creditMark ?? Coins;
    const { pathname } = useLocation();
    const teamId = teamIdFromPath(pathname);
    const { availableMicrocredits } = useWalletBalance(user?.id, creditsEnabled && !teamsEnabled);
    const overview = useSpaceCreditOverview();
    const data = overview.isError ? undefined : overview.data;
    const scopedCredit = data?.spaces.find((space) => space.teamId === teamId);
    const spaceCredit = teamId ? scopedCredit : data?.personal;
    const spaceBalance = spaceCredit ? teamCredits(spaceCredit.availableMicrocredits) : "—";
    const spaceTitle = teamId ? "本空间积分" : "个人积分";
    const spaceLabel = `${spaceTitle} ${spaceBalance}，查看各空间额度`;
    const pagePath = workspacePagePath(pathname);
    const sectionKey = workspacePageTitleKey(pagePath);
    const pageTitle = sectionKey ? t(sectionKey) : pagePath === "/teams" ? "公司与团队" : teamId ? TEAM_PAGE_TITLES[pagePath] : undefined;
    const balance = availableMicrocredits === null ? "--" : formatCreditDisplay(availableMicrocredits, currentLocale());
    const showSpaceSwitcher = Boolean(user && teamsEnabled);
    const toggleLabel = t(sidebarOpen ? "shell.collapseSidebar" : "shell.expandSidebar");

    return (
        <header className={cn("app-workspace-topbar", showSpaceSwitcher && "has-space-switcher")}>
            <div className="app-workspace-topbar-start">
                <div className="app-workspace-topbar-identity">
                    <Link to="/" onClick={onNavigate} className="app-workspace-topbar-brand" aria-label={t("shell.brandHome", { brand: brandName })}>
                        <BrandLogoFrame className={cn("app-workspace-brand-mark grid shrink-0 place-items-center", !logoConfigured && "is-builtin")} logoClassName="size-5 object-contain" alt="" fallback={<BrandMark size={18} />} />
                        <span className="app-workspace-brand-wordmark truncate">{brandName}</span>
                    </Link>
                    <button type="button" className="app-workspace-topbar-icon-button" aria-controls="workspace-sidebar" aria-expanded={sidebarOpen} aria-label={toggleLabel} title={toggleLabel} onClick={onToggleSidebar}>
                        {sidebarOpen ? <PanelLeftClose size={16} aria-hidden /> : <PanelLeftOpen size={16} aria-hidden />}
                    </button>
                </div>
                {showSpaceSwitcher ? (
                    <div className="app-workspace-topbar-space">
                        <TeamSpaceSwitcher onNavigate={onNavigate} />
                    </div>
                ) : null}
                {pageTitle ? (
                    <div className="app-workspace-topbar-breadcrumb">
                        <span className="truncate" aria-current="page">
                            {pageTitle}
                        </span>
                    </div>
                ) : null}
            </div>
            <WorkspaceTopBarExtensionSlot />
            <div className="app-workspace-topbar-actions">
                {creditsEnabled && (
                    <div className="app-workspace-topbar-wallet">
                        {teamsEnabled && user ? (
                            <button type="button" className="app-workspace-topbar-credit-pill space-credit-pill" aria-haspopup="dialog" aria-label={spaceLabel} title={spaceLabel} onClick={openSpaceDirectory}>
                                <BalanceMark aria-hidden />
                                {teamId ? <span>{spaceTitle}</span> : null}
                                <strong>{spaceBalance}</strong>
                            </button>
                        ) : (
                            <button type="button" className="app-workspace-topbar-credit-pill" aria-label={t("shell.openWallet", { balance })} onClick={() => openWorkspaceWallet()}>
                                <BalanceMark aria-hidden />
                                <strong>{balance}</strong>
                                <span>{t("shell.credits")}</span>
                            </button>
                        )}
                        {teamsEnabled && teamId ? (
                            <Link className="app-workspace-topbar-topup" to={`/teams/${encodeURIComponent(teamId)}/wallet`}>
                                查看额度
                            </Link>
                        ) : (
                            <button type="button" className="app-workspace-topbar-topup" onClick={() => openWorkspaceWallet({ tab: "topup", category: "credits" })}>
                                {t("account.wallet.tabTopup")}
                            </button>
                        )}
                    </div>
                )}
                <div className="app-workspace-topbar-utilities">
                    <LanguageMenu />
                    {user ? <TopbarFeedbackButton /> : null}
                    {user && teamsEnabled ? (
                        <button type="button" className="app-workspace-topbar-icon-button" aria-label="团队邀请" title="团队邀请" onClick={openTeamInvitations}>
                            <UserPlus size={18} />
                        </button>
                    ) : null}
                    {user ? <SystemAnnouncementCenter userId={user.id} className="app-workspace-topbar-icon-button" autoOpen /> : null}
                    <AnimatedThemeToggler className="app-workspace-topbar-icon-button" theme={theme} onThemeChange={setTheme} aria-label={t("shell.toggleTheme")} />
                </div>
                <WorkspaceAccountMenu />
            </div>
        </header>
    );
}
