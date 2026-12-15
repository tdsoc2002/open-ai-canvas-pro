import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { canvasFocusNeedsOriginal, canvasImageVariant, canvasOverviewMode, canvasZoomMediaTarget, planCanvasNodeMount, resolveCanvasNodeLOD } from "../src/lib/canvas/canvas-node-lod";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

const view = { left: 0, top: 0, right: 1000, bottom: 800 };
const enter = { left: -192, top: -192, right: 1192, bottom: 992 };
function image(id: string, x: number, y: number): CanvasNodeData {
    return { id, title: id, type: CanvasNodeType.Image, position: { x, y }, width: 80, height: 60, metadata: { storageKey: `resource:${id}` } };
}

describe("canvas overview rendering", () => {
    test("requests originals only for the zoom target and layer editing", () => {
        expect(canvasImageVariant("preview", false, true)).toBe("thumbnail");
        expect(canvasImageVariant("full", false, false)).toBe("thumbnail");
        expect(canvasImageVariant("preview", true, false)).toBe("original");
        expect(canvasImageVariant("full", true, false)).toBe("original");
        expect(canvasImageVariant("full", false, true)).toBe("original");
    });
    test("uses physical pixels, a lower release threshold and a maximum zoom override", () => {
        const node = { ...image("target", 0, 0), width: 180, height: 320 };
        expect(canvasFocusNeedsOriginal(node, 1.6, 1, false)).toBe(false);
        expect(canvasFocusNeedsOriginal(node, 1.61, 1, false)).toBe(true);
        expect(canvasFocusNeedsOriginal(node, 1, 2, false)).toBe(true);
        expect(canvasFocusNeedsOriginal(node, 0.75, 2, false)).toBe(false);
        expect(canvasFocusNeedsOriginal(node, 0.75, 2, true)).toBe(true);
        expect(canvasFocusNeedsOriginal(node, 0.6, 2, true)).toBe(false);
        expect(canvasFocusNeedsOriginal(image("tiny", 0, 0), 2, 1, false)).toBe(true);
    });
    test("uses the poster edge and a lower release threshold for managed videos", () => {
        const video = { ...image("poster", 0, 0), width: 320, type: CanvasNodeType.Video };
        expect(canvasFocusNeedsOriginal(video, 1.25, 1, false)).toBe(false);
        expect(canvasFocusNeedsOriginal(video, 1.26, 1, false)).toBe(true);
        expect(canvasFocusNeedsOriginal(video, 0.6, 2, false)).toBe(false);
        expect(canvasFocusNeedsOriginal(video, 0.6, 2, true)).toBe(true);
        expect(canvasFocusNeedsOriginal(video, 0.5, 2, true)).toBe(false);
    });
    test("uses the pointer hit, or a visible selection then center for toolbar zoom", () => {
        const center = image("center", 300, 150);
        const corner = image("corner", 60, 40);
        const outside = image("outside", -300, 50);
        const nodes = [center, corner, outside];
        const viewport = { x: -100, y: -50, k: 2 };
        const size = { width: 1000, height: 500 };
        const point = { x: 30, y: 50 };
        expect(canvasZoomMediaTarget(nodes, viewport, size, point, center)).toBe(corner);
        expect(canvasZoomMediaTarget(nodes, viewport, size, null, corner)).toBe(corner);
        expect(canvasZoomMediaTarget(nodes, viewport, size, null, outside)).toBe(center);
        expect(canvasZoomMediaTarget(nodes, viewport, size, { x: 400, y: 20 }, corner)).toBe(corner);
        expect(canvasZoomMediaTarget(nodes, viewport, size, { x: 400, y: 20 })).toBe(center);
        const video = { ...corner, id: "cover", type: CanvasNodeType.Video };
        nodes.push(video);
        expect(canvasZoomMediaTarget(nodes, viewport, size, point)).toBe(video);
        expect(canvasZoomMediaTarget(nodes, viewport, size, point, corner)).toBe(corner);
        nodes.push({ ...video, id: "external", metadata: { content: "https://example.com/video.mp4" } });
        expect(canvasZoomMediaTarget(nodes, viewport, size, point)).toBe(center);
    });
    test("chooses the largest visible image when the center is empty, excluding offscreen and empty nodes", () => {
        const viewport = { x: 0, y: 0, k: 2 };
        const size = { width: 1200, height: 800 };
        const large = { ...image("large", 0, 0), width: 260, height: 210 };
        const sliver = { ...image("sliver", 590, 0), width: 560, height: 315 };
        const empty = { ...large, id: "empty", width: 290, metadata: {} };
        const outside = image("outside", 700, 0);
        expect(canvasZoomMediaTarget([large, sliver, empty, outside], viewport, size, null)).toBe(large);
        expect(canvasZoomMediaTarget([empty, outside], viewport, size, null)).toBeNull();
    });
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
    test("prioritizes visible content before overscan without dropping or reordering dense nodes", () => {
        const grid = Array.from({ length: 100 }, (_, i) => image(String(i), (i % 10) * 100, Math.floor(i / 10) * 80));
        const nodes = [image("retain", -300, 400), image("entry", -120, 400), ...grid];
        const originalOrder = nodes.map((node) => node.id);
        const plan = planCanvasNodeMount(nodes, { view, enter }, 1, false, null);
        expect(plan.immediateRenderNodeIds.size).toBe(24);
        expect(plan.immediateRenderNodeIds.has("55")).toBe(true);
        expect(plan.renderNodeOrder.slice(-2)).toEqual(["entry", "retain"]);
        expect(new Set([...plan.immediateRenderNodeIds, ...plan.renderNodeOrder])).toEqual(new Set(originalOrder));
        expect(nodes.map((node) => node.id)).toEqual(originalOrder);
        expect([...plan.nodeRenderLODById.values()].filter((lod) => lod === "full")).toHaveLength(48);
        expect(plan.nodeRenderLODById.get("0")).toBe("preview");
        expect(plan.nodeRenderLODById.get("retain")).toBe("shell");
    });
    test("keeps focus, large images and task errors interactive outside the media budget", () => {
        const grid = Array.from({ length: 80 }, (_, i) => image(String(i), 450, 370));
        const error = image("error", 0, 0);
        error.metadata = { ...error.metadata, status: "error" };
        const large = { ...image("large", 930, 700), width: 840 };
        const nodes = [...grid, image("active", 0, 0), error, large];
        const plan = planCanvasNodeMount(nodes, { view, enter }, 1, false, "active");
        expect(plan.immediateRenderNodeIds.has("active")).toBe(true);
        for (const id of ["active", "large", "error"]) expect(plan.nodeRenderLODById.get(id)).toBe("full");
        const overview = planCanvasNodeMount(nodes, { view, enter }, 0.1, true, "active");
        expect(overview.nodeRenderLODById.get("active")).toBe("full");
        expect(overview.nodeRenderLODById.get("large")).toBe("preview");
    });
    test("wires LOD into both node kinds and the memo comparator", () => {
        const world = readFileSync(new URL("../src/pages/canvas/canvas-project-world-layers.tsx", import.meta.url), "utf8");
        const node = readFileSync(new URL("../src/components/canvas/canvas-node.tsx", import.meta.url), "utf8");
        expect(world.match(/renderLOD=\{gestureIds\.has\(node\.id\) \? "preview" : props\.nodeRenderLODById\.get\(node\.id\)/g)).toHaveLength(2);
        expect(node).toContain("previous.renderLOD === next.renderLOD");
        expect(node).not.toContain('|| isSelected || Boolean(dragOffset) ? "full"');
    });
});
