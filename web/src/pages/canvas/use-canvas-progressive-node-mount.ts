import { startTransition, useEffect, useState } from "react";

import { observeCanvasGestureActive } from "@/lib/canvas/canvas-live-viewport";
import type { CanvasNodeRenderLOD } from "@/lib/canvas/canvas-node-lod";

export const MOUNT_BATCH_SIZE = 12;
const SLOW_FRAME_MS = 24;

export type CanvasNodeMountQueue = Map<string, () => void>;

/** 节点自己订阅挂载机会，补一批内容无需再遍历整个世界层和所有连线。 */
export function useCanvasProgressiveNodeMount(order: string[], paused: boolean, levels?: ReadonlyMap<string, CanvasNodeRenderLOD>) {
    const [pending] = useState<CanvasNodeMountQueue>(() => new Map());
    useEffect(() => {
        if (paused || !pending.size) return;
        const queue = order.filter((id) => pending.has(id));
        if (!queue.length) return;
        let cursor = 0;
        let frame = 0;
        let previousFrame = 0;
        // 全景只挂预览或占位，按完整编辑器的批量调度会多等数十帧。
        const previewOnly = levels && queue.every((id) => levels.get(id) !== "full");
        const limit = previewOnly ? MOUNT_BATCH_SIZE * 3 : MOUNT_BATCH_SIZE;
        let batchSize = limit;
        let lastSubmitted: string | undefined;
        const advance = (now: number) => {
            // React 可中断低优先级更新，上一批尚未提交时不要继续堆积新节点。
            if (lastSubmitted && pending.has(lastSubmitted)) {
                frame = requestAnimationFrame(advance);
                return;
            }
            // 帧间隔包含上一批实际的 React 渲染与浏览器绘制时间，不能只计入队列出队耗时。
            if (previousFrame) batchSize = now - previousFrame > SLOW_FRAME_MS ? Math.max(1, Math.floor(batchSize / 2)) : Math.min(limit, batchSize + (previewOnly ? 4 : 1));
            previousFrame = now;
            startTransition(() => {
                let count = 0;
                while (cursor < queue.length && count < batchSize) {
                    const id = queue[cursor++];
                    const mount = pending.get(id);
                    if (!mount) continue;
                    lastSubmitted = id;
                    mount();
                    count++;
                }
            });
            frame = cursor < queue.length ? requestAnimationFrame(advance) : 0;
        };
        const stop = observeCanvasGestureActive(document, (active) => {
            if (active) {
                cancelAnimationFrame(frame);
                frame = 0;
                previousFrame = 0;
            } else if (!frame && cursor < queue.length) {
                frame = requestAnimationFrame(advance);
            }
        });
        return () => {
            stop();
            cancelAnimationFrame(frame);
        };
    }, [order, paused, pending, levels]);
    return pending;
}
