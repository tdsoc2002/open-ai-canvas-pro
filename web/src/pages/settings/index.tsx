import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import { App, Button } from "antd";
import { ArrowLeft, Boxes, Bug, Inbox, MessageSquareText, ShieldCheck, SlidersHorizontal, UserRound, BookMarked } from "@/components/ui/icons";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";

import { aceternityMotion } from "@/lib/aceternity-motion";

import { refreshSystemChannels } from "@/lib/user-session";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { ModelDefaultGrid } from "./model-default-grid";
import { PromptPreferencesPane } from "./prompt-preferences-pane";
import DiagnosticsPanel from "./diagnostics-panel";
import AgentMemoryPane from "./agent-memory-pane";
import { ProfilePane } from "./profile-pane";
import { FeedbackInboxPane } from "./feedback-inbox-pane";
import { ArkAssetsPane } from "./ark-assets-pane";
import { PreferencesPane } from "./preferences-pane";
import { arkPortraitOverviewQueryKey, getArkPortraitOverview } from "@/services/api/ark-portraits";
import "./settings-page.css";

type ConfigSectionKey = "profile" | "models" | "preferences" | "prompts" | "agent-memory" | "ark-assets" | "diagnostics" | "feedbacks";
type ConfigSectionGroup = "general" | "creation" | "integrations" | "support";

const configSectionGroups: ConfigSectionGroup[] = ["general", "creation", "integrations", "support"];

/**
 * 分类按用途分组，名称与说明由翻译字典提供。
 * 分组名在 settings.groups.<group>，分类名称与说明在 settings.sections.<key>。
 */
const configSections: Array<{ key: ConfigSectionKey; group: ConfigSectionGroup; icon: ReactNode }> = [
    { key: "profile", group: "general", icon: <UserRound className="size-4" /> },
    { key: "preferences", group: "general", icon: <SlidersHorizontal className="size-4" /> },
    { key: "models", group: "creation", icon: <Boxes className="size-4" /> },
    { key: "prompts", group: "creation", icon: <MessageSquareText className="size-4" /> },
    { key: "agent-memory", group: "creation", icon: <BookMarked className="size-4" /> },
    { key: "ark-assets", group: "integrations", icon: <ShieldCheck className="size-4" /> },
    { key: "feedbacks", group: "support", icon: <Inbox className="size-4" /> },
    { key: "diagnostics", group: "support", icon: <Bug className="size-4" /> },
];

