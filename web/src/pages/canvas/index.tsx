import { workspacePath, workspaceTeamId } from "@/lib/workspace-routes";
import { nanoid } from "nanoid";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { localForageStorageForScope } from "@/lib/localforage-storage";
import { assertCanvasPayloadFits } from "@/lib/canvas/canvas-payload-size";
import { fingerprintCanvasImport, parseCanvasImport, remapImportedProject } from "@/lib/canvas/canvas-import";
import { useTeamCanvasCosts } from "./use-team-canvas-costs";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Dropdown } from "antd";
import { Select } from "@/components/ui/base/select";
import { AppModal } from "@/components/ui/product/app-modal";
import { ArrowDownAZ, ArrowLeft, Clock3, Download, FileUp, FolderInput, FolderPlus, History, ListFilter, LoaderCircle, Plus, SlidersHorizontal } from "@/components/ui/icons";
import { ListSearchInput } from "@/components/ui/base/list-search-input";

import { CollectionGrid, WorkspacePage } from "@/components/layout/workspace-page";
import { CollectionToolbar } from "@/components/layout/collection-toolbar";
import { WorkspaceErrorState, WorkspaceLoadingState, WorkspaceNoResultsState, WorkspaceState } from "@/components/layout/workspace-state";

import { readZip } from "@/lib/zip";
import { importCanvasFiles, registerImportedCanvasAssets } from "@/services/canvas-import-files";
import { CanvasFolderCard } from "@/components/canvas/canvas-folder-card";
import { CanvasHistoryDrawer } from "@/components/canvas/canvas-history-drawer";
import { flushAssetStorePersistence } from "@/stores/use-asset-store";
import { CanvasNodeType } from "@/types/canvas";
import { canvasDraftNavigationState, flushCanvasStorePersistence, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useCanvasUiStore } from "@/stores/canvas/use-canvas-ui-store";
import { exportCanvasProjects } from "@/lib/canvas/canvas-export";
import { saveCanvasDrawing, type CanvasDrawingRenderDraft } from "@/lib/canvas/canvas-drawing-storage";
import { hasRemoteUserDataSyncSession, isRetryableRemoteSyncError, loadCanvasProjectForEditing, saveRemoteUserDataNow } from "@/services/user-data-sync";
import { canvasLibraryFolders, listRemoteCanvasProjectsPage, type CanvasLibraryFolder, type CanvasLibrarySummary } from "@/services/api/user-data";
import { useUserStore } from "@/stores/use-user-store";
import { listProjects } from "@/services/api/projects";
import { loadCanvasProjectPage } from "@/lib/workspace-route-modules";
import { canvasFolderQuery } from "@/hooks/use-recent-canvas-projects";
import { useSyncProgressStore } from "@/stores/use-sync-progress-store";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { trackSiteTrafficAction } from "@/services/site-traffic";
import { CANVAS_LIBRARY_DRAG_TYPE, CanvasLibraryFolderCard, CanvasLibraryFolderDialog, type CanvasFolderAction } from "./canvas-library-folders";

const CanvasDeleteProjectsDialog = lazy(() => import("@/components/canvas/canvas-delete-projects-dialog").then((module) => ({ default: module.CanvasDeleteProjectsDialog })));

