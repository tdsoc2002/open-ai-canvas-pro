import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";

const source = (name: string) => readFileSync(resolve(import.meta.dir, `../src/pages/canvas/${name}`), "utf8");

describe("storyboard prompt panel boundaries", () => {
    test("creation and duplication clear the previous node panel", () => {
        const operations = source("use-canvas-node-operations.ts");
        expect(operations).toContain("if (type === CanvasNodeType.Script) setDialogNodeId(null)");
        expect(operations).toContain("if (source.type === CanvasNodeType.Script) setDialogNodeId(null)");
        expect(operations).toContain("primaryNode.type !== CanvasNodeType.Script ? primaryNode.id : null");
    });

    test("single and batch connection creation clear the previous panel", () => {
        const connections = source("use-canvas-connection-controller.ts");
        expect(connections.match(/if \(nodeType === CanvasNodeType.Script\) setDialogNodeId\(null\)/g)).toHaveLength(2);
    });

    test("focusing a storyboard does not open a panel", () => {
        expect(source("use-canvas-viewport-controller.ts")).toContain("node.type === CanvasNodeType.Drawing || node.type === CanvasNodeType.Script || isBatchChildImage ? null : node.id");
    });

    test("clicking a storyboard opens its prompt in the shared overlay", () => {
        const project = source("project.tsx");
        expect(project).toMatch(/else if \(node.type === CanvasNodeType.Text \|\| node.type === CanvasNodeType.Script\) \{\s*setDialogNodeId\(node.id\)/);
        expect(project).not.toContain("dialogNode.type !== CanvasNodeType.Script");
        expect(project).toContain("<CanvasStoryboardPromptPanel");
        expect(project).toContain("onOpen={() => setScriptEditorNodeId(contentNode.id)}");
        expect(project).toContain("onGenerateScript={(prompt) => void generateScriptRows(panelNode.id, prompt)}");
    });

    test("storyboard generation strips legacy style instructions without sending project style", () => {
        const storyboard = source("use-canvas-storyboard.ts");
        expect(storyboard).toContain("stripProjectStyleExecutionBlocks(prompt)");
        expect(storyboard).not.toContain("projectStyle: storyboardContext.projectStyle");
    });
});
