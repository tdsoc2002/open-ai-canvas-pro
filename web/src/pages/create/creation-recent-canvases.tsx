import { workspacePath, workspaceTeamId } from "@/lib/workspace-routes";
import { useTranslation } from "react-i18next";
import { useMemo, useRef, useState } from "react";
import { App } from "antd";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Clock3, Frame, LoaderCircle, PanelsTopLeft, Plus } from "@/components/ui/icons";
import { Link, useNavigate } from "react-router";

import { ProjectPreview, projectPreviewMedia } from "@/components/canvas/canvas-project-card";
import { getActiveUserScope } from "@/lib/user-scope";
import { loadCanvasProjectPage } from "@/lib/workspace-route-modules";
import { getRemoteCanvasProject, listRemoteCanvasProjectsPage, type CanvasLibrarySummary } from "@/services/api/user-data";
import { canvasDraftNavigationState, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useGlobalAgentStore } from "@/stores/use-global-agent-store";
import { useUserStore } from "@/stores/use-user-store";
import { RelativeTime } from "@/components/ui/product/relative-time";
import { trackSiteTrafficAction } from "@/services/site-traffic";
import { CanvasNodeType } from "@/types/canvas";

const RECENT_COUNT = 4;

type CanvasStarterTemplateId = "video" | "image" | "storyboard";

const CANVAS_STARTER_TEMPLATES: ReadonlyArray<{
    id: CanvasStarterTemplateId;
    titleKey: "create.recent.templateVideoTitle" | "create.recent.templateImageTitle" | "create.recent.templateStoryboardTitle";
    promptKey: "create.recent.templateVideoPrompt" | "create.recent.templateImagePrompt" | "create.recent.templateStoryboardPrompt";
}> = [
    {
        id: "video",
        titleKey: "create.recent.templateVideoTitle",
        promptKey: "create.recent.templateVideoPrompt",
    },
    {
        id: "image",
        titleKey: "create.recent.templateImageTitle",
        promptKey: "create.recent.templateImagePrompt",
    },
    {
        id: "storyboard",
        titleKey: "create.recent.templateStoryboardTitle",
        promptKey: "create.recent.templateStoryboardPrompt",
    },
];