export default function CanvasPage() {
    const { message } = App.useApp();
    const brandName = useAppearanceStore((state) => state.appearance.brandName);
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const queryClient = useQueryClient();
    const inputRef = useRef<HTMLInputElement>(null);
    const [importing, setImporting] = useState(false);
    const autoOpenRef = useRef(false);
    const [keyword, setKeyword] = useState("");
    const [sort, setSort] = useState<"updated" | "name" | "nodes">("updated");
    const shortDramaEnabled = useUserStore((state) => state.features.shortDramaEnabled) && !workspaceTeamId;
    const [selectedProjectFilter, setProjectFilter] = useState("all");
    const projectFilter = shortDramaEnabled ? selectedProjectFilter : "all";
    const loadMoreRef = useRef<HTMLDivElement>(null);
    const [loadedProjectCount, setLoadedProjectCount] = useState(50);
    const [openingProjectId, setOpeningProjectId] = useState("");
    const openingProjectIdRef = useRef("");
    const hydrated = useCanvasStore((state) => state.hydrated);
    const localProjects = useCanvasStore((state) => state.projects);
    const userId = useUserStore((state) => state.user?.id);
    const sessionHydrated = useUserStore((state) => state.hydrated);
    const [debouncedKeyword, setDebouncedKeyword] = useState("");
    const [folderAction, setFolderAction] = useState<CanvasFolderAction>();
    const mode = searchParams.get("mode");
    const folderId = userId ? searchParams.get("folder") || null : null;
    const folderScope = mode === "recent" ? undefined : (folderId ?? (debouncedKeyword || projectFilter !== "all" ? undefined : "root"));
    const folderQuery = canvasFolderQuery(userId);
    const foldersKey = folderQuery.queryKey;
    const libraryKey = ["canvas-library", userId, workspaceTeamId];
    const refreshMovedCanvases = (ids: string[]) => {
        useCanvasUiStore.getState().removeSelectedProjectIds(ids);
        void queryClient.invalidateQueries({ queryKey: libraryKey });
    };
    const dropMove = useMutation({
        mutationFn: ({ canvasId, folder }: { canvasId: string; folder: CanvasLibraryFolder }) => canvasLibraryFolders.move([canvasId], folder.id),
        onSuccess: (_, { canvasId, folder }) => {
            refreshMovedCanvases([canvasId]);
            message.success(`已移动到「${folder.name}」`);
        },
        onError: (error) => message.error(`移动画布失败：${error.message}`),
    });
    useEffect(() => {
        const timer = window.setTimeout(() => setDebouncedKeyword(keyword.trim()), 250);
        return () => window.clearTimeout(timer);
    }, [keyword]);
    useEffect(() => {
        const selection = useCanvasUiStore.getState();
        selection.removeSelectedProjectIds(selection.selectedProjectIds);
        setFolderAction(undefined);
    }, [folderId, userId]);
    const foldersQuery = useQuery({
        ...folderQuery,
        enabled: Boolean(userId) && sessionHydrated,
    });
    const libraryQuery = useInfiniteQuery({
        queryKey: [...libraryKey, folderScope, projectFilter, sort, debouncedKeyword],
        queryFn: ({ pageParam, signal }) => listRemoteCanvasProjectsPage({ page: pageParam, pageSize: 40, projectId: projectFilter, folderId: folderScope, sort, query: debouncedKeyword, signal }),
        initialPageParam: 1,
        getNextPageParam: (last) => (last.hasMore ? last.page + 1 : undefined),
        placeholderData: (previousData, previousQuery) =>
            sessionHydrated && previousQuery?.queryKey[1] === userId && previousQuery?.queryKey[2] === workspaceTeamId && previousQuery?.queryKey[3] === folderScope ? keepPreviousData(previousData) : undefined,
        staleTime: 60_000,
        gcTime: 10 * 60 * 1000,
        refetchOnWindowFocus: false,
        enabled: Boolean(userId) && sessionHydrated,
    });
    const localSummaries = useMemo<CanvasLibrarySummary[]>(() => {
        const list = localProjects.map((project) => ({
            ...project,
            nodeCount: project.nodes.length,
            previewNodes: project.nodes.filter((node) => node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video).slice(0, 4),
        }));
        list.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
        return list;
    }, [localProjects]);
    const projects = useMemo<CanvasLibrarySummary[]>(() => {
        // 登录后的列表由服务端筛选和分页，本机缓存不能冒充查询结果。
        if (userId) return sessionHydrated ? (libraryQuery.data?.pages.flatMap((page) => page.projects) ?? []) : [];
        return sessionHydrated && hydrated ? localSummaries : [];
    }, [libraryQuery.data, localSummaries, userId, sessionHydrated, hydrated]);
    const importProject = useCanvasStore((state) => state.importProject);
    const selectedIds = useCanvasUiStore((state) => state.selectedProjectIds);
    const deleteDialogOpen = useCanvasUiStore((state) => state.deleteProjectIds.length > 0);
    const setDeleteIds = useCanvasUiStore((state) => state.setDeleteProjectIds);
    const updateProject = useCanvasStore((state) => state.updateProject);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [associationOpen, setAssociationOpen] = useState(false);
    const [associationProjectId, setAssociationProjectId] = useState("");
    const projectQuery = useQuery({ queryKey: ["projects"], queryFn: () => listProjects(), enabled: shortDramaEnabled });

    const agentMode = mode === "new" || mode === "recent" || mode === "choose";
    const handoffMode = mode === "handoff";
    const folders = foldersQuery.data?.folders ?? [];
    const activeFolder = folders.find((folder) => folder.id === folderId);
    const folderReady = !folderId || (foldersQuery.isSuccess && Boolean(activeFolder));
    const canCreate = hydrated && sessionHydrated && !openingProjectId && folderReady;
    const forwardedQuery = agentMode || handoffMode || searchParams.get("agent") === "1" ? `?${searchParams.toString()}` : "";
    const preloadProject = useCallback(() => {
        void loadCanvasProjectPage().catch(() => undefined);
    }, []);
    const enterProject = useCallback(
        (id: string) => {
            if (openingProjectIdRef.current) return;
            openingProjectIdRef.current = id;
            setOpeningProjectId(id);
            preloadProject();
            const state = { ...canvasDraftNavigationState(id), canvasSourceFolderId: activeFolder?.id };
            window.requestAnimationFrame(() => navigate(workspacePath(`/canvas/${id}${forwardedQuery}`), { state }));
        },
        [activeFolder?.id, forwardedQuery, navigate, preloadProject],
    );
    const openNewDraft = useCallback(() => {
        if (!canCreate || openingProjectIdRef.current) return;
        const id = useCanvasStore.getState().createDraftProject(`自由画布 ${projects.length + 1}`, undefined, activeFolder?.id);
        enterProject(id);
    }, [activeFolder?.id, canCreate, enterProject, projects.length]);
    const createAndEnter = () => {
        trackSiteTrafficAction("new_canvas");
        openNewDraft();
    };
    const filteredProjects = useMemo(() => {
        if (userId) return projects;
        const query = keyword.trim().toLowerCase();
        const scoped = projects.filter((project) => projectFilter === "all" || (projectFilter === "independent" ? !project.projectId : project.projectId === projectFilter));
        const values = query ? scoped.filter((project) => project.title.toLowerCase().includes(query)) : [...scoped];
        values.sort((a, b) => (sort === "name" ? a.title.localeCompare(b.title, "zh-CN") : sort === "nodes" ? b.nodeCount - a.nodeCount : new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()));
        return values;
    }, [keyword, projectFilter, projects, sort, userId]);
    const projectNames = useMemo(() => new Map((projectQuery.data?.projects || []).map(({ project }) => [project.id, project.name])), [projectQuery.data]);
    const visibleProjects = userId ? filteredProjects : filteredProjects.slice(0, loadedProjectCount);
    const canvasCosts = useTeamCanvasCosts(visibleProjects.map((project) => project.id));
    const hasRenderableProjects = visibleProjects.length > 0;
    const visibleFolders = folderId || projectFilter !== "all" ? [] : folders.filter((folder) => folder.name.toLowerCase().includes(debouncedKeyword.toLowerCase()));
    const canMoveToFolder = foldersQuery.isSuccess && folders.length > 0;
    const canDragToFolder = canMoveToFolder && visibleFolders.length > 0 && !dropMove.isPending;
    const openFolder = (id?: string) => {
        setKeyword("");
        setDebouncedKeyword("");
        setSearchParams((current) => {
            const next = new URLSearchParams(current);
            if (id) next.set("folder", id);
            else next.delete("folder");
            return next;
        });
    };
    const hasMore = userId ? libraryQuery.hasNextPage : visibleProjects.length < filteredProjects.length;
    const selectedProjects = projects.filter((project) => selectedIds.includes(project.id));
    const projectFilterLabel = projectFilter === "all" ? "全部画布" : projectFilter === "independent" ? "自由画布" : projectNames.get(projectFilter) || "项目画布";
    const sortLabel = sort === "name" ? "按名称" : sort === "nodes" ? "按节点" : "最近更新";
    const projectFilterItems = useMemo(() => [{ key: "all", label: "全部画布" }, { key: "independent", label: "自由画布" }, ...(projectQuery.data?.projects || []).map(({ project }) => ({ key: project.id, label: project.name }))], [projectQuery.data]);
    const sortItems = [
        { key: "updated", label: "最近更新", icon: <Clock3 className="size-3.5" /> },
        { key: "name", label: "按名称", icon: <ArrowDownAZ className="size-3.5" /> },
        { key: "nodes", label: "按节点数量", icon: <ListFilter className="size-3.5" /> },
    ];
    useEffect(() => {
        setLoadedProjectCount(50);
    }, [keyword, projectFilter, sort]);
    useEffect(() => {
        const node = loadMoreRef.current;
        if (!node || !hasMore) return;
        const observer = new IntersectionObserver(
            ([entry]) => {
                if (!entry?.isIntersecting) return;
                if (userId) {
                    if (!libraryQuery.isFetchingNextPage && !libraryQuery.isFetchNextPageError) void libraryQuery.fetchNextPage();
                } else setLoadedProjectCount((count) => Math.min(count + 50, filteredProjects.length));
            },
            { rootMargin: "600px" },
        );
        observer.observe(node);
        return () => observer.disconnect();
    }, [filteredProjects.length, visibleProjects.length, hasMore, userId, libraryQuery.fetchNextPage, libraryQuery.isFetchingNextPage, libraryQuery.isFetchNextPageError]);
    const associateSelected = async (nextProjectId = associationProjectId) => {
        const projectId = nextProjectId || undefined;
        try {
            for (const id of selectedIds) await loadCanvasProjectForEditing(id);
            selectedIds.forEach((id) => updateProject(id, { projectId }));
            await saveRemoteUserDataNow(selectedIds);
            message.success(projectId ? "已加入项目" : "已移出项目，画布仍保留");
            setAssociationOpen(false);
        } catch (error) {
            message.error(error instanceof Error ? `画布关系保存失败：${error.message}` : "画布关系保存失败");
        }
    };
    const exportSelected = async () => {
        try {
            const session = captureUserSession();
            const selected = [];
            for (const id of selectedIds) {
                const project = await loadCanvasProjectForEditing(id);
                assertCurrentUserSession(session);
                if (!project) throw new Error("画布不存在，无法导出");
                selected.push(project);
            }
            await exportCanvasProjects(selected, `${brandName}画布-${selected.length}个画布`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "导出失败");
        }
    };
    const importCanvas = async (file?: File) => {
        if (!file || importing) return;
        setImporting(true);
        const hideLoading = message.loading({ content: "正在解压并准备导入画布...", duration: 0 });
        try {
            const session = captureUserSession();
            const zip = await readZip(file);
            const projectFile = zip.get("projects.json");
            if (!projectFile) throw new Error("缺少 projects.json 元数据文件");
            const data = parseCanvasImport(await projectFile.text(), zip);
            assertCurrentUserSession(session);
            const remoteSyncEnabled = hasRemoteUserDataSyncSession();
            // 源画布所属项目可能属于其他账号或已被删除，项目素材关联会直接拒绝；不属于当前账号时按自由画布导入。
            const ownedProjectIds = shortDramaEnabled && remoteSyncEnabled && data.projects.some((item) => item.project?.projectId) ? new Set((await listProjects()).projects.map(({ project }) => project.id)) : new Set<string>();
            const storage = localForageStorageForScope(session.scope);
            const archive = remoteSyncEnabled ? await fingerprintCanvasImport(zip, session.signal) : undefined;
            const stored = archive ? await storage.getItem(archive.key) : null;
            const checkpoint: unknown = stored && JSON.parse(stored);
            const ids: string[] = Array.isArray(checkpoint) && checkpoint.every((id) => typeof id === "string") ? checkpoint : [];
            const existing = (id: string) => useCanvasStore.getState().openProject(id);
            assertCurrentUserSession(session);
            // 只续传未完成的包。上一次已全部确认后再次选择文件，用户仍然可以创建新副本。
            if (ids.length === data.projects.length && ids.every((id) => existing(id)?.revision)) ids.length = 0;
            hideLoading();
            let remoteSyncPending = false;
            let linksPending = false;
            const syncImport = async (id: string) => {
                try {
                    await saveRemoteUserDataNow(id);
                } catch (error) {
                    assertCurrentUserSession(session);
                    if (!isRetryableRemoteSyncError(error)) throw error;
                    remoteSyncPending = true;
                }
            };

            for (const [index, item] of data.projects.entries()) {
                assertCurrentUserSession(session);
                const prior = ids[index] && existing(ids[index]);
                if (prior) {
                    if (!prior.revision) await syncImport(prior.id);
                    continue;
                }
                const totalFiles = item.files.length;
                const domainProjectId = item.project.projectId && ownedProjectIds.has(item.project.projectId) ? item.project.projectId : undefined;
                const importedProjectId = nanoid();

                if (totalFiles > 0) {
                    useSyncProgressStore.getState().setProjectProgress(importedProjectId, {
                        projectId: importedProjectId,
                        total: totalFiles,
                        completed: 0,
                        phase: "uploading",
                        message: "正在上传媒体至云端",
                    });
                }

                try {
                    const resources = await importCanvasFiles(item.files, zip, session, archive?.files, () => useSyncProgressStore.getState().incrementProjectCompleted(importedProjectId));
                    assertCurrentUserSession(session);
                    const prepared = remapImportedProject(item, resources);
                    const registered = await registerImportedCanvasAssets(prepared, importedProjectId, domainProjectId, session);
                    assertCurrentUserSession(session);
                    linksPending ||= registered.linksPending;
                    const drawings = new Map(
                        await Promise.all(
                            (item.drawingDocuments || []).map(async (document) => {
                                const previewFile = document.previewPath ? zip.get(document.previewPath) : undefined;
                                const preview = previewFile && !previewFile.type ? previewFile.slice(0, previewFile.size, "image/png") : previewFile;
                                const renderFile = document.generationRender?.path ? zip.get(document.generationRender.path) : undefined;
                                const renderBlob = renderFile && !renderFile.type ? renderFile.slice(0, renderFile.size, document.generationRender?.mimeType || "image/png") : renderFile;
                                const render =
                                    renderBlob && document.generationRender
                                        ? ({
                                              blob: renderBlob,
                                              pageId: document.generationRender.pageId,
                                              width: document.generationRender.width,
                                              height: document.generationRender.height,
                                              mimeType: document.generationRender.mimeType,
                                              background: document.generationRender.background,
                                          } satisfies CanvasDrawingRenderDraft)
                                        : undefined;
                                const engine = document.engine || "tldraw";
                                const saved = await saveCanvasDrawing(
                                    importedProjectId,
                                    document.drawingId,
                                    engine,
                                    document.snapshot,
                                    {
                                        version: 2,
                                        engine,
                                        snapshot: document.snapshot,
                                        revision: Math.max(0, document.revision - 1),
                                        updatedAt: document.updatedAt,
                                        shapeCount: document.shapeCount,
                                        pageCount: document.pageCount,
                                    },
                                    preview,
                                    render,
                                );
                                return [document.drawingId, saved] as const;
                            }),
                        ),
                    );
                    const remappedNodes = registered.nodes.map((node) => {
                        if (node.type !== "drawing" || !node.metadata?.drawingId) return node;
                        const saved = drawings.get(node.metadata.drawingId);
                        return saved ? { ...node, metadata: { ...node.metadata, drawingDocument: saved.drawingDocument, drawingRevision: saved.revision, drawingUpdatedAt: saved.updatedAt } } : node;
                    });
                    assertCurrentUserSession(session);
                    // 首次暴露给自动同步的快照就必须只包含当前账号的原件与素材。
                    const ready = { ...prepared, projectId: domainProjectId, nodes: remappedNodes, timeline: registered.timeline };
                    assertCanvasPayloadFits(ready);
                    importProject(ready, importedProjectId);

                    useSyncProgressStore.getState().setProjectProgress(importedProjectId, {
                        phase: "saving",
                        message: remoteSyncEnabled ? "正在保存画布结构" : "正在保存本地画布",
                    });
                    if (archive) {
                        await Promise.all([flushAssetStorePersistence(), flushCanvasStorePersistence()]);
                        assertCurrentUserSession(session);
                        ids[index] = importedProjectId;
                        await storage.setItem(archive.key, JSON.stringify(ids));
                        assertCurrentUserSession(session);
                        await syncImport(importedProjectId);
                    }
                } catch (error) {
                    assertCurrentUserSession(session);
                    useSyncProgressStore.getState().setProjectProgress(importedProjectId, {
                        phase: "error",
                        message: error instanceof Error ? error.message : "画布导入未完成",
                    });
                    throw error;
                } finally {
                    if (!remoteSyncEnabled) useSyncProgressStore.getState().setProjectProgress(importedProjectId, null);
                }
            }

            if (!remoteSyncEnabled) await Promise.all([flushAssetStorePersistence(), flushCanvasStorePersistence()]);
            if (archive && !remoteSyncPending) await storage.removeItem(archive.key);
            assertCurrentUserSession(session);
            if (remoteSyncPending || linksPending) {
                message.warning(`已在本机保存 ${data.projects.length} 个画布，云端同步未完成，将自动重试，无需重复导入`);
            } else {
                message.success(remoteSyncEnabled ? `已导入 ${data.projects.length} 个画布并完成云端同步` : `已导入 ${data.projects.length} 个画布并保存到本地`);
            }
        } catch (error) {
            hideLoading();
            console.error("导入画布失败", error);
            message.error(error instanceof Error ? `导入失败：${error.message}` : "导入失败，请选择有效的画布压缩包");
        } finally {
            setImporting(false);
            if (inputRef.current) inputRef.current.value = "";
        }
    };

    const autoOpen = mode === "new" || mode === "recent" || mode === "handoff";
    useEffect(() => {
        if (!autoOpen || !canCreate || (userId && !libraryQuery.isSuccess) || autoOpenRef.current) return;
        autoOpenRef.current = true;
        if (mode === "recent" && projects[0]?.id) {
            enterProject(projects[0].id);
            return;
        }
        openNewDraft();
    }, [autoOpen, canCreate, enterProject, mode, openNewDraft, projects, userId, libraryQuery.isSuccess]);

    if (autoOpen && hydrated && folderReady && !libraryQuery.isError) return <main className="flex h-full items-center justify-center bg-background text-sm text-stone-500">正在打开画布...</main>;

    return (
        <WorkspacePage className="studio-collection-page canvas-list-page">
            <div className="studio-band">
                <h1 className="sr-only">我的画布</h1>
                {folderId && (
                    <div className="mb-3 flex min-w-0 items-center gap-2">
                        <Button type="text" icon={<ArrowLeft />} onClick={() => openFolder()}>
                            画布库
                        </Button>
                        {activeFolder && <h2 className="truncate text-body-md font-semibold">{activeFolder.name}</h2>}
                    </div>
                )}
                <CollectionToolbar
                    label="画布浏览工具"
                    active={Boolean(keyword || projectFilter !== "all" || sort !== "updated")}
                    onReset={() => {
                        setKeyword("");
                        setProjectFilter("all");
                        setSort("updated");
                    }}
                    trailing={
                        <>
                            <Button type="text" icon={<History />} onClick={() => setHistoryOpen(true)}>
                                创作历史
                            </Button>
                            {!folderId && userId && (
                                <Button icon={<FolderPlus />} disabled={!sessionHydrated} onClick={() => setFolderAction({ kind: "create" })}>
                                    新建文件夹
                                </Button>
                            )}
                            <Button type="primary" disabled={!canCreate} icon={<Plus />} onClick={createAndEnter}>
                                新建画布
                            </Button>
                            {!folderId && (
                                <Button disabled={!hydrated} loading={importing} icon={<FileUp />} onClick={() => inputRef.current?.click()}>
                                    导入
                                </Button>
                            )}
                        </>
                    }
                >
                    <ListSearchInput value={keyword} placeholder={folderId ? "搜索此文件夹" : userId ? "搜索画布或文件夹" : "搜索画布"} aria-label={folderId ? "搜索此文件夹" : "搜索画布"} onValueChange={setKeyword} />
                    {shortDramaEnabled && (
                        <Dropdown trigger={["click"]} placement="bottomLeft" classNames={{ root: "canvas-list-project-menu" }} menu={{ items: projectFilterItems, selectedKeys: [projectFilter], onClick: ({ key }) => setProjectFilter(String(key)) }}>
                            <Button className="canvas-list-project-filter" icon={<SlidersHorizontal />} aria-label="按所属项目筛选" title={projectFilterLabel}>
                                <span className="truncate">{projectFilterLabel}</span>
                            </Button>
                        </Dropdown>
                    )}
                    <Dropdown trigger={["click"]} placement="bottomLeft" menu={{ items: sortItems, selectedKeys: [sort], onClick: ({ key }) => setSort(key as typeof sort) }}>
                        <Button icon={sort === "updated" ? <Clock3 /> : sort === "name" ? <ArrowDownAZ /> : <ListFilter />} aria-label="画布排序">
                            {sortLabel}
                        </Button>
                    </Dropdown>
                </CollectionToolbar>
            </div>

            <div className="collection-content">
                {userId && foldersQuery.isError && (
                    <div role="alert" className="mb-3 flex items-center gap-2 text-sm">
                        <span>文件夹读取失败</span>
                        <Button type="link" onClick={() => void foldersQuery.refetch()}>
                            重试
                        </Button>
                    </div>
                )}
                {selectedIds.length ? (
                    <div className="collection-selection-bar">
                        <strong className="mr-auto font-medium">已选 {selectedIds.length} 个画布</strong>
                        {canMoveToFolder && (
                            <Button size="small" icon={<FolderInput className="size-3.5" />} onClick={() => setFolderAction({ kind: "move", ids: selectedIds })}>
                                移动到文件夹
                            </Button>
                        )}
                        {shortDramaEnabled && (
                            <Button
                                size="small"
                                disabled={!hydrated || projectQuery.isLoading}
                                onClick={() => {
                                    setAssociationProjectId(selectedProjects[0]?.projectId || "");
                                    setAssociationOpen(true);
                                }}
                            >
                                加入项目
                            </Button>
                        )}
                        {shortDramaEnabled && selectedProjects.some((project) => project.projectId) ? (
                            <Button
                                size="small"
                                disabled={!hydrated}
                                onClick={() => {
                                    setAssociationProjectId("");
                                    void associateSelected("");
                                }}
                            >
                                移出项目
                            </Button>
                        ) : null}
                        <Button size="small" disabled={!hydrated} icon={<Download className="size-3.5" />} onClick={() => void exportSelected()}>
                            导出
                        </Button>
                        <Button size="small" danger disabled={!hydrated} onClick={() => setDeleteIds(selectedIds)}>
                            删除
                        </Button>
                    </div>
                ) : null}

                {folderId && foldersQuery.isSuccess && !activeFolder ? (
                    <WorkspaceState icon="canvas" title="文件夹不存在" />
                ) : folderId && foldersQuery.isError ? (
                    <WorkspaceErrorState compact title="文件夹读取失败" description={foldersQuery.error.message} actionLabel="重试" onRetry={() => void foldersQuery.refetch()} />
                ) : userId && libraryQuery.isError && !hasRenderableProjects ? (
                    <WorkspaceErrorState compact title="画布列表读取失败" description={libraryQuery.error instanceof Error ? libraryQuery.error.message : "请检查网络后重试。"} actionLabel="重试" onRetry={() => void libraryQuery.refetch()} />
                ) : !hydrated || (userId && ((folderId && foldersQuery.isPending) || (libraryQuery.isPending && !hasRenderableProjects))) ? (
                    <WorkspaceLoadingState label="正在恢复画布" detail="读取本地缓存与账号同步状态" />
                ) : visibleProjects.length || visibleFolders.length ? (
                    <>
                        <CollectionGrid className={`canvas-collection-grid${libraryQuery.isFetching && !libraryQuery.isPlaceholderData ? " is-stale" : ""}`}>
                            {visibleFolders.map((folder) => (
                                <CanvasLibraryFolderCard
                                    key={`folder:${folder.id}`}
                                    folder={folder}
                                    onOpen={() => openFolder(folder.id)}
                                    onAction={setFolderAction}
                                    onCanvasDrop={
                                        canDragToFolder
                                            ? (canvasId) => {
                                                  const project = visibleProjects.find((item) => item.id === canvasId);
                                                  if (project && project.folderId !== folder.id) dropMove.mutate({ canvasId, folder });
                                              }
                                            : undefined
                                    }
                                />
                            ))}
                            {visibleProjects.map((project) => (
                                <CanvasFolderCard
                                    cost={canvasCosts.get(project.id)}
                                    key={project.id}
                                    project={project}
                                    projectName={project.projectId ? projectNames.get(project.projectId) || "未同步项目" : undefined}
                                    onClick={() => enterProject(project.id)}
                                    onPrefetch={preloadProject}
                                    onMove={canMoveToFolder ? () => setFolderAction({ kind: "move", ids: [project.id] }) : undefined}
                                    onDragStart={
                                        canDragToFolder
                                            ? (event) => {
                                                  event.dataTransfer.effectAllowed = "move";
                                                  event.dataTransfer.setData(CANVAS_LIBRARY_DRAG_TYPE, project.id);
                                              }
                                            : undefined
                                    }
                                    opening={openingProjectId === project.id}
                                />
                            ))}
                        </CollectionGrid>
                        {libraryQuery.isError ? (
                            <p role="status" className="mt-3 text-center text-xs text-foreground/55">
                                {libraryQuery.error instanceof Error ? libraryQuery.error.message : "正在显示上次缓存的画布列表"}
                            </p>
                        ) : null}
                    </>
                ) : keyword || projectFilter !== "all" ? (
                    <WorkspaceNoResultsState
                        icon="canvas"
                        query={keyword}
                        onClear={() => {
                            setKeyword("");
                            setProjectFilter("all");
                        }}
                    />
                ) : (
                    <WorkspaceState
                        icon="canvas"
                        title={folderId ? "文件夹里还没有画布" : "还没有画布"}
                        action={
                            <Button type="primary" icon={<Plus />} disabled={!canCreate} title={hydrated ? undefined : "正在恢复本地画布，完成后可新建"} onClick={createAndEnter}>
                                新建画布
                            </Button>
                        }
                    />
                )}
                {/* 无限滚动哨兵：只在加载中显示安静的 spinner、失败时给重试；全部加载后不再输出总数文案。 */}
                {hydrated && visibleProjects.length && (hasMore || libraryQuery.isFetchNextPageError) ? (
                    <div ref={loadMoreRef} className="library-load-more" aria-live="polite" aria-busy={libraryQuery.isFetchingNextPage}>
                        {libraryQuery.isFetchNextPageError ? (
                            <Button onClick={() => void libraryQuery.fetchNextPage()}>加载失败，重试</Button>
                        ) : libraryQuery.isFetchingNextPage ? (
                            <LoaderCircle className="size-4 animate-spin" role="img" aria-label="正在加载更多画布" />
                        ) : null}
                    </div>
                ) : null}
            </div>

            <input ref={inputRef} type="file" accept="application/zip,.zip" className="hidden" onChange={(event) => void importCanvas(event.target.files?.[0])} />
            <AppModal
                title="加入项目"
                open={shortDramaEnabled && associationOpen}
                width={440}
                okText="保存关联"
                cancelText="取消"
                okButtonProps={{ disabled: !associationProjectId, loading: projectQuery.isFetching }}
                onCancel={() => setAssociationOpen(false)}
                onOk={() => void associateSelected()}
                centered
            >
                <Select
                    appearance="field"
                    className="w-full"
                    value={associationProjectId || undefined}
                    placeholder="选择项目"
                    options={(projectQuery.data?.projects || []).map((item) => ({ label: item.project.name, value: item.project.id }))}
                    onChange={setAssociationProjectId}
                />
            </AppModal>
            {folderAction && (
                <CanvasLibraryFolderDialog
                    action={folderAction}
                    folders={folders}
                    onClose={() => setFolderAction(undefined)}
                    onSaved={() => {
                        setFolderAction(undefined);
                        if (folderAction.kind === "move") {
                            refreshMovedCanvases(folderAction.ids);
                        } else {
                            void queryClient.invalidateQueries({ queryKey: foldersKey });
                            if (folderAction.kind === "delete") void queryClient.invalidateQueries({ queryKey: libraryKey });
                        }
                    }}
                />
            )}
            <CanvasHistoryDrawer open={historyOpen} onClose={() => setHistoryOpen(false)} />
            {deleteDialogOpen ? (
                <Suspense fallback={null}>
                    <CanvasDeleteProjectsDialog />
                </Suspense>
            ) : null}
        </WorkspacePage>
    );
}
