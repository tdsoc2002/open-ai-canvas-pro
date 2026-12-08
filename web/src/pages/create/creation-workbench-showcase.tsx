import { useQuery } from "@tanstack/react-query";
import { App } from "antd";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";

import { ProjectPreview, projectPreviewMedia } from "@/components/canvas/canvas-project-card";
import { ArrowUpRight, ChevronLeft, ChevronRight, Film, Image as ImageIcon, LoaderCircle, PanelsTopLeft, Plus } from "@/components/ui/icons";
import { RelativeTime } from "@/components/ui/product/relative-time";
import { useRecentCanvasProjects } from "@/hooks/use-recent-canvas-projects";
import { getActiveUserScope } from "@/lib/user-scope";
import { loadCanvasProjectPage, preloadWorkspaceRoute } from "@/lib/workspace-route-modules";
import { workspacePath, workspaceTeamId } from "@/lib/workspace-routes";
import { homeCarouselImageURL } from "@/services/api/appearance";
import { getRemoteCanvasProject, type CanvasLibrarySummary } from "@/services/api/user-data";
import { trackSiteTrafficAction } from "@/services/site-traffic";
import { canvasDraftNavigationState, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { selectAgentName, useAppearanceStore } from "@/stores/use-appearance-store";
import { useGlobalAgentStore } from "@/stores/use-global-agent-store";
import { useUserStore } from "@/stores/use-user-store";
import { CanvasNodeType } from "@/types/canvas";
import { CreationCanvasShowcasePreview, type CanvasShowcasePreview } from "./creation-canvas-showcase-preview";

type ShowcaseSlide = {
    id: string;
    eyebrow: string;
    title: string;
    subtitle: string;
} & ({ cover: string; preview?: never } | { cover?: never; preview: CanvasShowcasePreview });

const HERO_AUTOPLAY_MS = 6200;
const RECENT_CANVAS_COUNT = 10;
const LOADING_TILE_COUNT = 10;
const canvasTemplates = [
    { icon: ImageIcon, title: "create.recent.templateImageTitle", prompt: "create.recent.templateImagePrompt" },
    { icon: Film, title: "create.recent.templateVideoTitle", prompt: "create.recent.templateVideoPrompt" },
] as const;

function RecentCanvasPreview({ project, userId }: { project: CanvasLibrarySummary; userId?: string }) {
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

export function CreationWorkbenchShowcase({ onRequireLogin }: { onRequireLogin: () => void }) {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { message } = App.useApp();
    const reducedMotion = useReducedMotion();
    const appearance = useAppearanceStore((state) => state.appearance);
    const agentName = useAppearanceStore(selectAgentName);
    const userId = useUserStore((state) => state.user?.id);
    const sessionHydrated = useUserStore((state) => state.hydrated);
    const canvasHydrated = useCanvasStore((state) => state.hydrated);
    const localProjects = useCanvasStore((state) => state.projects);

    const [creatingCanvas, setCreatingCanvas] = useState(false);
    const creatingCanvasRef = useRef(false);
    const railRef = useRef<HTMLDivElement>(null);
    const [activeSlideIndex, setActiveSlideIndex] = useState(0);
    const [heroPaused, setHeroPaused] = useState(false);
    const [railScroll, setRailScroll] = useState({ canLeft: false, canRight: false });

    const recentQuery = useRecentCanvasProjects(userId, sessionHydrated);
    const remoteProjects = recentQuery.data?.pages[0]?.projects;
    const recentProjects = useMemo<CanvasLibrarySummary[]>(
        () =>
            userId
                ? remoteProjects ?? []
                : [...localProjects]
                      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
                      .slice(0, RECENT_CANVAS_COUNT)
                      .map((project) => ({ ...project, nodeCount: project.nodes.length, previewNodes: project.nodes.slice(0, 4) })),
        [localProjects, remoteProjects, userId],
    );
    const canvasesLoading = !sessionHydrated || (userId ? recentQuery.isPending : !canvasHydrated);
    const recentFailed = Boolean(userId && recentQuery.isLoadingError);
    const canScrollLeft = !canvasesLoading && railScroll.canLeft;
    const canScrollRight = !canvasesLoading && railScroll.canRight;

    const preloadCanvasProject = () => {
        void loadCanvasProjectPage().catch(() => undefined);
    };

    const createCanvas = (template?: { title: string; prompt: string }) => {
        if (!userId) {
            onRequireLogin();
            return;
        }
        if (!canvasHydrated || creatingCanvasRef.current) return;
        trackSiteTrafficAction("new_canvas");
        const scope = getActiveUserScope();
        creatingCanvasRef.current = true;
        setCreatingCanvas(true);
        try {
            const id = useCanvasStore.getState().createDraftProject(template?.title ?? t("create.recent.untitledCanvas"));
            if (getActiveUserScope() !== scope || useUserStore.getState().user?.id !== userId) return;
            navigate(workspacePath(`/canvas/${id}`), { state: canvasDraftNavigationState(id) });
            if (template) useGlobalAgentStore.getState().requestPrefill({ text: template.prompt, target: { canvasId: id }, startNewConversation: true });
        } catch (error) {
            if (getActiveUserScope() === scope) message.error(error instanceof Error ? error.message : t("create.recent.createFailed"));
        } finally {
            creatingCanvasRef.current = false;
            setCreatingCanvas(false);
        }
    };

    const customSlides = useMemo<ShowcaseSlide[]>(() => {
        const configured = appearance.homeCarousel;
        if (!configured?.enabled || !configured.slides?.length) return [];
        return configured.slides
            .filter((slide) => slide.enabled && Boolean(slide.imageUrl || slide.resourceId))
            .map((slide) => ({
                id: slide.id,
                cover: slide.imageUrl || homeCarouselImageURL(slide.resourceId, "public", appearance.revision),
                eyebrow: slide.eyebrow.trim(),
                title: slide.title.trim(),
                subtitle: slide.subtitle.trim(),
            }));
    }, [appearance.homeCarousel, appearance.revision]);

    const builtinSlides = useMemo(() => {
        const list: ShowcaseSlide[] = [
            {
                id: "canvas-workflow",
                preview: "workflow",
                eyebrow: t("create.showcase.hero.workflow.label"),
                title: t("create.showcase.hero.workflow.title"),
                subtitle: t("create.showcase.hero.workflow.subtitle"),
            },
        ];
        if (!workspaceTeamId) {
            list.push({
                id: "canvas-storyboard",
                preview: "storyboard",
                eyebrow: t("create.showcase.hero.storyboard.label", { agentName }),
                title: t("create.showcase.hero.storyboard.title"),
                subtitle: t("create.showcase.hero.storyboard.subtitle"),
            });
        }
        list.push({
            id: "canvas-comparison",
            preview: "comparison",
            eyebrow: t("create.showcase.hero.comparison.label"),
            title: t("create.showcase.hero.comparison.title"),
            subtitle: t("create.showcase.hero.comparison.subtitle"),
        });
        return list;
    }, [agentName, t]);

    const slides = customSlides.length > 0 ? customSlides : builtinSlides;
    const currentSlide = slides[activeSlideIndex % slides.length];

    const stepSlide = useCallback(
        (delta: 1 | -1) => {
            if (slides.length <= 1) return;
            setActiveSlideIndex((index) => (index + delta + slides.length) % slides.length);
        },
        [slides.length],
    );

    useEffect(() => {
        if (reducedMotion || heroPaused || slides.length <= 1) return;
        const timer = window.setInterval(() => {
            setActiveSlideIndex((index) => (index + 1) % slides.length);
        }, HERO_AUTOPLAY_MS);
        return () => window.clearInterval(timer);
    }, [heroPaused, reducedMotion, slides.length]);

    const updateRailScroll = useCallback(() => {
        const node = railRef.current;
        if (!node) return;
        const canLeft = node.scrollLeft > 2;
        const canRight = node.scrollLeft + node.clientWidth < node.scrollWidth - 2;
        setRailScroll((prev) => (prev.canLeft === canLeft && prev.canRight === canRight ? prev : { canLeft, canRight }));
    }, []);

    useEffect(() => {
        updateRailScroll();
        const node = railRef.current;
        if (!node || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(updateRailScroll);
        observer.observe(node);
        return () => observer.disconnect();
    }, [canvasesLoading, recentProjects.length, recentFailed, updateRailScroll]);

    const scrollRailBy = (direction: -1 | 1) => {
        const node = railRef.current;
        if (!node) return;
        node.scrollBy({
            left: direction * Math.max(node.clientWidth * 0.72, 240),
            behavior: reducedMotion ? "auto" : "smooth",
        });
    };

    const templates = workspaceTeamId ? [] : canvasTemplates;
    const totalTiles = canvasesLoading ? LOADING_TILE_COUNT : (recentFailed || !recentProjects.length ? 4 : recentProjects.length) + templates.length + 2;
    const columnCount = Math.max(3, Math.ceil(totalTiles / 2));
    const hasOverflowColumns = columnCount > 3;

    const renderHeroBody = (slide: ShowcaseSlide) => {
        return (
            <>
                <AnimatePresence initial={false}>
                    <motion.div
                        key={slide.cover ? `${slide.id}-${slide.cover}` : slide.id}
                        aria-hidden="true"
                        className="creation-showcase-hero-backdrop"
                        initial={reducedMotion ? { opacity: 1 } : { opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={reducedMotion ? { duration: 0 } : { duration: 0.38, ease: [0.22, 1, 0.36, 1] }}
                    >
                        {slide.preview ? (
                            <CreationCanvasShowcasePreview kind={slide.preview} />
                        ) : (
                            <img src={slide.cover} alt="" decoding="async" className="creation-showcase-hero-media" />
                        )}
                    </motion.div>
                </AnimatePresence>
                {slide.eyebrow ? <span className="creation-showcase-hero-eyebrow">{slide.eyebrow}</span> : null}
                {slide.title || slide.subtitle ? (
                    <>
                        <span className="creation-showcase-hero-scrim" aria-hidden="true" />
                        <span className="creation-showcase-hero-copy">
                            {slide.title ? <strong>{slide.title}</strong> : null}
                            {slide.subtitle ? <small>{slide.subtitle}</small> : null}
                        </span>
                    </>
                ) : null}
            </>
        );
    };

    return (
        <section className="creation-workbench-showcase" aria-label={t("create.recent.title")}>
            {currentSlide ? (
                <div
                    className="creation-showcase-hero"
                    role="region"
                    aria-roledescription="carousel"
                    aria-label={t("create.showcase.carouselLabel")}
                    onPointerEnter={() => setHeroPaused(true)}
                    onPointerLeave={() => setHeroPaused(false)}
                    onFocusCapture={() => setHeroPaused(true)}
                    onBlurCapture={(event) => {
                        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHeroPaused(false);
                    }}
                >
                    <div className={`creation-showcase-hero-content${currentSlide.preview ? " has-canvas-preview" : ""}`}>{renderHeroBody(currentSlide)}</div>

                    {slides.length > 1 ? (
                        <div className="creation-showcase-hero-arrows">
                            <button type="button" aria-label={t("create.showcase.previousSlide")} onClick={() => stepSlide(-1)}>
                                <ChevronLeft aria-hidden="true" />
                            </button>
                            <button type="button" aria-label={t("create.showcase.nextSlide")} onClick={() => stepSlide(1)}>
                                <ChevronRight aria-hidden="true" />
                            </button>
                        </div>
                    ) : null}
                </div>
            ) : null}

            <div className={`creation-showcase-rail-shell${canScrollLeft ? " has-left-fade" : ""}${canScrollRight ? " has-right-fade" : ""}`}>
                {canScrollLeft ? (
                    <button type="button" className="creation-showcase-rail-paddle is-prev" aria-label={t("create.showcase.scrollLeft")} onClick={() => scrollRailBy(-1)}>
                        <ChevronLeft aria-hidden="true" />
                    </button>
                ) : null}

                <div
                    ref={railRef}
                    role="list"
                    aria-label={t("create.recent.listLabel")}
                    aria-busy={canvasesLoading}
                    onScroll={updateRailScroll}
                    className={`creation-showcase-rail${hasOverflowColumns ? " is-scrollable" : ""}`}
                    style={{ "--showcase-cols": columnCount } as CSSProperties}
                >
                    <div role="listitem" className="contents">
                        <button
                            type="button"
                            className="creation-showcase-card is-canvas-action"
                            disabled={!sessionHydrated || !canvasHydrated || creatingCanvas}
                            onClick={() => createCanvas()}
                            onPointerEnter={preloadCanvasProject}
                            onFocus={preloadCanvasProject}
                        >
                            <span className="creation-showcase-canvas-thumb is-action" aria-hidden="true">
                                {creatingCanvas ? <LoaderCircle className="animate-spin" /> : <Plus />}
                            </span>
                            <span className="creation-showcase-card-copy">
                                <span className="creation-showcase-card-heading">
                                    <strong>{creatingCanvas ? t("create.recent.creating") : t("create.recent.create")}</strong>
                                </span>
                                <small>{t("create.recent.fromBlank")}</small>
                            </span>
                        </button>
                    </div>

                    {canvasesLoading ? (
                        Array.from({ length: LOADING_TILE_COUNT - 1 }, (_, index) => (
                            <div key={index} role="listitem" aria-label={t("create.recent.loading")} className="creation-showcase-card is-skeleton">
                                <span className="creation-showcase-canvas-thumb is-skeleton" />
                                <span className="creation-showcase-skeleton-lines">
                                    <span />
                                    <span />
                                </span>
                            </div>
                        ))
                    ) : (
                        <>
                            {recentFailed ? (
                                <div role="listitem" className="creation-showcase-empty-span">
                                    <span role="alert">{t("create.recent.loadFailed")}</span>
                                    <button type="button" onClick={() => void recentQuery.refetch()} disabled={recentQuery.isFetching}>
                                        {recentQuery.isFetching ? t("create.recent.retrying") : t("common.retry")}
                                    </button>
                                </div>
                            ) : recentProjects.length ? (
                                recentProjects.map((project) => (
                                    <div role="listitem" key={project.id} className="contents">
                                        <Link
                                            to={workspacePath(`/canvas/${project.id}`)}
                                            viewTransition
                                            className="creation-showcase-card is-canvas-project"
                                            title={project.title || t("create.recent.untitledCanvas")}
                                            onPointerEnter={preloadCanvasProject}
                                            onFocus={preloadCanvasProject}
                                        >
                                            <span className="creation-showcase-canvas-thumb" aria-hidden="true">
                                                <RecentCanvasPreview project={project} userId={userId} />
                                            </span>
                                            <span className="creation-showcase-card-copy">
                                                <span className="creation-showcase-card-heading">
                                                    <strong>{project.title || t("create.recent.untitledCanvas")}</strong>
                                                </span>
                                                <small>
                                                    {t("create.recent.nodeCount", { count: project.nodeCount })} · <RelativeTime value={project.updatedAt} />
                                                </small>
                                            </span>
                                        </Link>
                                    </div>
                                ))
                            ) : (
                                <div role="listitem" className="creation-showcase-empty-span">
                                    <PanelsTopLeft aria-hidden="true" />
                                    <span>{userId ? t("create.recent.empty") : t("create.recent.loginHint")}</span>
                                    {!userId ? (
                                        <button type="button" onClick={onRequireLogin}>
                                            {t("shell.login")}
                                        </button>
                                    ) : null}
                                </div>
                            )}
                            {templates.map(({ icon: Icon, title, prompt }) => (
                                <div role="listitem" className="contents" key={title}>
                                    <button
                                        type="button"
                                        className="creation-showcase-card is-canvas-action"
                                        disabled={!sessionHydrated || !canvasHydrated || creatingCanvas}
                                        onClick={() => createCanvas({ title: t(title), prompt: t(prompt) })}
                                        onPointerEnter={preloadCanvasProject}
                                        onFocus={preloadCanvasProject}
                                    >
                                        <span className="creation-showcase-canvas-thumb is-action" aria-hidden="true">
                                            <Icon />
                                        </span>
                                        <span className="creation-showcase-card-copy">
                                            <span className="creation-showcase-card-heading">
                                                <strong>{t(title)}</strong>
                                            </span>
                                            <small>{t("create.recent.templateBadge")}</small>
                                        </span>
                                    </button>
                                </div>
                            ))}
                            <div role="listitem" className="contents">
                                <Link to={workspacePath("/canvas")} viewTransition className="creation-showcase-card is-canvas-action" onPointerEnter={() => preloadWorkspaceRoute("/canvas")} onFocus={() => preloadWorkspaceRoute("/canvas")}>
                                    <span className="creation-showcase-canvas-thumb is-action" aria-hidden="true">
                                        <ArrowUpRight />
                                    </span>
                                    <span className="creation-showcase-card-copy">
                                        <span className="creation-showcase-card-heading">
                                            <strong>{t("create.recent.viewAll")}</strong>
                                        </span>
                                        <small>{t("create.recent.title")}</small>
                                    </span>
                                </Link>
                            </div>
                        </>
                    )}
                </div>

                {canScrollRight ? (
                    <button type="button" className="creation-showcase-rail-paddle is-next" aria-label={t("create.showcase.scrollRight")} onClick={() => scrollRailBy(1)}>
                        <ChevronRight aria-hidden="true" />
                    </button>
                ) : null}
            </div>
        </section>
    );
}