function CanvasTemplateArtwork({ id }: { id: CanvasStarterTemplateId }) {
    if (id === "video") {
        return (
            <svg className="creation-canvas-template-art" viewBox="0 0 280 175" fill="none" aria-hidden="true">
                <rect x="78" y="28" width="170" height="92" rx="10" fill="rgba(255,255,255,0.16)" stroke="rgba(255,255,255,0.34)" />
                <rect x="86" y="36" width="154" height="76" rx="7" fill="rgba(7,35,58,0.42)" />
                <circle cx="163" cy="74" r="15" fill="rgba(255,255,255,0.22)" />
                <path d="M159 67.5L171 74L159 80.5V67.5Z" fill="#fff" />
                <g transform="translate(34 94)">
                    <rect width="156" height="38" rx="8" fill="rgba(9,32,54,0.68)" stroke="rgba(255,255,255,0.38)" />
                    <rect x="6" y="6" width="44" height="26" rx="4" fill="rgba(125,226,255,0.36)" />
                    <rect x="56" y="6" width="44" height="26" rx="4" fill="rgba(255,204,132,0.42)" />
                    <rect x="106" y="6" width="44" height="26" rx="4" fill="rgba(156,238,255,0.3)" />
                </g>
                <path d="M56 76C56 64 65 58 78 58" stroke="rgba(255,255,255,0.5)" strokeWidth="1.5" strokeDasharray="3 3" />
            </svg>
        );
    }
    if (id === "image") {
        return (
            <svg className="creation-canvas-template-art" viewBox="0 0 280 175" fill="none" aria-hidden="true">
                <rect x="24" y="50" width="108" height="68" rx="10" fill="rgba(255,255,255,0.12)" stroke="rgba(255,255,255,0.3)" />
                <rect x="36" y="63" width="38" height="6" rx="3" fill="rgba(255,255,255,0.72)" />
                <rect x="36" y="77" width="82" height="5" rx="2.5" fill="rgba(255,255,255,0.36)" />
                <rect x="36" y="88" width="70" height="5" rx="2.5" fill="rgba(255,255,255,0.28)" />
                <rect x="36" y="99" width="52" height="5" rx="2.5" fill="rgba(255,255,255,0.22)" />
                <path d="M132 84C150 84 152 74 170 74" stroke="rgba(255,255,255,0.58)" strokeWidth="1.75" />
                <circle cx="132" cy="84" r="3" fill="#fff" />
                <circle cx="170" cy="74" r="3" fill="#fff" />
                <rect x="170" y="30" width="84" height="106" rx="11" fill="rgba(14,34,94,0.52)" stroke="rgba(255,255,255,0.4)" />
                <circle cx="212" cy="68" r="18" fill="rgba(255,255,255,0.2)" />
                <path d="M184 118L203 97L218 111L229 101L242 118H184Z" fill="rgba(165,214,255,0.52)" />
            </svg>
        );
    }
    return (
        <svg className="creation-canvas-template-art" viewBox="0 0 280 175" fill="none" aria-hidden="true">
            <rect x="24" y="54" width="86" height="62" rx="10" fill="rgba(255,255,255,0.13)" stroke="rgba(255,255,255,0.3)" />
            <rect x="35" y="67" width="44" height="6" rx="3" fill="rgba(255,255,255,0.72)" />
            <rect x="35" y="81" width="62" height="5" rx="2.5" fill="rgba(255,255,255,0.34)" />
            <rect x="35" y="93" width="50" height="5" rx="2.5" fill="rgba(255,255,255,0.24)" />
            <path d="M110 85C130 85 134 54 154 54" stroke="rgba(255,255,255,0.52)" strokeWidth="1.6" />
            <path d="M110 85C130 85 134 114 154 114" stroke="rgba(255,255,255,0.52)" strokeWidth="1.6" />
            <rect x="154" y="30" width="98" height="48" rx="9" fill="rgba(24,20,76,0.48)" stroke="rgba(255,255,255,0.36)" />
            <rect x="154" y="90" width="98" height="48" rx="9" fill="rgba(24,20,76,0.48)" stroke="rgba(255,255,255,0.36)" />
            <rect x="164" y="40" width="32" height="28" rx="5" fill="rgba(255,196,136,0.38)" />
            <rect x="164" y="100" width="32" height="28" rx="5" fill="rgba(168,182,255,0.38)" />
        </svg>
    );
}

function RecentCanvasPreview({ project, userId }: { project: CanvasLibrarySummary; userId?: string }) {
    // 分页摘要只带存储键，只有 URL 的视频需要从画布正文读取。
    const needsVideoSource = project.previewNodes.some((node) => node.type === CanvasNodeType.Video) && !projectPreviewMedia(project.previewNodes, true);
    const previewQuery = useQuery({
        queryKey: ["canvas-library", userId, workspaceTeamId, "recent-preview", project.id, project.revision],
        queryFn: async ({ signal }) => {
            const { project: canvas } = await getRemoteCanvasProject(project.id, undefined, signal);
            const media = projectPreviewMedia(canvas.nodes, true);
            return media ? [media.node] : null;
        },
        enabled: Boolean(userId) && needsVideoSource,
        staleTime: Infinity,
    });

    return <ProjectPreview project={{ id: project.id, nodes: needsVideoSource ? (previewQuery.data ?? project.previewNodes) : project.previewNodes }} preferLatestImage />;
}

