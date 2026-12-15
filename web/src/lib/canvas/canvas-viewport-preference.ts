import { scopedLocalStorage } from "@/lib/user-scope";
import type { ViewportTransform } from "@/types/canvas";

const viewportKey = (projectId: string) => `yingce:canvas-viewport:v1:${projectId}`;

export function readCanvasViewportPreference(projectId: string): ViewportTransform | undefined {
    try {
        const value = scopedLocalStorage.getItem(viewportKey(projectId));
        if (value === null) return;
        const { x, y, k } = JSON.parse(value);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(k) || k < 0.05 || k > 2) throw new Error("视口参数无效");
        return { x, y, k };
    } catch (error) {
        console.warn("画布视口偏好读取失败，使用项目初始视口", error);
    }
}

export function writeCanvasViewportPreference(projectId: string, { x, y, k }: ViewportTransform) {
    try {
        scopedLocalStorage.setItem(viewportKey(projectId), JSON.stringify({ x, y, k }));
        return true;
    } catch (error) {
        console.warn("画布视口偏好保存失败", error);
        return false;
    }
}

export function removeCanvasViewportPreference(projectId: string) {
    try {
        scopedLocalStorage.removeItem(viewportKey(projectId));
    } catch (error) {
        console.warn("画布视口偏好清理失败", error);
    }
}
