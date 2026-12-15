import { ChevronDown, ChevronRight, ChevronUp, Image as ImageIcon, LoaderCircle, MessageSquare, PanelsTopLeft, Plus, SquarePen, Video } from "@/components/ui/icons";
import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Link, NavLink, useLocation, useNavigate } from "react-router";

import { CachedResourceImage } from "@/components/cached-resource-image";
import { useCreationSidebarHistory } from "@/hooks/use-creation-sidebar-history";
import { canvasFolderQuery, useRecentCanvasProjects } from "@/hooks/use-recent-canvas-projects";
import { loadCanvasProjectPage } from "@/lib/workspace-route-modules";
import type { CanvasLibrarySummary } from "@/services/api/user-data";
import { trackSiteTrafficAction } from "@/services/site-traffic";
import { canvasDraftNavigationState, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { resolveBackendApiUrl } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { CanvasNodeType } from "@/types/canvas";

const PAGE_SIZE = 5;

function HistorySection({ title, action, children, loading }: { title: string; action: ReactNode; children: ReactNode; loading: boolean }) {
    const contentId = useId();
    const [expanded, setExpanded] = useState(true);
    return (
        <section className="workspace-history-section" aria-label={title}>
            <header className="workspace-history-heading">
                <h2>
                    <button type="button" className="workspace-history-toggle" aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded((value) => !value)}>
                        <span>{title}</span>
                        {expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                    </button>
                </h2>
                {action}
            </header>
            <div id={contentId} className="workspace-history-content" hidden={!expanded} aria-busy={loading || undefined}>
                {children}
            </div>
        </section>
    );
}

function HistorySkeleton() {
    return (
        <div className="workspace-history-list" aria-hidden="true">
            {Array.from({ length: PAGE_SIZE }, (_, index) => (
                <div className="workspace-history-skeleton" key={index}>
                    <span />
                    <span />
                </div>
            ))}
        </div>
    );
}

function HistoryPagination({ hasMore, expanded, loading, failed, onMore, onCollapse }: { hasMore: boolean; expanded: boolean; loading?: boolean; failed?: boolean; onMore: () => void; onCollapse: () => void }) {
    const { t } = useTranslation();
    if (!hasMore && !expanded && !failed) return null;
    return (
        <div className="workspace-history-pagination">
            {hasMore || failed ? (
                <button type="button" className="workspace-history-more" onClick={onMore} disabled={loading}>
                    {loading ? <LoaderCircle className="animate-spin" aria-hidden /> : <ChevronDown aria-hidden />}
                    <span>{t(loading ? "nav.sidebar.loading" : failed ? "common.retry" : "nav.sidebar.loadMore")}</span>
                </button>
            ) : (
                <span />
            )}
            {expanded ? (
                <button type="button" className="workspace-history-more" onClick={onCollapse} disabled={loading}>
                    <ChevronUp aria-hidden />
                    <span>{t("nav.sidebar.showLess")}</span>
                </button>
            ) : null}
        </div>
    );
}

const conversationIcons = { video: Video, image: ImageIcon, text: MessageSquare };

function ConversationHistory({ userId, onNavigate }: { userId: string; onNavigate: () => void }) {
    const { t } = useTranslation();
    const history = useCreationSidebarHistory(userId);
    const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
    return (
        <HistorySection
            title={t("nav.sidebar.conversations")}
            loading={history.loading}
            action={
                <Link
                    to="/?conversation=new"
                    className="workspace-history-action"
                    aria-label={t("nav.sidebar.newConversation")}
                    title={t(history.canSelect ? "nav.sidebar.newConversation" : "nav.sidebar.switchUnavailable")}
                    aria-disabled={!history.canSelect || undefined}
                    onClick={(event) => {
                        if (!history.canSelect) event.preventDefault();
                        else onNavigate();
                    }}
                >
                    <SquarePen aria-hidden />
                </Link>
            }
        >
            {history.loading ? <HistorySkeleton /> : null}
            {history.error ? (
                <div className="workspace-history-state" role="alert">
                    <span>{t("nav.sidebar.historyFailed")}</span>
                    <button type="button" className="workspace-history-more" disabled={history.loading} onClick={history.refetch}>
                        {t("common.retry")}
                    </button>
                </div>
            ) : null}
            <ul className="workspace-history-list">
                {history.items.slice(0, visibleCount).map((item) => {
                    const current = item.id === history.activeId;
                    const disabled = !current && !history.canSelect;
                    const Icon = conversationIcons[item.mode];
                    return (
                        <li key={item.id}>
                            <Link
                                to={`/?conversation=${encodeURIComponent(item.id)}`}
                                className="workspace-history-item"
                                aria-current={current ? "page" : undefined}
                                aria-disabled={disabled || undefined}
                                title={disabled ? t("nav.sidebar.switchUnavailable") : item.title || t("nav.sidebar.newConversation")}
                                onClick={(event) => {
                                    if (disabled) event.preventDefault();
                                    else onNavigate();
                                }}
                            >
                                <span className="workspace-history-thumb" role="img" aria-label={t(`create.mode.${item.mode}`)}>
                                    <Icon aria-hidden />
                                </span>
                                <span className="workspace-history-title">{item.title || t("nav.sidebar.newConversation")}</span>
                            </Link>
                        </li>
                    );
                })}
            </ul>
            {!history.loading && !history.items.length && !history.error ? <p className="workspace-history-state workspace-history-empty">{t("nav.sidebar.noConversations")}</p> : null}
            <HistoryPagination hasMore={history.items.length > visibleCount} expanded={visibleCount > PAGE_SIZE} onMore={() => setVisibleCount((count) => count + PAGE_SIZE)} onCollapse={() => setVisibleCount(PAGE_SIZE)} />
        </HistorySection>
    );
}

function CanvasThumbnail({ project }: { project: CanvasLibrarySummary }) {
    const image = project.previewNodes.find((node) => node.type === CanvasNodeType.Image && (node.metadata?.storageKey || node.metadata?.previewContent || node.metadata?.content));
    const fallback = <PanelsTopLeft />;
    return (
        <span className="workspace-history-thumb" aria-hidden>
            {image ? (
                <CachedResourceImage storageKey={image.metadata?.storageKey} src={resolveBackendApiUrl(image.metadata?.previewContent || image.metadata?.content || "")} variant="thumbnail" alt="" loading="lazy" decoding="async" fallback={fallback} />
            ) : (
                fallback
            )}
        </span>
    );
}

function CanvasHistory({ userId, onNavigate }: { userId: string; onNavigate: () => void }) {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const hydrated = useUserStore((state) => state.hydrated);
    const canvasHydrated = useCanvasStore((state) => state.hydrated);
    const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
    const loadingMore = useRef(false);
    const query = useRecentCanvasProjects(userId, hydrated);
    const { pathname, search } = useLocation();
    const folderId = pathname === "/canvas" ? new URLSearchParams(search).get("folder") : null;
    // 仅使用当前画布库已加载的目录，侧栏不额外发请求。
    const folders = useQuery({ ...canvasFolderQuery(userId), enabled: false });
    const folderReady = !folderId || (folders.isSuccess && folders.data.folders.some((folder) => folder.id === folderId));
    // 更新排序的分页可能重叠：保留首次出现的最新摘要，避免重复条目。
    const projects = useMemo(() => {
        const unique = new Map<string, CanvasLibrarySummary>();
        for (const page of query.data?.pages ?? []) for (const project of page.projects) if (!unique.has(project.id)) unique.set(project.id, project);
        return [...unique.values()];
    }, [query.data]);
    const loadMore = async () => {
        if (query.isFetching || loadingMore.current) return;
        if (projects.length >= visibleCount + PAGE_SIZE || !query.hasNextPage) {
            setVisibleCount((count) => count + PAGE_SIZE);
            return;
        }
        loadingMore.current = true;
        try {
            const result = await query.fetchNextPage();
            if (!result.isError) setVisibleCount((count) => count + PAGE_SIZE);
        } finally {
            loadingMore.current = false;
        }
    };
    const preload = () => {
        void loadCanvasProjectPage().catch(() => undefined);
    };
    const createCanvas = () => {
        trackSiteTrafficAction("new_canvas");
        const id = useCanvasStore.getState().createDraftProject(t("create.recent.untitledCanvas"), undefined, folderId || undefined);
        onNavigate();
        navigate(`/canvas/${id}`, { state: { ...canvasDraftNavigationState(id), canvasSourceFolderId: folderId || undefined } });
    };
    const createLabel = t("create.agentEntry.compactNewCanvas");
    return (
        <HistorySection
            title={t("nav.sidebar.canvases")}
            loading={query.isPending || query.isFetchingNextPage}
            action={
                <div className="flex shrink-0">
                    <button type="button" className="workspace-history-action" aria-label={createLabel} title={createLabel} disabled={!hydrated || !canvasHydrated || !folderReady} onClick={createCanvas} onPointerEnter={preload} onFocus={preload}>
                        <Plus aria-hidden />
                    </button>
                    <Link to="/canvas" className="workspace-history-action workspace-history-view-all" onClick={onNavigate}>
                        {t("nav.sidebar.viewAll")}
                    </Link>
                </div>
            }
        >
            {query.isPending ? (
                <HistorySkeleton />
            ) : (
                <ul className="workspace-history-list">
                    {projects.slice(0, visibleCount).map((project) => (
                        <li key={project.id}>
                            <NavLink end to={`/canvas/${project.id}`} className="workspace-history-item" title={project.title || t("create.recent.untitledCanvas")} onClick={onNavigate} onPointerEnter={preload} onFocus={preload}>
                                <CanvasThumbnail project={project} />
                                <span className="workspace-history-title">{project.title || t("create.recent.untitledCanvas")}</span>
                            </NavLink>
                        </li>
                    ))}
                </ul>
            )}
            {query.isError ? (
                <div className="workspace-history-state" role="alert">
                    <span>{t("nav.sidebar.canvasesFailed")}</span>
                    {!query.isFetchNextPageError ? (
                        <button type="button" className="workspace-history-more" disabled={query.isFetching} onClick={() => void query.refetch()}>
                            {t("common.retry")}
                        </button>
                    ) : null}
                </div>
            ) : !query.isPending && !projects.length ? (
                <p className="workspace-history-state workspace-history-empty">{t("nav.sidebar.noCanvases")}</p>
            ) : null}
            <HistoryPagination
                hasMore={projects.length > visibleCount || Boolean(query.hasNextPage)}
                expanded={visibleCount > PAGE_SIZE}
                loading={query.isFetching}
                failed={query.isFetchNextPageError}
                onMore={() => void loadMore()}
                onCollapse={() => setVisibleCount(PAGE_SIZE)}
            />
        </HistorySection>
    );
}

export function WorkspaceSidebarHistory({ userId, onNavigate }: { userId: string; onNavigate: () => void }) {
    return (
        <div className="workspace-sidebar-history">
            <ConversationHistory key={`conversations-${userId}`} userId={userId} onNavigate={onNavigate} />
            <CanvasHistory key={`canvases-${userId}`} userId={userId} onNavigate={onNavigate} />
        </div>
    );
}
