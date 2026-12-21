import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { canonicalize } from "json-canonicalize";

import type { CanvasAppearance } from "@/lib/canvas/canvas-appearance";
import type { CanvasBackgroundMode } from "@/lib/canvas-theme";
import type { CanvasAssistantSession, CanvasConnection, CanvasNodeData, ContextMenuState } from "@/types/canvas";

export type CanvasHistorySnapshot = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    chatSessions: CanvasAssistantSession[];
    activeChatId: string | null;
    canvasAppearance: CanvasAppearance;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
};

type EntityChange<T> = {
    id: string;
    before?: T;
    after?: T;
};

type EntityPatch<T> = {
    changes: EntityChange<T>[];
    beforeOrder?: string[];
    afterOrder?: string[];
};

type ValuePatch<T> = {
    before: T;
    after: T;
};

type CanvasHistoryPatch = {
    nodes?: EntityPatch<CanvasNodeData>;
    connections?: EntityPatch<CanvasConnection>;
    chatSessions?: EntityPatch<CanvasAssistantSession>;
    activeChatId?: ValuePatch<string | null>;
    canvasAppearance?: ValuePatch<CanvasAppearance>;
    backgroundMode?: ValuePatch<CanvasBackgroundMode>;
    showImageInfo?: ValuePatch<boolean>;
};

type UseCanvasHistoryOptions = CanvasHistorySnapshot & {
    projectLoaded: boolean;
    onHistoryConflict: () => void;
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setConnections: Dispatch<SetStateAction<CanvasConnection[]>>;
    setChatSessions: Dispatch<SetStateAction<CanvasAssistantSession[]>>;
    setActiveChatId: Dispatch<SetStateAction<string | null>>;
    applyCanvasAppearance: (appearance: CanvasAppearance) => void;
    setBackgroundMode: Dispatch<SetStateAction<CanvasBackgroundMode>>;
    setShowImageInfo: Dispatch<SetStateAction<boolean>>;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
};

