import { describe, expect, test } from "bun:test";

import { calculateCanvasPreviewTransform, sameCanvasViewport, shouldRebaseCanvasRaster } from "../src/lib/canvas/canvas-leafer-viewport";

describe("calculateCanvasPreviewTransform", () => {
    test("把已栅格视口映射到实时缩放视口", () => {
        expect(calculateCanvasPreviewTransform({ x: 80, y: 25, k: 1.5 }, { x: 100, y: 50, k: 1 })).toEqual({ ratio: 1.5, x: -70, y: -50 });
    });

    test("仅平移时保持单位缩放", () => {
        expect(calculateCanvasPreviewTransform({ x: 135, y: 70, k: 1.25 }, { x: 100, y: 50, k: 1.25 })).toEqual({ ratio: 1, x: 35, y: 20 });
    });
    test("异步换帧前后同一个世界坐标始终对齐最新视口", () => {
        const live = { x: 60, y: -15, k: 1.8 };
        for (const raster of [
            { x: 100, y: 50, k: 1 },
            { x: 80, y: 20, k: 1.4 },
        ]) {
            const { x, y, ratio } = calculateCanvasPreviewTransform(live, raster);
            expect((raster.x + 123 * raster.k) * ratio + x).toBeCloseTo(live.x + 123 * live.k);
            expect((raster.y - 45 * raster.k) * ratio + y).toBeCloseTo(live.y - 45 * live.k);
        }
    });
});

describe("shouldRebaseCanvasRaster", () => {
    const rasterViewport = { x: 100, y: 50, k: 1 };

    test("常规缩放复用当前栅格", () => {
        expect(shouldRebaseCanvasRaster({ x: 90, y: 45, k: 0.85 }, rasterViewport)).toBe(false);
        expect(shouldRebaseCanvasRaster({ x: 80, y: 40, k: 1.25 }, rasterViewport)).toBe(false);
    });

    test("超出缓存阈值时重建栅格基线", () => {
        expect(shouldRebaseCanvasRaster({ x: 90, y: 45, k: 0.849 }, rasterViewport)).toBe(true);
        expect(shouldRebaseCanvasRaster({ x: 80, y: 40, k: 1.251 }, rasterViewport)).toBe(true);
    });
    test("平移露出超过缓冲范围的新区域时才补画，放大且覆盖整个可见区域时继续复用", () => {
        const size = { width: 2000, height: 1000 };
        const initial = { x: 0, y: 0, k: 1 };
        expect(shouldRebaseCanvasRaster({ x: -192, y: 192, k: 1 }, initial, size)).toBe(false);
        expect(shouldRebaseCanvasRaster({ x: 0, y: 193, k: 1 }, initial, size)).toBe(true);
        expect(shouldRebaseCanvasRaster({ x: -193, y: 0, k: 1 }, initial, size)).toBe(true);
        expect(shouldRebaseCanvasRaster({ x: -250, y: -125, k: 1.25 }, initial, size)).toBe(false);
    });
});

test("sameCanvasViewport 比较完整视口", () => {
    expect(sameCanvasViewport({ x: 1, y: 2, k: 1.5 }, { x: 1, y: 2, k: 1.5 })).toBe(true);
    expect(sameCanvasViewport({ x: 1, y: 2, k: 1.5 }, { x: 1, y: 3, k: 1.5 })).toBe(false);
});
