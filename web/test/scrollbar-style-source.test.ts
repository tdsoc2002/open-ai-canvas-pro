import { expect, test } from "bun:test";
import { moduleGroupSource } from "./helpers/module-group-source";

test("普通滚动区域从全局入口共享滑块配色", async () => {
    const [application, globals, shared, modelPicker, creationWorkspace] = await Promise.all([
        Bun.file(new URL("../src/application.tsx", import.meta.url)).text(),
        Bun.file(new URL("../src/styles/globals.css", import.meta.url)).text(),
        Bun.file(new URL("../src/styles/shared/scrollbars.css", import.meta.url)).text(),
        Bun.file(new URL("../src/styles/shared/model-picker.css", import.meta.url)).text(),
        Promise.resolve(moduleGroupSource("pages/create/creation-workspace.tsx")),
    ]);

    expect(application).toContain('import "./styles/shared/scrollbars.css";');
    expect(shared).toContain("scrollbar-color: var(--scrollbar-thumb-current) transparent;");
    expect(shared).toContain("--scrollbar-thumb-current: var(--scrollbar-thumb-hover);");
    expect(globals).not.toContain("scrollbar-color:");
    expect(modelPicker).not.toContain("scrollbar-color:");
    expect(creationWorkspace).not.toContain("creation-scrollbars.css");
    expect(globals).not.toContain(".hide-scrollbar {");
    expect(globals).not.toContain(".thin-scrollbar {");
    expect(globals).not.toContain(".storyboard-scrollbar {");
    expect(globals).not.toContain(".director-scroll {");
    expect(globals).not.toContain(".editor-slider {");

    expect(shared).toContain(".hide-scrollbar {");
    expect(shared).toContain(".thin-scrollbar {");
    expect(shared).toContain(".storyboard-scrollbar {");
});