export function useCanvasHistory({
    projectLoaded,
    onHistoryConflict,
    nodes,
    connections,
    chatSessions,
    activeChatId,
    canvasAppearance,
    backgroundMode,
    showImageInfo,
    setNodes,
    setConnections,
    setChatSessions,
    setActiveChatId,
    applyCanvasAppearance,
    setBackgroundMode,
    setShowImageInfo,
    setSelectedNodeIds,
    setSelectedConnectionId,
    setContextMenu,
}: UseCanvasHistoryOptions) {
    const historyRef = useRef<{ past: CanvasHistoryPatch[]; future: CanvasHistoryPatch[] }>({ past: [], future: [] });
    const lastHistoryRef = useRef<CanvasHistorySnapshot | null>(null);
    const historyCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const applyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const applyingHistoryRef = useRef(false);
    const historyPausedRef = useRef(false);
    const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });

    const createHistorySnapshot = useCallback(
        (): CanvasHistorySnapshot => ({ nodes, connections, chatSessions, activeChatId, canvasAppearance, backgroundMode, showImageInfo }),
        [activeChatId, backgroundMode, canvasAppearance, chatSessions, connections, nodes, showImageInfo],
    );

    const clearCommitTimer = useCallback(() => {
        if (!historyCommitTimerRef.current) return;
        clearTimeout(historyCommitTimerRef.current);
        historyCommitTimerRef.current = null;
    }, []);

    const resetHistory = useCallback(
        (snapshot: CanvasHistorySnapshot) => {
            clearCommitTimer();
            if (applyTimerRef.current) {
                clearTimeout(applyTimerRef.current);
                applyTimerRef.current = null;
            }
            historyRef.current = { past: [], future: [] };
            lastHistoryRef.current = snapshot;
            applyingHistoryRef.current = false;
            historyPausedRef.current = false;
            setHistoryState({ canUndo: false, canRedo: false });
        },
        [clearCommitTimer],
    );

    const applyHistorySnapshot = useCallback(
        (snapshot: CanvasHistorySnapshot) => {
            clearCommitTimer();
            applyingHistoryRef.current = true;
            lastHistoryRef.current = snapshot;
            setNodes(snapshot.nodes);
            setConnections(snapshot.connections);
            setChatSessions(snapshot.chatSessions);
            setActiveChatId(snapshot.activeChatId);
            applyCanvasAppearance(snapshot.canvasAppearance);
            setBackgroundMode(snapshot.backgroundMode);
            setShowImageInfo(snapshot.showImageInfo);
            setSelectedNodeIds(new Set());
            setSelectedConnectionId(null);
            setContextMenu(null);
            if (applyTimerRef.current) clearTimeout(applyTimerRef.current);
            applyTimerRef.current = setTimeout(() => {
                applyingHistoryRef.current = false;
                applyTimerRef.current = null;
                setHistoryState({ canUndo: historyRef.current.past.length > 0, canRedo: historyRef.current.future.length > 0 });
            });
        },
        [applyCanvasAppearance, clearCommitTimer, setActiveChatId, setBackgroundMode, setChatSessions, setConnections, setContextMenu, setNodes, setSelectedConnectionId, setSelectedNodeIds, setShowImageInfo],
    );

    const commitLocalHistory = useCallback(
        (current: CanvasHistorySnapshot) => {
            clearCommitTimer();
            const last = lastHistoryRef.current;
            if (!last || snapshotsShareReferences(last, current)) return;
            lastHistoryRef.current = current;
            const patch = createCanvasHistoryPatch(last, current);
            if (!patch) return;
            historyRef.current.past = [...historyRef.current.past.slice(-49), patch];
            historyRef.current.future = [];
            setHistoryState({ canUndo: true, canRedo: false });
        },
        [clearCommitTimer],
    );

    const acceptSyncedHistory = useCallback(
        (editor: CanvasHistorySnapshot, merged: CanvasHistorySnapshot) => {
            // 先收进 180ms 防抖窗口内的本地编辑，再用合并结果推进基线。远端写入本身不生成撤销命令。
            commitLocalHistory(editor);
            lastHistoryRef.current = merged;
        },
        [commitLocalHistory],
    );

    const stepHistory = useCallback(
        (undo: boolean) => {
            if (historyCommitTimerRef.current) commitLocalHistory(createHistorySnapshot());
            const { past, future } = historyRef.current;
            const patch = (undo ? past : future).pop();
            const current = lastHistoryRef.current;
            if (!patch || !current) return;
            const next = applyCanvasHistoryPatch(current, patch, undo ? "before" : "after");
            if (!next) {
                setHistoryState({ canUndo: past.length > 0, canRedo: future.length > 0 });
                onHistoryConflict();
                return;
            }
            (undo ? future : past).push(patch);
            applyHistorySnapshot(next);
        },
        [applyHistorySnapshot, commitLocalHistory, createHistorySnapshot, onHistoryConflict],
    );
    const undoCanvas = useCallback(() => stepHistory(true), [stepHistory]);
    const redoCanvas = useCallback(() => stepHistory(false), [stepHistory]);

    const getHistoryCleanupContext = useCallback(() => ({ history: historyRef.current, lastHistory: lastHistoryRef.current }), []);

    useEffect(() => {
        if (!projectLoaded || applyingHistoryRef.current || historyPausedRef.current) return;
        const next = createHistorySnapshot();
        const previous = lastHistoryRef.current;
        if (!previous || snapshotsShareReferences(previous, next)) return;

        clearCommitTimer();
        historyCommitTimerRef.current = setTimeout(() => commitLocalHistory(next), 180);

        return clearCommitTimer;
    }, [clearCommitTimer, commitLocalHistory, createHistorySnapshot, projectLoaded]);

    useEffect(
        () => () => {
            clearCommitTimer();
            if (applyTimerRef.current) clearTimeout(applyTimerRef.current);
        },
        [clearCommitTimer],
    );

    return { acceptSyncedHistory, getHistoryCleanupContext, historyPausedRef, historyState, redoCanvas, resetHistory, undoCanvas };
}

function snapshotsShareReferences(before: CanvasHistorySnapshot, after: CanvasHistorySnapshot) {
    return (
        before.nodes === after.nodes &&
        before.connections === after.connections &&
        before.chatSessions === after.chatSessions &&
        before.activeChatId === after.activeChatId &&
        before.canvasAppearance === after.canvasAppearance &&
        before.backgroundMode === after.backgroundMode &&
        before.showImageInfo === after.showImageInfo
    );
}

export function createCanvasHistoryPatch(before: CanvasHistorySnapshot, after: CanvasHistorySnapshot): CanvasHistoryPatch | null {
    const patch: CanvasHistoryPatch = {};
    patch.nodes = createEntityPatch(before.nodes, after.nodes);
    patch.connections = createEntityPatch(before.connections, after.connections);
    patch.chatSessions = createEntityPatch(before.chatSessions, after.chatSessions);
    if (before.activeChatId !== after.activeChatId) patch.activeChatId = { before: before.activeChatId, after: after.activeChatId };
    if (!sameValue(before.canvasAppearance, after.canvasAppearance)) patch.canvasAppearance = { before: before.canvasAppearance, after: after.canvasAppearance };
    if (before.backgroundMode !== after.backgroundMode) patch.backgroundMode = { before: before.backgroundMode, after: after.backgroundMode };
    if (before.showImageInfo !== after.showImageInfo) patch.showImageInfo = { before: before.showImageInfo, after: after.showImageInfo };
    return Object.values(patch).some(Boolean) ? patch : null;
}

