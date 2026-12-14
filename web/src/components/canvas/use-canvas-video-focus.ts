import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createStore, useStore } from "zustand";

import { canvasVideoNeedsHDPoster, canvasZoomVideoTarget } from "@/lib/canvas/canvas-node-lod";
import { observeCanvasGestureActive } from "@/lib/canvas/canvas-live-viewport";
import type { CanvasViewportSize } from "@/lib/canvas/canvas-viewport";
import type { CanvasNodeData, Position, ViewportTransform } from "@/types/canvas";

const createFocusStore = () => createStore<string | null>(() => null);
export const CanvasVideoFocusContext = createContext(createFocusStore());

// 焦点切换时只更新新旧两个视频节点。
export function useCanvasVideoHDPoster(nodeId: string) {
    return useStore(useContext(CanvasVideoFocusContext), (id) => id === nodeId);
}

type ZoomInput = { point: Position; time: number };
type CommittedZoom = ZoomInput & { viewport: ViewportTransform; selectedNodeId: string | null };
export const CANVAS_ZOOM_IDLE_MS = 120;
const RELEASE_DELAY_MS = 400;

export function useCanvasVideoFocus(viewport: ViewportTransform, size: CanvasViewportSize, nodes: readonly CanvasNodeData[] | undefined, selectedId: string | null, interactive: boolean) {
    const [store] = useState(createFocusStore);
    const pendingZoom = useRef<ZoomInput | null>(null);
    const [zoom, commitZoom] = useState<CommittedZoom | null>(null);
    // 缩放落点只属于这一次提交。平移后原坐标可能已经落在另一个视频上。
    const gesture = zoom && zoom.viewport.x === viewport.x && zoom.viewport.y === viewport.y && zoom.viewport.k === viewport.k && zoom.selectedNodeId === selectedId ? zoom : null;
    const target = useMemo(() => {
        if (!interactive || !nodes?.length || !size.width || !size.height) return null;
        const selected = selectedId ? nodes.find((node) => node.id === selectedId) : undefined;
        return canvasZoomVideoTarget(nodes, viewport, size, gesture?.point ?? null, selected);
    }, [interactive, nodes, viewport, size, gesture, selectedId]);
    const current = useStore(store);
    const hdTarget = target && canvasVideoNeedsHDPoster(target, viewport.k, window.devicePixelRatio, target.id === current) ? target.id : null;

    useEffect(() => {
        if (!interactive) {
            pendingZoom.current = null;
            store.setState(null);
            return;
        }
        if (current === hdTarget) return;

        // 滚轮提交已经等过 120ms，双指手势在抬手时提交。新手势期间不切换资源。
        const delay = hdTarget ? CANVAS_ZOOM_IDLE_MS : RELEASE_DELAY_MS;
        let deadline = gesture ? gesture.time + delay : performance.now() + (hdTarget ? 0 : delay);
        let timer: ReturnType<typeof setTimeout>;
        const stop = observeCanvasGestureActive(document, (active) => {
            clearTimeout(timer);
            if (active) {
                deadline = 0;
                return;
            }
            timer = setTimeout(
                () => {
                    stop();
                    store.setState(hdTarget);
                },
                deadline ? Math.max(0, deadline - performance.now()) : delay,
            );
        });
        return () => {
            stop();
            clearTimeout(timer);
        };
    }, [interactive, current, hdTarget, store, gesture, viewport.k]);

    return { store, pendingZoom, commitZoom };
}
