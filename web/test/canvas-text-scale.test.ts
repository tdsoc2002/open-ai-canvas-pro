import { describe, expect, test } from "bun:test";

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { CanvasNodeType } from "@/types/canvas";
import { canvasTextFontSize } from "@/lib/canvas/canvas-text-scale";

describe("canvas text font scaling", () => {
    const { width, height } = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
    test("keeps the configured base size at the default node size", () => {
        expect(canvasTextFontSize(width, height, 14)).toBe(14);
    });

    test("scales proportionally when the node grows in both directions", () => {
        expect(canvasTextFontSize(width * 2, height * 2, 14)).toBeCloseTo(28);
    });

    test("responds when only one dimension changes", () => {
        expect(canvasTextFontSize(width * 2, height, 14)).toBeCloseTo(14 * Math.sqrt(2));
    });

    test("uses metadata font size as the base and clamps extremes", () => {
        expect(canvasTextFontSize(width, height, 20)).toBe(20);
        expect(canvasTextFontSize(1, 1, 2)).toBe(8);
        expect(canvasTextFontSize(10_000, 10_000, 20)).toBe(72);
    });
});