function createEntityPatch<T extends { id: string }>(before: T[], after: T[]): EntityPatch<T> | undefined {
    if (before === after) return;
    const beforeById = new Map(before.map((item) => [item.id, item]));
    const afterById = new Map(after.map((item) => [item.id, item]));
    const ids = new Set([...beforeById.keys(), ...afterById.keys()]);
    const changes: EntityChange<T>[] = [];
    ids.forEach((id) => {
        const beforeItem = beforeById.get(id);
        const afterItem = afterById.get(id);
        if (!sameValue(beforeItem, afterItem)) changes.push({ id, before: beforeItem, after: afterItem });
    });

    const beforeOrder = before.map((item) => item.id);
    const afterOrder = after.map((item) => item.id);
    const orderChanged = beforeOrder.length !== afterOrder.length || beforeOrder.some((id, index) => id !== afterOrder[index]);
    if (!changes.length && !orderChanged) return undefined;
    return {
        changes,
        beforeOrder: orderChanged ? beforeOrder : undefined,
        afterOrder: orderChanged ? afterOrder : undefined,
    };
}

const conflict = Symbol("history conflict");
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
const sameValue = (a: unknown, b: unknown) => a === b || (a != null && b != null && typeof a === "object" && typeof b === "object" && canonicalize(a) === canonicalize(b));

// 只反转这条命令改动过的字段。发生冲突时跳过整条命令，保留其他人新建的连线与分组关系。
function applyValue(current: unknown, expected: unknown, target: unknown): unknown {
    if (sameValue(expected, target)) return current;
    if (sameValue(current, expected)) return target;
    if (!isRecord(current) || !isRecord(expected) || !isRecord(target)) return conflict;
    const result = { ...current };
    for (const key of new Set([...Object.keys(expected), ...Object.keys(target)])) {
        if (key === "updatedAt" || key === "__proto__") continue;
        const value = applyValue(current[key], expected[key], target[key]);
        if (value === conflict) return conflict;
        if (value === undefined) delete result[key];
        else result[key] = value;
    }
    return result;
}

export function applyCanvasHistoryPatch(snapshot: CanvasHistorySnapshot, patch: CanvasHistoryPatch, side: "before" | "after"): CanvasHistorySnapshot | null {
    const from = side === "before" ? "after" : "before";
    const nodes = applyEntityPatch(snapshot.nodes, patch.nodes, side);
    const connections = applyEntityPatch(snapshot.connections, patch.connections, side);
    const chatSessions = applyEntityPatch(snapshot.chatSessions, patch.chatSessions, side);
    if (!nodes || !connections || !chatSessions) return null;
    const nodeIds = new Set(nodes.map((node) => node.id));
    if (nodes.some((node) => node.parentId && !nodeIds.has(node.parentId))) return null;
    if (connections.some((edge) => !nodeIds.has(edge.fromNodeId) || !nodeIds.has(edge.toNodeId))) return null;
    const result = { ...snapshot, nodes, connections, chatSessions };
    for (const key of ["activeChatId", "canvasAppearance", "backgroundMode", "showImageInfo"] as const) {
        const change = patch[key];
        if (!change) continue;
        const value = applyValue(snapshot[key], change[from], change[side]);
        if (value === conflict) return null;
        Object.assign(result, { [key]: value });
    }
    return result;
}

function applyEntityPatch<T extends { id: string }>(current: T[], patch: EntityPatch<T> | undefined, side: "before" | "after") {
    if (!patch) return current;
    const from = side === "before" ? "after" : "before";
    const byId = new Map(current.map((item) => [item.id, item]));
    for (const change of patch.changes) {
        const next = applyValue(byId.get(change.id), change[from], change[side]);
        if (next === conflict) return null;
        if (next === undefined) byId.delete(change.id);
        else byId.set(change.id, next as T);
    }

    const order = patch[side === "before" ? "beforeOrder" : "afterOrder"];
    const original = patch[from === "before" ? "beforeOrder" : "afterOrder"];
    if (!order || !original) return [...byId.values()];
    const known = new Set(original);
    const present = new Set(current.map((item) => item.id));
    const retained = original.filter((id) => present.has(id));
    let index = 0;
    for (const item of current) {
        if (known.has(item.id) && retained[index++] !== item.id) return null;
    }
    // 远端新增对象的位置相对于保留的图层。直接使用原下标会在撤销插入时越过相邻图层。
    const surviving = current.filter((item) => byId.has(item.id));
    const result: T[] = [];
    let cursor = 0;
    for (const id of order) {
        const item = byId.get(id);
        if (!item) continue;
        if (present.has(id)) {
            while (cursor < surviving.length && !known.has(surviving[cursor]!.id)) result.push(surviving[cursor++]!);
            cursor++;
        }
        result.push(item);
    }
    return result.concat(surviving.slice(cursor));
}