export function CreationRecentCanvases({ onRequireLogin, presentation = "strip" }: { onRequireLogin: () => void; presentation?: "strip" | "cards" }) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const navigate = useNavigate();
    const userId = useUserStore((state) => state.user?.id);
    const sessionHydrated = useUserStore((state) => state.hydrated);
    const canvasHydrated = useCanvasStore((state) => state.hydrated);
    const localProjects = useCanvasStore((state) => state.projects);
    const [creating, setCreating] = useState(false);
    const creatingRef = useRef(false);
    const cardCount = presentation === "cards" ? 3 : RECENT_COUNT;
    const recentQuery = useQuery({
        queryKey: ["canvas-library", userId, workspaceTeamId, "recent"],
        queryFn: ({ signal }) => listRemoteCanvasProjectsPage({ page: 1, pageSize: RECENT_COUNT, sort: "updated", signal }),
        enabled: Boolean(userId) && sessionHydrated,
    });
    const recentProjects = useMemo<CanvasLibrarySummary[]>(
        () =>
            userId
                ? recentQuery.data?.projects || []
                : [...localProjects]
                      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
                      .slice(0, RECENT_COUNT)
                      .map((project) => ({ ...project, nodeCount: project.nodes.length, previewNodes: project.nodes.slice(0, 4) })),
        [localProjects, recentQuery.data, userId],
    );
    const loading = !sessionHydrated || !canvasHydrated || Boolean(userId && recentQuery.isPending);
    const preload = () => {
        void loadCanvasProjectPage().catch(() => undefined);
    };
    const createCanvas = async (options?: { title?: string; prefillPrompt?: string }) => {
        if (!userId) {
            onRequireLogin();
            return;
        }
        if (!canvasHydrated || creatingRef.current) return;
        trackSiteTrafficAction("new_canvas");
        const scope = getActiveUserScope();
        creatingRef.current = true;
        setCreating(true);
        try {
            const id = useCanvasStore.getState().createDraftProject(options?.title || t("create.recent.untitledCanvas"));
            if (getActiveUserScope() !== scope || useUserStore.getState().user?.id !== userId) return;
            navigate(workspacePath(`/canvas/${id}`), { state: canvasDraftNavigationState(id) });
            if (options?.prefillPrompt) {
                useGlobalAgentStore.getState().requestPrefill({
                    text: options.prefillPrompt,
                    target: { canvasId: id },
                    autoSubmit: false,
                    startNewConversation: true,
                });
            }
        } catch (error) {
            if (getActiveUserScope() === scope) message.error(error instanceof Error ? error.message : t("create.recent.createFailed"));
        } finally {
            creatingRef.current = false;
            setCreating(false);
        }
    };

    if (presentation === "cards") {
        const visibleRecent = recentProjects.slice(0, cardCount);
        const fillerTemplates = CANVAS_STARTER_TEMPLATES.slice(0, Math.max(0, cardCount - visibleRecent.length));
        return (
            <section className="creation-recent-canvases is-canvas-home" aria-label={t("create.recent.listLabel")}>
                <div className="creation-canvas-cards-grid" role="list" aria-label={t("create.recent.listLabel")} aria-busy={loading}>
                    <div className="creation-canvas-strip-item" role="listitem">
                        <button type="button" className="creation-canvas-tile is-create" disabled={!sessionHydrated || !canvasHydrated || creating} onClick={() => void createCanvas()} onPointerEnter={preload} onFocus={preload}>
                            <span className="creation-canvas-thumbnail is-create">{creating ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}</span>
                            <span className="creation-canvas-copy">
                                <strong>{creating ? t("create.recent.creating") : t("create.recent.createNew")}</strong>
                            </span>
                        </button>
                    </div>
                    {loading ? (
                        Array.from({ length: cardCount }, (_, index) => (
                            <div key={index} className="creation-canvas-strip-item creation-canvas-skeleton" role="listitem" aria-label={t("create.recent.loading")}>
                                <span />
                                <span />
                            </div>
                        ))
                    ) : (
                        <>
                            {visibleRecent.map((project) => {
                                const isEmptyCanvas = project.nodeCount === 0 && project.previewNodes.length === 0;
                                return (
                                    <div className="creation-canvas-strip-item" role="listitem" key={project.id}>
                                        <Link to={workspacePath(`/canvas/${project.id}`)} className={`creation-canvas-tile${isEmptyCanvas ? " is-empty-project" : ""}`} onPointerEnter={preload} onFocus={preload} title={project.title}>
                                            <span className="creation-canvas-thumbnail" aria-hidden="true">
                                                {isEmptyCanvas ? (
                                                    <span className="creation-canvas-empty-glyph">
                                                        <Frame aria-hidden="true" />
                                                    </span>
                                                ) : (
                                                    <RecentCanvasPreview project={project} userId={userId} />
                                                )}
                                            </span>
                                            <span className="creation-canvas-copy">
                                                <strong>{project.title || t("create.recent.untitledCanvas")}</strong>
                                            </span>
                                        </Link>
                                    </div>
                                );
                            })}
                            {fillerTemplates.map((tpl) => {
                                const title = t(tpl.titleKey);
                                return (
                                    <div className="creation-canvas-strip-item" role="listitem" key={tpl.id}>
                                        <button
                                            type="button"
                                            className={`creation-canvas-tile is-template is-template-${tpl.id}`}
                                            disabled={!sessionHydrated || !canvasHydrated || creating}
                                            onClick={() => void createCanvas({ title, prefillPrompt: t(tpl.promptKey) })}
                                            onPointerEnter={preload}
                                            onFocus={preload}
                                        >
                                            <span className="creation-canvas-template-badge">{t("create.recent.templateBadge")}</span>
                                            <CanvasTemplateArtwork id={tpl.id} />
                                            <span className="creation-canvas-copy">
                                                <strong>{title}</strong>
                                            </span>
                                        </button>
                                    </div>
                                );
                            })}
                        </>
                    )}
                </div>
            </section>
        );
    }

    return (
        <section className={`creation-recent-canvases${presentation === "cards" ? " is-canvas-home" : ""}`} aria-labelledby="creation-recent-title">
            <header className="creation-section-heading">
                <h2 id="creation-recent-title">
                    <Clock3 aria-hidden="true" />
                    {t("create.recent.title")}
                </h2>
                <Link to={workspacePath("/canvas")} className="creation-section-link">
                    {t("create.recent.viewAll")}
                    <ArrowUpRight aria-hidden="true" />
                </Link>
            </header>
            <div className="creation-canvas-strip creation-scrollbar" role="list" aria-label={t("create.recent.listLabel")} aria-busy={loading}>
                <div className="creation-canvas-strip-item" role="listitem">
                    <button type="button" className="creation-canvas-tile is-create" disabled={!sessionHydrated || !canvasHydrated || creating} onClick={() => void createCanvas()} onPointerEnter={preload} onFocus={preload}>
                        <span className="creation-canvas-thumbnail is-create">{creating ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}</span>
                        <span className="creation-canvas-copy">
                            <strong>{creating ? t("create.recent.creating") : t("create.recent.create")}</strong>
                        </span>
                    </button>
                </div>
                {loading ? (
                    Array.from({ length: cardCount }, (_, index) => (
                        <div key={index} className="creation-canvas-strip-item creation-canvas-skeleton" role="listitem" aria-label={t("create.recent.loading")}>
                            <span />
                            <span />
                        </div>
                    ))
                ) : userId && recentQuery.isError ? (
                    <div className="creation-canvas-strip-state" role="listitem">
                        <span role="alert">{t("create.recent.loadFailed")}</span>
                        <button type="button" onClick={() => void recentQuery.refetch()} disabled={recentQuery.isFetching}>
                            {recentQuery.isFetching ? t("create.recent.retrying") : t("common.retry")}
                        </button>
                    </div>
                ) : recentProjects.length ? (
                    recentProjects.slice(0, cardCount).map((project) => (
                        <div className="creation-canvas-strip-item" role="listitem" key={project.id}>
                            <Link to={workspacePath(`/canvas/${project.id}`)} className="creation-canvas-tile" onPointerEnter={preload} onFocus={preload} title={project.title}>
                                <span className="creation-canvas-thumbnail" aria-hidden="true">
                                    <RecentCanvasPreview project={project} userId={userId} />
                                </span>
                                <span className="creation-canvas-copy">
                                    <strong>{project.title || t("create.recent.untitledCanvas")}</strong>
                                    <small>
                                        {t("create.recent.nodeCount", { count: project.nodeCount })} · <RelativeTime value={project.updatedAt} />
                                    </small>
                                </span>
                            </Link>
                        </div>
                    ))
                ) : (
                    <div className="creation-canvas-strip-state" role="listitem">
                        <PanelsTopLeft aria-hidden="true" />
                        <span>{userId ? t("create.recent.empty") : t("create.recent.loginHint")}</span>
                        {!userId ? (
                            <button type="button" onClick={onRequireLogin}>
                                {t("shell.login")}
                            </button>
                        ) : null}
                    </div>
                )}
            </div>
        </section>
    );
}