export default function SettingsPage() {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const reducedMotion = useReducedMotion();
    const navGroupId = useId();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const requestedSection = searchParams.get("section");
    const userId = useUserStore((state) => state.user?.id);
    const isAdmin = useUserStore((state) => state.user?.role === "admin");
    const effectiveConfig = useEffectiveConfig();
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const shouldPromptContinue = searchParams.get("continue") === "1";
    // 方舟素材库只在管理员开放后显示；读取中或读取失败时，仅在链接直达该分类时保留入口，由分类内展示加载与重试。
    const arkOverviewQuery = useQuery({ queryKey: arkPortraitOverviewQueryKey, queryFn: ({ signal }) => getArkPortraitOverview(signal), enabled: Boolean(userId), staleTime: 60_000 });
    const arkAssetsVisible = arkOverviewQuery.data ? arkOverviewQuery.data.enabled : requestedSection === "ark-assets";
    const visibleConfigSections = configSections.filter((section) => section.key !== "ark-assets" || arkAssetsVisible);
    const activeTab = visibleConfigSections.find((section) => section.key === requestedSection)?.key ?? (shouldPromptContinue ? "models" : "profile");

    useEffect(() => {
        if (!userId) return;
        let cancelled = false;
        void refreshSystemChannels().catch((error) => {
            if (!cancelled) message.warning(error instanceof Error ? t("account.settings.systemRefreshFailedWith", { error: error.message }) : t("account.settings.systemRefreshFailed"));
        });
        return () => {
            cancelled = true;
        };
    }, [message, t, userId]);

    const selectSection = (section: ConfigSectionKey) => {
        const next = new URLSearchParams(searchParams);
        next.set("section", section);
        setSearchParams(next, { replace: true });
    };

    const finishConfig = () => {
        if (!effectiveConfig.models.length) {
            selectSection("models");
            message.error(t("account.settings.noSystemModel"));
            return;
        }
        message.success(t("account.settings.saved"));
        navigate(-1);
    };

    const panes: Record<ConfigSectionKey, ReactNode> = {
        profile: (
            <SettingsPane>
                <ProfilePane key={userId} />
            </SettingsPane>
        ),
        models: (
            <SettingsPane>
                <div className="settings-pane-header">
                    <div className="min-w-0">
                        <h2>{t("settings.sections.models.label")}</h2>
                    </div>
                </div>
                <div className="settings-section">
                    <ModelDefaultGrid config={effectiveConfig} onChange={(key, model) => updateConfig(key, model)} />
                </div>
            </SettingsPane>
        ),
        preferences: (
            <SettingsPane>
                <PreferencesPane />
            </SettingsPane>
        ),
        prompts: (
            <SettingsPane fill>
                <PromptPreferencesPane />
            </SettingsPane>
        ),
        "agent-memory": (
            <SettingsPane fill>
                <div className="settings-section h-full">
                    <AgentMemoryPane />
                </div>
            </SettingsPane>
        ),
        diagnostics: (
            <SettingsPane>
                <DiagnosticsPanel isAdmin={isAdmin} taskId={isAdmin ? searchParams.get("taskId") || undefined : undefined} projectId={searchParams.get("projectId") || undefined} />
            </SettingsPane>
        ),
        "ark-assets": (
            <SettingsPane>
                <ArkAssetsPane />
            </SettingsPane>
        ),
        feedbacks: (
            <SettingsPane fill>
                <FeedbackInboxPane />
            </SettingsPane>
        ),
    };

    return (
        <main className="settings-page app-workspace-page app-user-workspace flex h-full min-h-0 flex-col text-foreground">
            {shouldPromptContinue ? (
                <div className="settings-topbar shrink-0">
                    <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                        <Button icon={<ArrowLeft className="size-4" />} onClick={() => navigate(-1)}>
                            {t("settings.back")}
                        </Button>
                        <Button type="primary" onClick={finishConfig}>
                            {t("settings.saveAndBack")}
                        </Button>
                    </div>
                </div>
            ) : null}
            <div className="settings-library-frame flex min-h-0 flex-1 flex-col md:flex-row">
                <aside className="settings-nav-panel w-full shrink-0 md:w-[200px]">
                    <LayoutGroup id={navGroupId}>
                        <nav className="thin-scrollbar flex gap-1 overflow-x-auto p-2 md:block md:p-2" aria-label={t("settings.nav")}>
                            {configSectionGroups.map((group) => {
                                const items = visibleConfigSections.filter((section) => section.group === group);
                                if (!items.length) return null;
                                return (
                                    <div key={group} className="settings-nav-group contents md:block md:space-y-1" role="group" aria-labelledby={`settings-nav-group-${group}`}>
                                        <p id={`settings-nav-group-${group}`} className="settings-nav-group-label hidden md:block">
                                            {t(`settings.groups.${group}`)}
                                        </p>
                                        {items.map((item) => {
                                            const selected = item.key === activeTab;
                                            return (
                                                <button
                                                    key={item.key}
                                                    type="button"
                                                    data-no-press
                                                    className={`settings-nav-item relative isolate flex h-9 shrink-0 items-center gap-2 rounded-md px-3 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:w-full md:gap-3 ${selected ? "is-active" : "text-foreground/58 hover:bg-muted/55 hover:text-foreground"}`}
                                                    onClick={() => selectSection(item.key)}
                                                    aria-current={selected ? "page" : undefined}
                                                >
                                                    {selected ? (
                                                        <motion.span
                                                            layoutId="settings-nav-active-pill"
                                                            aria-hidden="true"
                                                            className="settings-nav-active-pill pointer-events-none absolute inset-0 -z-10 rounded-[inherit] bg-[var(--workspace-nav-active-bg)]"
                                                            transition={reducedMotion ? { duration: 0 } : aceternityMotion.spring.pill}
                                                        />
                                                    ) : null}
                                                    <span className={`shrink-0 transition-colors ${selected ? "text-[var(--workspace-accent)]" : ""}`}>{item.icon}</span>
                                                    <span className="whitespace-nowrap text-sm font-medium">{t(`settings.sections.${item.key}.label`)}</span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                );
                            })}
                        </nav>
                    </LayoutGroup>
                </aside>
                <section className="settings-content flex min-h-0 min-w-0 flex-1 flex-col">
                    <div className="app-workspace-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 md:px-6 md:py-5">
                        <motion.div
                            key={activeTab}
                            initial={reducedMotion ? false : { opacity: 0, y: 4 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: aceternityMotion.duration.enter, ease: aceternityMotion.easing.enter }}
                            className={`settings-pane-root ${activeTab === "prompts" || activeTab === "feedbacks" || activeTab === "agent-memory" ? "h-full w-full" : "mx-auto w-full max-w-none"}`}
                        >
                            {panes[activeTab]}
                        </motion.div>
                    </div>
                </section>
            </div>
        </main>
    );
}

function SettingsPane({ children, fill = false }: { children: ReactNode; fill?: boolean }) {
    return <div className={fill ? "settings-pane h-full" : "settings-pane"}>{children}</div>;
}
