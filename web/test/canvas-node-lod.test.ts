import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { canvasOverviewMode, resolveCanvasNodeLOD, canvasZoomVideoTarget, canvasVideoNeedsHDPoster } from "../src/lib/canvas/canvas-node-lod";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

describe("canvas video posters", () => {
    const video: CanvasNodeData = { id: "video", title: "video", type: CanvasNodeType.Video, position: { x: 0, y: 0 }, width: 320, height: 180, metadata: { storageKey: "resource:video" } };
    test("upgrades above 400 physical pixels and releases at 320", () => {
        expect(canvasVideoNeedsHDPoster(video, 1.25, 1, false)).toBe(false);
        expect(canvasVideoNeedsHDPoster(video, 1.26, 1, false)).toBe(true);
        expect(canvasVideoNeedsHDPoster(video, 0.6, 2, false)).toBe(false);
        expect(canvasVideoNeedsHDPoster(video, 0.6, 2, true)).toBe(true);
        expect(canvasVideoNeedsHDPoster(video, 0.5, 2, true)).toBe(false);
        expect(canvasVideoNeedsHDPoster({ ...video, width: 110 }, 2, 1, false)).toBe(true);
    });
    test("prioritizes the zoom target, visible selection, then center and excludes unmanaged sources", () => {
        const view = { x: 0, y: 0, k: 1 };
        const size = { width: 1000, height: 500 };
        const center = { ...video, id: "center", position: { x: 400, y: 200 } };
        const nodes = [video, center];
        expect(canvasZoomVideoTarget(nodes, view, size, { x: 100, y: 120 }, center)).toBe(video);
        expect(canvasZoomVideoTarget(nodes, view, size, null, video)).toBe(video);
        expect(canvasZoomVideoTarget(nodes, view, size, null)).toBe(center);
        expect(canvasZoomVideoTarget([video, { ...center, type: CanvasNodeType.Image }], view, size, null)).toBeNull();
        expect(canvasZoomVideoTarget([{ ...video, metadata: { content: "https://example.com/video.mp4" } }], view, size, null)).toBeNull();
        expect(canvasZoomVideoTarget([video], { ...view, x: -500 }, size, null)).toBeNull();
    });
});

describe("canvas overview rendering", () => {
    test("uses hysteresis without retaining full editors at 5%", () => {
        expect(canvasOverviewMode(0.05, false)).toBe(true);
        expect(canvasOverviewMode(0.24, false)).toBe(false);
        expect(canvasOverviewMode(0.24, true)).toBe(true);
        expect(canvasOverviewMode(0.27, true)).toBe(false);
    });
    test("keeps 5000 visible representations without 5000 business editors", () => {
        const levels = Array.from({ length: 5000 }, (_, i) => resolveCanvasNodeLOD(true, true, true, i === 23));
        expect(levels.filter((level) => level === "full")).toHaveLength(1);
        expect(levels.filter((level) => level === "preview")).toHaveLength(4999);
        expect(resolveCanvasNodeLOD(false, true, true, false)).toBe("full");
        expect(resolveCanvasNodeLOD(true, false, false, false)).toBe("shell");
        expect(resolveCanvasNodeLOD(true, false, false, true)).toBe("full");
    });
    test("wires LOD into both node kinds and the memo comparator", () => {
        const world = readFileSync(new URL("../src/pages/canvas/canvas-project-world-layers.tsx", import.meta.url), "utf8");
        const node = readFileSync(new URL("../src/components/canvas/canvas-node.tsx", import.meta.url), "utf8");
        expect(world.match(/renderLOD=\{gestureIds\.has\(node\.id\) \? "preview" : props\.nodeRenderLODById\.get\(node\.id\)/g)).toHaveLength(2);
        expect(node).toContain("previous.renderLOD === next.renderLOD");
        expect(node).not.toContain('|| isSelected || Boolean(dragOffset) ? "full"');
    });
});
