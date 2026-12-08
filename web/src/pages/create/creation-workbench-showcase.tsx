import { skipToken, useQuery } from "@tanstack/react-query";
import { App } from "antd";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";

import { ChevronLeft, ChevronRight } from "@/components/ui/icons";
import { useAuthEntry } from "@/hooks/use-auth-entry";
import { preloadWorkspaceRoute } from "@/lib/workspace-route-modules";
import { workspacePath } from "@/lib/workspace-routes";
import { getPublicWorkspaceFeatures } from "@/services/api/auth";
import { trackSiteTrafficAction } from "@/services/site-traffic";
import { hasRemoteUserDataSyncSession } from "@/services/user-data-sync";
import { canvasDraftNavigationState, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { selectAgentName, useAppearanceStore } from "@/stores/use-appearance-store";
import { useUserStore } from "@/stores/use-user-store";
import type { CreationMode } from "./creation-assets";

type HeroSlide = {
    id: string;
    cover: string;
    eyebrow: string;
    title: string;
    subtitle: string;
    to?: string;
    action?: "agent-canvas" | "video-compose";
};

type ShowcaseCard = {
    id: string;
    cover: string;
    title: string;
    description: string;
    tint: string;
    badge?: "hot" | "new";
    to?: string;
    action?: "agent-canvas";
};

const HERO_AUTOPLAY_MS = 6200;

export function CreationWorkbenchShowcase({ onStartMode }: { onStartMode: (mode: CreationMode) => void }) {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { openAuth } = useAuthEntry();
    const { message } = App.useApp();
    const reducedMotion = useReducedMotion();
    const agentName = useAppearanceStore(selectAgentName);
    const user = useUserStore((state) => state.user);
    const features = useUserStore((state) => state.features);
    const canvasHydrated = useCanvasStore((state) => state.hydrated);
    const publicFeatures = useQuery({
        queryKey: ["public-workspace-features"],
        queryFn: user ? skipToken : ({ signal }) => getPublicWorkspaceFeatures(signal),
    });
    const navFeatures = user ? features : (publicFeatures.data ?? features);

    const creatingAgentRef = useRef(false);
    const railRef = useRef<HTMLDivElement>(null);
    const [activeSlideIndex, setActiveSlideIndex] = useState(0);
    const [heroPaused, setHeroPaused] = useState(false);
    const [railScroll, setRailScroll] = useState({ canLeft: false, canRight: false });

    const startAgentCanvas = useCallback(() => {
        if (creatingAgentRef.current) return;
        const currentUser = useUserStore.getState().user;
        if (!currentUser) {
            openAuth();
            return;
        }
        creatingAgentRef.current = true;
        try {
            if (!hasRemoteUserDataSyncSession()) throw new Error(t("create.agentEntry.sessionNotReady"));
            if (!canvasHydrated) throw new Error(t("create.agentEntry.canvasRestoring"));
            trackSiteTrafficAction("new_canvas");
            const id = useCanvasStore.getState().createDraftProject(t("create.agentEntry.canvasTitle", { agentName }));
            if (useUserStore.getState().user?.id !== currentUser.id) return;
            navigate(workspacePath(`/canvas/${encodeURIComponent(id)}?agent=1`), { state: canvasDraftNavigationState(id) });
        } catch (cause) {
            const detail = cause instanceof Error ? cause.message : t("create.agentEntry.startFailed");
            message.error(detail);
        } finally {
            creatingAgentRef.current = false;
        }
    }, [agentName, canvasHydrated, message, navigate, openAuth, t]);

    const slides = useMemo<HeroSlide[]>(() => {
        const list: HeroSlide[] = [];
        if (navFeatures.shortDramaEnabled) {
            list.push({
                id: "drama",
                cover: "/images/skill-covers/yingce-short-drama-workflow.webp",
                eyebrow: t("create.showcase.hero.dramaEyebrow"),
                title: t("create.showcase.hero.dramaTitle"),
                subtitle: t("create.showcase.hero.dramaSubtitle"),
                to: "/projects",
            });
        }
        list.push({
            id: "agent-canvas",
            cover: "/images/auth-stage-canyon.webp",
            eyebrow: t("create.showcase.hero.agentEyebrow", { agentName }),
            title: t("create.showcase.hero.agentTitle"),
            subtitle: t("create.showcase.hero.agentSubtitle"),
            action: "agent-canvas",
        });
        if (navFeatures.videoWorkbenchEnabled) {
            list.push({
                id: "video-workbench",
                cover: "/images/skill-covers/productvideo.webp",
                eyebrow: t("create.showcase.hero.videoWorkbenchEyebrow"),
                title: t("create.showcase.hero.videoWorkbenchTitle"),
                subtitle: t("create.showcase.hero.videoWorkbenchSubtitle"),
                to: "/toolbox/video",
            });
        } else {
            list.push({
                id: "video-create",
                cover: "/images/skill-covers/productvideo.webp",
                eyebrow: t("create.showcase.hero.videoCreateEyebrow"),
                title: t("create.showcase.hero.videoCreateTitle"),
                subtitle: t("create.showcase.hero.videoCreateSubtitle"),
                action: "video-compose",
            });
        }
        if (navFeatures.ecommerceEnabled) {
            list.push({
                id: "ecommerce",
                cover: "/images/skill-covers/commerce.png",
                eyebrow: t("create.showcase.hero.ecommerceEyebrow"),
                title: t("create.showcase.hero.ecommerceTitle"),
                subtitle: t("create.showcase.hero.ecommerceSubtitle"),
                to: "/ecommerce",
            });
        }
        return list;
    }, [agentName, navFeatures.ecommerceEnabled, navFeatures.shortDramaEnabled, navFeatures.videoWorkbenchEnabled, t]);

    const cards = useMemo<ShowcaseCard[]>(() => {
        const items: ShowcaseCard[] = [];
        if (navFeatures.shortDramaEnabled) {
            items.push(
                {
                    id: "drama-studio",
                    cover: "/images/skill-covers/yingshi-drama-workshop.webp",
                    title: t("create.showcase.cards.dramaTitle"),
                    description: t("create.showcase.cards.dramaDesc"),
                    tint: "#3b6ea8",
                    badge: "hot",
                    to: "/projects",
                },
                {
                    id: "drama-storyboard",
                    cover: "/images/skill-covers/storyboard.webp",
                    title: t("create.showcase.cards.storyboardTitle"),
                    description: t("create.showcase.cards.storyboardDesc"),
                    tint: "#367f8c",
                    to: "/projects/new",
                },
            );
        }
        items.push(
            {
                id: "infinite-canvas",
                cover: "/images/skill-covers/workflow.webp",
                title: t("create.showcase.cards.canvasTitle"),
                description: t("create.showcase.cards.canvasDesc"),
                tint: "#2e8b82",
                to: "/canvas",
            },
            {
                id: "agent-canvas",
                cover: "/images/skill-covers/yingce-image-annotation.webp",
                title: t("create.showcase.cards.agentTitle", { agentName }),
                description: t("create.showcase.cards.agentDesc"),
                tint: "#5c6bc0",
                badge: "new",
                action: "agent-canvas",
            },
        );
        if (navFeatures.imageWorkbenchEnabled) {
            items.push({
                id: "image-workbench",
                cover: "/images/skill-covers/yingce-image-editing.webp",
                title: t("create.showcase.cards.imageWorkbenchTitle"),
                description: t("create.showcase.cards.imageWorkbenchDesc"),
                tint: "#4a7c6f",
                to: "/toolbox/image",
            });
        }
        if (navFeatures.videoWorkbenchEnabled) {
            items.push({
                id: "video-workbench",
                cover: "/images/skill-covers/productvideo.webp",
                title: t("create.showcase.cards.videoWorkbenchTitle"),
                description: t("create.showcase.cards.videoWorkbenchDesc"),
                tint: "#b86b35",
                badge: "hot",
                to: "/toolbox/video",
            });
        }
        if (navFeatures.ecommerceEnabled) {
            items.push({
                id: "ecommerce-studio",
                cover: "/images/skill-covers/commerce.png",
                title: t("create.showcase.cards.ecommerceTitle"),
                description: t("create.showcase.cards.ecommerceDesc"),
                tint: "#b4576d",
                badge: "new",
                to: "/ecommerce",
            });
        }
        items.push(
            {
                id: "assets-library",
                cover: "/images/skill-covers/design.webp",
                title: t("create.showcase.cards.assetsTitle"),
                description: t("create.showcase.cards.assetsDesc"),
                tint: "#6d748c",
                to: "/assets",
            },
            {
                id: "inspirations",
                cover: "/short-drama-styles/cyberpunk-neon.jpg",
                title: t("create.showcase.cards.inspirationsTitle"),
                description: t("create.showcase.cards.inspirationsDesc"),
                tint: "#7a5ea8",
                to: "/inspirations",
            },
        );
        return items;
    }, [agentName, navFeatures.ecommerceEnabled, navFeatures.imageWorkbenchEnabled, navFeatures.shortDramaEnabled, navFeatures.videoWorkbenchEnabled, t]);

    const safeSlideIndex = slides.length ? activeSlideIndex % slides.length : 0;
    const currentSlide = slides[safeSlideIndex];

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
    }, [cards.length, updateRailScroll]);

    const scrollRailBy = (direction: -1 | 1) => {
        const node = railRef.current;
        if (!node) return;
        node.scrollBy({
            left: direction * Math.max(node.clientWidth * 0.72, 240),
            behavior: reducedMotion ? "auto" : "smooth",
        });
    };

    const activateHero = (slide: HeroSlide) => {
        if (slide.to) {
            if (slide.to === "/ecommerce") trackSiteTrafficAction("open_ecommerce");
            navigate(workspacePath(slide.to));
            return;
        }
        if (slide.action === "agent-canvas") {
            startAgentCanvas();
            return;
        }
        if (slide.action === "video-compose") {
            onStartMode("video");
        }
    };

    const columnCount = Math.ceil(cards.length / 2);
    const hasOverflowColumns = columnCount > 3;

    return (
        <section className="creation-workbench-showcase" aria-label={t("create.showcase.regionLabel")}>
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
                    <button
                        type="button"
                        className="creation-showcase-hero-trigger"
                        onClick={() => activateHero(currentSlide)}
                        onPointerEnter={() => {
                            if (currentSlide.to) preloadWorkspaceRoute(currentSlide.to);
                        }}
                        onFocus={() => {
                            if (currentSlide.to) preloadWorkspaceRoute(currentSlide.to);
                        }}
                    >
                        <AnimatePresence initial={false}>
                            <motion.span
                                key={currentSlide.id}
                                aria-hidden="true"
                                className="creation-showcase-hero-backdrop"
                                initial={reducedMotion ? { opacity: 1 } : { opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                transition={reducedMotion ? { duration: 0 } : { duration: 0.38, ease: [0.22, 1, 0.36, 1] }}
                            >
                                <img src={currentSlide.cover} alt="" decoding="async" className="creation-showcase-hero-media" />
                            </motion.span>
                        </AnimatePresence>
                        <span className="creation-showcase-hero-scrim" aria-hidden="true" />
                        <span className="creation-showcase-hero-copy">
                            <span className="creation-showcase-hero-eyebrow">{currentSlide.eyebrow}</span>
                            <strong>{currentSlide.title}</strong>
                            <small>{currentSlide.subtitle}</small>
                        </span>
                    </button>

                    {slides.length > 1 ? (
                        <div className="creation-showcase-hero-controls">
                            <div className="creation-showcase-hero-dots" aria-hidden="true">
                                {slides.map((slide, index) => (
                                    <span key={slide.id} className={index === safeSlideIndex ? "is-active" : undefined} />
                                ))}
                            </div>
                            <div className="creation-showcase-hero-arrows">
                                <button type="button" aria-label={t("create.showcase.previousSlide")} onClick={() => stepSlide(-1)}>
                                    <ChevronLeft aria-hidden="true" />
                                </button>
                                <button type="button" aria-label={t("create.showcase.nextSlide")} onClick={() => stepSlide(1)}>
                                    <ChevronRight aria-hidden="true" />
                                </button>
                            </div>
                        </div>
                    ) : null}
                </div>
            ) : null}

            <div className={`creation-showcase-rail-shell${railScroll.canLeft ? " has-left-fade" : ""}${railScroll.canRight ? " has-right-fade" : ""}`}>
                {railScroll.canLeft ? (
                    <button type="button" className="creation-showcase-rail-paddle is-prev" aria-label={t("create.showcase.scrollLeft")} onClick={() => scrollRailBy(-1)}>
                        <ChevronLeft aria-hidden="true" />
                    </button>
                ) : null}

                <div ref={railRef} onScroll={updateRailScroll} className={`creation-showcase-rail${hasOverflowColumns ? " is-scrollable" : ""}`} style={{ "--showcase-cols": Math.max(2, columnCount) } as CSSProperties}>
                    {cards.map((card) => {
                        const style = { "--showcase-tint": card.tint } as CSSProperties;
                        const inner = (
                            <>
                                <span className="creation-showcase-card-thumb" aria-hidden="true">
                                    <img src={card.cover} alt="" loading="lazy" decoding="async" />
                                </span>
                                <span className="creation-showcase-card-copy">
                                    <span className="creation-showcase-card-heading">
                                        <strong>{card.title}</strong>
                                        {card.badge ? <em className={`creation-showcase-badge is-${card.badge}`}>{t(card.badge === "hot" ? "create.showcase.badgeHot" : "create.showcase.badgeNew")}</em> : null}
                                    </span>
                                    <small>{card.description}</small>
                                </span>
                            </>
                        );
                        if (card.to) {
                            const to = card.to;
                            return (
                                <Link
                                    key={card.id}
                                    to={workspacePath(to)}
                                    viewTransition
                                    className="creation-showcase-card"
                                    style={style}
                                    onClick={() => {
                                        if (to === "/ecommerce") trackSiteTrafficAction("open_ecommerce");
                                    }}
                                    onPointerEnter={() => preloadWorkspaceRoute(to)}
                                    onFocus={() => preloadWorkspaceRoute(to)}
                                >
                                    {inner}
                                </Link>
                            );
                        }
                        return (
                            <button key={card.id} type="button" className="creation-showcase-card" style={style} onClick={startAgentCanvas} onPointerEnter={() => preloadWorkspaceRoute("/canvas")} onFocus={() => preloadWorkspaceRoute("/canvas")}>
                                {inner}
                            </button>
                        );
                    })}
                </div>

                {railScroll.canRight ? (
                    <button type="button" className="creation-showcase-rail-paddle is-next" aria-label={t("create.showcase.scrollRight")} onClick={() => scrollRailBy(1)}>
                        <ChevronRight aria-hidden="true" />
                    </button>
                ) : null}
            </div>
        </section>
    );
}
