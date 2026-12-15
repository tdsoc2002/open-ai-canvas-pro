import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "motion/react";
import { CanvasWorkspaceAssetPanel } from "./canvas-workspace-asset-panel";
import { CanvasWorkspaceHistoryPanel } from "./canvas-workspace-history-panel";
import type { InsertAssetPayload } from "./asset-picker-modal";
import { useDeferredValue, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from "react";
import { Button } from "antd";
import { useTranslation } from "react-i18next";
import { Clapperboard, ClipboardCheck, Folder, History, Images, Layers3, X } from "@/components/ui/icons";
import { aceternityMotion } from "@/lib/aceternity-motion";
import { searchCanvasNodes } from "@/lib/canvas/canvas-node-search";
import { useEffectiveConfig } from "@/stores/use-config-store";
import { canvasDockStyle } from "@/lib/canvas/canvas-aceternity-style";
import { canvasThemes } from "@/lib/canvas-theme";
import { useActiveTheme } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "@/types/canvas";
import type { GenerationTask } from "@/services/api/task-center";
import { useCanvasRecoveryMedia, useCanvasWorkspaceTasks } from "@/pages/canvas/use-canvas-workspace-tasks";
import type { RecoveredMediaPayload } from "@/lib/canvas/canvas-video-recovery";
import { CanvasWorkspaceNodeListPanel } from "./canvas-workspace-node-list-panel";
import { CanvasWorkspaceTaskPanel } from "./canvas-workspace-task-panel";
import "./canvas-workspace-panel.css";

export function CanvasWorkspacePanel({
    heading,
    railMenu,
    railFooter,
    railToolsRef,
    shotsOpen,
    onOpenShots,
    projectId,
    discoverMedia,
    nodes,
    selectedNodeIds,
    onClose,
    open,
    onOpen,
    onInsertAssets,
    onRestoreAsset,
    onFocus,
    onAssets,
    onProjectAssets,
    onCancelTask,
}: {
    heading?: ReactNode;
    railMenu?: ReactNode;
    railFooter?: ReactNode;
    railToolsRef?: Ref<HTMLDivElement>;
    shotsOpen?: boolean;
    onOpenShots?: () => void;
    projectId: string;
    discoverMedia: boolean;
    nodes: CanvasNodeData[];
    selectedNodeIds: Set<string>;
    onClose: () => void;
    open: boolean;
    onOpen: () => void;
    onInsertAssets: (payloads: InsertAssetPayload[]) => Promise<CanvasNodeData[]>;
    onRestoreAsset: (payload: RecoveredMediaPayload, resourceId: string, signal: AbortSignal) => Promise<CanvasNodeData>;
    onFocus: (id: string) => void;
    onAssets: () => void;
    onProjectAssets?: () => void;
    onCancelTask: (task: GenerationTask) => void;
}) {
    const { t } = useTranslation();
    const reducedMotion = useReducedMotion();
    const railGroupId = useId();
    const [tab, setTab] = useState("nodes");
    const theme = canvasThemes[useActiveTheme()];
    const [query, setQuery] = useState("");
    const mediaOnly = tab === "media";
    const history = tab === "history" || mediaOnly;
    const deferredQuery = useDeferredValue(query);
    const config = useEffectiveConfig();
    const results = useMemo(() => (open && tab === "nodes" ? searchCanvasNodes(nodes, deferredQuery, nodes.length, config) : []), [open, tab, nodes, deferredQuery, config]);
    const toggleRef = useRef<HTMLButtonElement>(null);
    const closePanel = () => {
        onClose();
        toggleRef.current?.focus();
    };
    const markPointer = (event: PointerEvent<HTMLElement>) => {
        event.currentTarget.dataset.inputModality = "pointer";
    };
    const markKeyboard = (event: KeyboardEvent<HTMLElement>) => {
        if (event.key === "Tab" || event.key === "Enter" || event.key === " ") event.currentTarget.dataset.inputModality = "keyboard";
    };
    const recovery = useCanvasRecoveryMedia(projectId, nodes, discoverMedia || (open && mediaOnly));
    const workspace = useCanvasWorkspaceTasks(projectId, open && (tab === "tasks" || tab === "history"), tab === "history" ? "history" : "active");
    const tasks = mediaOnly ? recovery : workspace;
    const content = (
        <div
            className="canvas-workspace-panel relative flex h-full min-h-0 flex-col text-foreground"
            style={{ "--canvas-workspace-base": theme.node.panel } as CSSProperties}
            data-canvas-no-zoom
            data-canvas-wheel-scroll
            onWheel={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
        >
            <button className="canvas-workspace-close" type="button" aria-label="关闭工作区" onClick={closePanel}>
                <X className="size-4" />
            </button>
            <motion.div key={tab} initial={reducedMotion ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.15, ease: aceternityMotion.easing.enter }} className="flex min-h-0 flex-1 flex-col">
                {tab === "nodes" && <CanvasWorkspaceNodeListPanel nodes={nodes} config={config} results={results} query={query} deferredQuery={deferredQuery} selectedNodeIds={selectedNodeIds} onQueryChange={setQuery} onFocus={onFocus} />}
                {tab === "assets" && <CanvasWorkspaceAssetPanel onInsert={onInsertAssets} onManage={onAssets} onProjectAssets={onProjectAssets} />}
                {(tab === "tasks" || history) && (
                    <>
                        {tasks.error ? (
                            <div role="alert" className="p-4">
                                任务加载失败。<Button onClick={() => void tasks.refetch()}>重试</Button>
                            </div>
                        ) : tasks.loading ? (
                            <p className="p-4">正在加载任务…</p>
                        ) : history ? (
                            <CanvasWorkspaceHistoryPanel
                                key={projectId}
                                projectId={projectId}
                                nodes={nodes}
                                onRestoreAsset={onRestoreAsset}
                                onFocus={onFocus}
                                tasks={tasks.allTasks}
                                recoveryMedia={mediaOnly ? recovery.media : undefined}
                                onToggleMedia={() => setTab(mediaOnly ? "history" : "media")}
                                hasMore={tasks.hasMore}
                                onLoadMore={() => void tasks.fetchMore()}
                                refreshFailed={tasks.refreshFailed}
                                refreshing={tasks.refreshing}
                                onRefresh={() => void tasks.refetch()}
                                onCancelTask={onCancelTask}
                            />
                        ) : (
                            <CanvasWorkspaceTaskPanel tasks={tasks.tasks.filter((t) => t.status === "queued" || t.status === "running")} refreshing={tasks.refreshing} onRefresh={() => void tasks.refetch()} onCancelTask={onCancelTask} />
                        )}
                    </>
                )}
            </motion.div>
        </div>
    );
    const entries = [
        { id: "nodes", label: "节点", icon: Layers3 },
        { id: "assets", label: "素材库", icon: Folder },
        { id: "tasks", label: "任务", icon: ClipboardCheck },
        { id: "history", label: "历史", icon: History },
        ...((discoverMedia && recovery.media.size) || (open && mediaOnly) ? [{ id: "media", label: t("canvasC.workspaceHistory.recover"), icon: Images }] : []),
    ];
    return (
        <div
            className={`canvas-workspace-corner${open ? " is-expanded" : ""}`}
            style={{ ...canvasDockStyle(theme), background: undefined, boxShadow: undefined, "--canvas-workspace-base": theme.node.panel, "--canvas-workspace-outline": theme.toolbar.border } as CSSProperties}
            data-canvas-no-zoom
            onWheel={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {heading}
            <div
                className="canvas-workspace-shell"
                onKeyDown={(event) => {
                    const target = event.target as Element;
                    if (open && event.key === "Escape" && !event.defaultPrevented && event.currentTarget.contains(target) && !target.closest(".canvas-workspace-rail-menu")) {
                        event.stopPropagation();
                        closePanel();
                    }
                }}
            >
                <nav className="canvas-workspace-rail" aria-label="画布左侧菜单" data-canvas-wheel-scroll>
                    {railMenu ? <div className="canvas-workspace-rail-menu">{railMenu}</div> : null}
                    <LayoutGroup id={railGroupId}>
                        <div className="canvas-workspace-rail-items">
                            {entries.map(({ id, label, icon: Icon }) => (
                                <button
                                    key={id}
                                    type="button"
                                    data-no-press
                                    className="canvas-workspace-rail-button"
                                    title={id === "media" ? t("canvasC.workspaceHistory.unlinkedMedia") : open && tab === id ? `收起${label}` : `打开${label}`}
                                    aria-pressed={open && tab === id}
                                    onPointerDown={markPointer}
                                    onKeyDown={markKeyboard}
                                    onClick={(event) => {
                                        toggleRef.current = event.currentTarget;
                                        if (open && tab === id) onClose();
                                        else {
                                            setTab(id);
                                            onOpen();
                                        }
                                    }}
                                >
                                    {open && tab === id ? <motion.span layoutId="canvas-workspace-rail-pill" aria-hidden="true" className="canvas-workspace-rail-pill" transition={reducedMotion ? { duration: 0 } : aceternityMotion.spring.pill} /> : null}
                                    <Icon />
                                    <span>{label}</span>
                                </button>
                            ))}
                        </div>
                    </LayoutGroup>
                    {onOpenShots ? (
                        <div className="canvas-workspace-rail-items canvas-workspace-rail-tools">
                            {railToolsRef ? <div ref={railToolsRef} className="contents" /> : null}
                            <button
                                type="button"
                                className="canvas-workspace-rail-button"
                                aria-label="镜头抽卡"
                                title="镜头抽卡"
                                aria-haspopup="dialog"
                                aria-expanded={Boolean(shotsOpen)}
                                onPointerDown={markPointer}
                                onKeyDown={markKeyboard}
                                onClick={onOpenShots}
                            >
                                <Clapperboard aria-hidden="true" />
                                <span>镜头抽卡</span>
                            </button>
                        </div>
                    ) : railToolsRef ? (
                        <div ref={railToolsRef} className="canvas-workspace-rail-items canvas-workspace-rail-tools" />
                    ) : null}
                    {railFooter ? <div className="canvas-workspace-rail-footer">{railFooter}</div> : null}
                </nav>
                <AnimatePresence initial={false}>
                    {open ? (
                        <motion.aside
                            id="canvas-workspace-details"
                            className="min-h-0 min-w-0 flex-1"
                            aria-label="画布工作区"
                            initial={reducedMotion ? false : { opacity: 0, x: -10 }}
                            animate={{ opacity: 1, x: 0 }}
                            exit={reducedMotion ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, x: -8, pointerEvents: "none" }}
                            transition={{ duration: aceternityMotion.duration.spatial, ease: aceternityMotion.easing.enter }}
                        >
                            {content}
                        </motion.aside>
                    ) : null}
                </AnimatePresence>
            </div>
        </div>
    );
}
