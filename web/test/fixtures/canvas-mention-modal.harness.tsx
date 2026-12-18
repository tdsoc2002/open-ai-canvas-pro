import { afterAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { CanvasResourceReference } from "../../src/lib/canvas/canvas-resource-references";
import type { Skill } from "../../src/services/api/skills";
import type { CanvasResourceMentionTextareaActions } from "../../src/components/canvas/canvas-resource-mention-textarea";

const dom = new Window({ url: "http://localhost/" });
for (const key of ["window", "document", "navigator", "Element", "Node", "HTMLElement", "HTMLTextAreaElement", "SVGElement", "ShadowRoot", "MutationObserver", "ResizeObserver"] as const) {
    Object.defineProperty(globalThis, key, { configurable: true, value: key === "window" ? dom : dom[key] });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, getComputedStyle: dom.getComputedStyle.bind(dom), requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom) });
const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MentionMenu } = await import("../../src/components/canvas/canvas-mention-menu");
const { CanvasResourceMentionTextarea } = await import("../../src/components/canvas/canvas-resource-mention-textarea");
const { buildToolMentionReference, canvasResourceMentionToken } = await import("../../src/lib/canvas/canvas-resource-references");
const { renderEditableContent, serializeEditableValue, setEditableSelection, getEditableSelection } = await import("../../src/components/canvas/canvas-mention-editable");
const { getNineGridMenuItems } = await import("../../src/components/canvas/canvas-image-toolbar-tools");
const { AgentChatComposer } = await import("../../src/components/canvas/canvas-cloud-agent-composer");
const { agentComposerPlaceholder, DEFAULT_CANVAS_APPEARANCE } = await import("../../src/lib/canvas/agent-appearance");
const { canvasThemes } = await import("../../src/lib/canvas-theme");
const { CanvasNineGridPicker } = await import("../../src/components/canvas/canvas-nine-grid-picker");
const { ConfigProvider } = await import("antd");
afterAll(() => dom.happyDOM.abort());

test("Agent 输入的 / 和中文顿号都能唤起技能并替换为同一个引用标签", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const updates: string[] = [];
    let submitted = 0;
    const skill = { skillId: "shot-breakdown", skillName: "镜头拆解", description: "说明", isAdded: true } as Skill;
    const placeholder = agentComposerPlaceholder(DEFAULT_CANVAS_APPEARANCE, true);
    function Composer() {
        const [prompt, setPrompt] = useState("");
        return (
            <AgentChatComposer
                theme={canvasThemes.light}
                placeholder={placeholder}
                prompt={prompt}
                onPromptChange={(next) => {
                    updates.push(next);
                    setPrompt(next);
                }}
                onSubmit={() => submitted++}
                slashSkills={[skill]}
                includeAssetLibrary={false}
            />
        );
    }
    try {
        await act(async () => root.render(<Composer />));
        const editor = host.querySelector<HTMLElement>('[aria-label="Agent 输入"]')!;
        expect(editor.getAttribute("aria-placeholder")).toContain("/ 或 、 引用技能");
        const type = async (value: string) =>
            act(async () => {
                editor.focus();
                editor.textContent = value;
                editor.dispatchEvent(new dom.InputEvent("input", { bubbles: true }));
            });
        await type("这是中文、镜头");
        expect(host.querySelector("[data-agent-slash-menu]")).toBeNull();
        for (const [index, trigger] of ["/", "、"].entries()) {
            await type(`先试 ${trigger}镜头`);
            expect(host.querySelector("[data-agent-slash-menu]")?.textContent).toContain(skill.skillName);
            await act(async () => {
                if (index === 0) host.querySelector<HTMLButtonElement>("[data-agent-slash-menu] button")!.click();
                else editor.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
            });
            expect(updates.at(-1)).toBe("先试 @[skill:shot-breakdown] ");
            expect(editor.querySelector("[data-mention-token]")?.textContent).toContain(skill.skillName);
            expect(host.querySelector("[data-agent-slash-menu]")).toBeNull();
        }
        expect(submitted).toBe(0);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

test("提示词预设回显当前选项，改选四视图只提交一次并收起菜单", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const selections: Array<[number, string, string]> = [];
    const render = (selectedToolId: number) =>
        root.render(
            <ConfigProvider theme={{ token: { motion: false } }}>
                <CanvasNineGridPicker
                    selectedToolId={selectedToolId}
                    onSelect={(id, label, icon) => {
                        selections.push([id, label, icon]);
                        render(id);
                    }}
                />
            </ConfigProvider>,
        );
    try {
        await act(async () => render(85));
        const trigger = host.querySelector("button")!;
        await act(async () => trigger.click());
        const option = (id: number) => document.querySelector<HTMLElement>(`[role="menuitemradio"][data-preset-id="${id}"]`)!;
        expect(option(85).getAttribute("aria-checked")).toBe("true");
        expect(option(1000089).getAttribute("aria-checked")).toBe("false");
        await act(async () => option(1000089).click());
        expect(selections).toEqual([[1000089, "角色四视图", "ContactRound"]]);
        expect(trigger.getAttribute("aria-expanded")).toBe("false");
        await act(async () => trigger.click());
        expect(option(1000089).getAttribute("aria-checked")).toBe("true");
        expect(option(85).getAttribute("aria-checked")).toBe("false");
        await act(async () => option(85).focus());
        const menu = option(85).closest(".canvas-image-preset-menu")!;
        expect(menu.querySelector(".canvas-image-preset-ratio")!.textContent).toBe("16:9");
        expect(menu.textContent).not.toContain(option(85).getAttribute("aria-description")!);
        await act(async () => option(85).dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
        expect(document.activeElement).toBe(trigger);
        await act(async () => trigger.click());
        await act(async () => trigger.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
        expect(trigger.getAttribute("aria-expanded")).toBe("false");
        expect(selections).toHaveLength(1);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

test("参考栏加号复用引用菜单，取消不写入，选择时插入到光标", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const actions = { current: null as CanvasResourceMentionTextareaActions | null };
    const reference: CanvasResourceReference = { id: "connected", nodeId: "connected", kind: "image", label: "图片1", title: "林间回望", active: true };
    const writes: string[] = [];
    const prompt = "前景远景";
    try {
        await act(async () =>
            root.render(
                <CanvasResourceMentionTextarea
                    value={prompt}
                    references={[reference]}
                    actionsRef={actions}
                    onChange={(next) => {
                        writes.push(next);
                    }}
                />,
            ),
        );
        const editor = host.querySelector<HTMLElement>('[role="textbox"]')!;
        editor.focus();
        setEditableSelection(editor, 2);
        await act(async () => actions.current!.openReferencePicker());
        expect(editor.dataset.editorFocusRestored).toBeUndefined();
        expect(document.querySelector("[data-canvas-resource-mention-menu]")).not.toBeNull();
        await act(async () => editor.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
        expect(document.querySelector("[data-canvas-resource-mention-menu]")).toBeNull();
        expect(writes).toEqual([]);
        await act(async () => actions.current!.openReferencePicker());
        await act(async () => editor.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
        expect(writes).toEqual([`前景 ${canvasResourceMentionToken(reference)} 远景`]);
        expect(document.querySelector("[data-canvas-resource-mention-menu]")).toBeNull();
        const trigger = document.createElement("button");
        host.append(trigger);
        await act(async () => {
            trigger.focus();
            actions.current!.openReferencePicker();
        });
        expect(document.activeElement).toBe(editor);
        expect(editor.dataset.editorFocusRestored).toBe("true");
        await act(async () => trigger.focus());
        expect(editor.dataset.editorFocusRestored).toBeUndefined();
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

test("行首参考图前后都能放置光标，零宽锚点不进入提示词", () => {
    const editor = document.createElement("div");
    const image: CanvasResourceReference = { id: "image", nodeId: "image", kind: "image", label: "图片1", active: true };
    const token = canvasResourceMentionToken(image);
    renderEditableContent(editor, `前缀${token}后缀`, [image]);

    const leadingAnchor = editor.firstChild;
    expect(leadingAnchor?.textContent).toBe("前缀");
    setEditableSelection(editor, 0);
    expect(getEditableSelection(editor)).toEqual({ start: 0, end: 0 });

    renderEditableContent(editor, token, [image]);
    expect(editor.firstChild?.textContent).toBe("\u200B");
    expect(serializeEditableValue(editor)).toBe(token);
    setEditableSelection(editor, 0);
    expect(getEditableSelection(editor)).toEqual({ start: 0, end: 0 });
    setEditableSelection(editor, token.length);
    expect(getEditableSelection(editor)).toEqual({ start: token.length, end: token.length });
});

test("图片引用及其尾随空格可一次退格删除，不重新打开引用菜单", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const image: CanvasResourceReference = { id: "image", nodeId: "image", kind: "image", label: "图片1", title: "参考图片", active: true };
    const token = canvasResourceMentionToken(image);
    const render = (value: string) => root.render(<CanvasResourceMentionTextarea value={value} references={[image]} onChange={render} />);
    try {
        for (const separator of ["", " "]) {
            const prompt = `${token}${separator}s`;
            await act(async () => render(prompt));
            const editor = host.querySelector<HTMLElement>('[role="textbox"]')!;
            await act(async () => {
                editor.focus();
                setEditableSelection(editor, prompt.length);
                editor.dispatchEvent(new dom.KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }));
            });
            expect(document.querySelector("[data-canvas-resource-mention-menu]")).toBeNull();

            const backspace = new dom.KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true });
            await act(async () => {
                setEditableSelection(editor, token.length + separator.length);
                editor.dispatchEvent(backspace);
            });
            await act(async () => {
                editor.dispatchEvent(new dom.KeyboardEvent("keyup", { key: "Backspace", bubbles: true }));
            });
            expect(backspace.defaultPrevented).toBe(true);
            expect(serializeEditableValue(editor)).toBe("s");
            expect(getEditableSelection(editor)).toEqual({ start: 0, end: 0 });
            expect(document.querySelector("[data-canvas-resource-mention-menu]")).toBeNull();
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

test("空提示词包含浏览器换行时，占位提示仍使用首行定位", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const image: CanvasResourceReference = { id: "image", nodeId: "image", kind: "image", label: "图片1", active: true };
    const placeholder = "描述要生成的视频";
    const render = (value: string): void => root.render(<CanvasResourceMentionTextarea value={value} references={[image]} placeholder={placeholder} onChange={render} aria-label="视频提示词" />);
    try {
        await act(async () => render(""));
        const editor = host.querySelector<HTMLElement>('[role="textbox"]')!;
        await act(async () => {
            editor.focus();
            editor.replaceChildren(document.createElement("br"));
            editor.dispatchEvent(new dom.InputEvent("input", { bubbles: true }));
        });
        expect(editor.dataset.placeholder).toBe(placeholder);
        expect(editor.hasAttribute("data-mention-placeholder-at-start")).toBe(true);
        expect(serializeEditableValue(editor).trim()).toBe("");

        await act(async () => {
            editor.textContent = "镜头推近";
            editor.dispatchEvent(new dom.InputEvent("input", { bubbles: true }));
        });
        expect(editor.hasAttribute("data-placeholder")).toBe(false);
        expect(editor.hasAttribute("data-mention-placeholder-at-start")).toBe(false);
        expect(serializeEditableValue(editor)).toBe("镜头推近");
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

for (const inModal of [true, false]) {
    test(`${inModal ? "放大" : "普通"}编辑器在故事板标签后显示占位提示，输入正文后隐藏且不写入内容`, async () => {
        const host = document.createElement("div");
        if (inModal) host.className = "ant-modal";
        document.body.append(host);
        const root = createRoot(host);
        const image: CanvasResourceReference = { id: "image", nodeId: "image", kind: "image", label: "图片1", active: true };
        const writes: string[] = [];
        const presets = getNineGridMenuItems().filter((item) => item.id === "short_storyboard" || item.id === "blocking_storyboard");
        let references: CanvasResourceReference[] = [];
        let placeholder = "描述要生成的图片内容";
        const render = (value: string) =>
            root.render(
                <CanvasResourceMentionTextarea
                    value={value}
                    references={references}
                    placeholder={placeholder}
                    onChange={(next) => {
                        writes.push(next);
                        render(next);
                    }}
                    aria-label="图片提示词"
                />,
            );
        try {
            expect(presets).toHaveLength(2);
            for (const preset of presets) {
                const tool = buildToolMentionReference(preset.toolId, preset.label, "nine_grid", preset.toolIconName);
                references = [image, tool];
                placeholder = preset.placeholder!;
                expect(placeholder).toContain(preset.id === "short_storyboard" ? "4–8" : "4–6");
                const tokens = `${canvasResourceMentionToken(image)} ${canvasResourceMentionToken(tool)} `;
                await act(async () => render(tokens));
                const editor = host.querySelector<HTMLElement>('[role="textbox"]')!;
                expect(editor.dataset.placeholder).toBe(placeholder);
                expect(editor.hasAttribute("data-mention-placeholder-at-start")).toBe(false);
                expect(editor.getAttribute("aria-placeholder")).toBe(placeholder);
                expect(editor.querySelectorAll("[data-mention-token]")).toHaveLength(2);
                expect(serializeEditableValue(editor)).toBe(tokens);
                expect(editor.textContent).not.toContain(placeholder);
                await act(async () => {
                    editor.append(document.createTextNode("女孩推开门"));
                    editor.dispatchEvent(new dom.InputEvent("input", { bubbles: true }));
                });
                expect(editor.hasAttribute("data-placeholder")).toBe(false);
                expect(writes.at(-1)).toBe(`${tokens}女孩推开门`);
                await act(async () => render(tokens));
                expect(editor.dataset.placeholder).toBe(placeholder);
                await act(async () => editor.dispatchEvent(new dom.CompositionEvent("compositionstart", { bubbles: true })));
                expect(editor.hasAttribute("data-placeholder")).toBe(false);
                await act(async () => editor.dispatchEvent(new dom.CompositionEvent("compositionend", { bubbles: true })));
                expect(editor.dataset.placeholder).toBe(placeholder);
            }
            references = [];
            placeholder = "描述要生成的图片内容";
            await act(async () => render(""));
            expect(host.querySelector("textarea")?.placeholder).toBe(placeholder);
            expect(writes.some((value) => value.includes("描述一个 10–15 秒"))).toBe(false);
        } finally {
            await act(async () => root.unmount());
            host.remove();
        }
    });

    test(inModal ? "放大弹窗保留焦点边界、搜索和资产点击" : "普通编辑仍使用 body Portal", async () => {
        const host = document.createElement("div");
        const container = document.createElement("div");
        container.className = inModal ? "ant-modal" : "inline-editor";
        container.style.pointerEvents = "none";
        const anchor = document.createElement("textarea");
        container.append(anchor);
        document.body.append(host, container);
        const root = createRoot(host);
        const reference: CanvasResourceReference = { id: "asset-1", nodeId: "asset-1", kind: "image", label: "图片1", title: "角色参考", active: true };
        const selected: string[] = [];
        let query = "";
        try {
            await act(async () =>
                root.render(
                    <MentionMenu
                        listId="qa-mention-list"
                        anchor={anchor}
                        connectedReferences={[reference]}
                        assetReferences={[]}
                        filteredReferences={[reference]}
                        query=""
                        cursorOffset={0}
                        preferredWidth={320}
                        onQueryChange={(value) => {
                            query = value;
                        }}
                        onClose={() => {}}
                        onSelect={(item) => selected.push(item.id)}
                    />,
                ),
            );
            const menu = document.querySelector<HTMLElement>("[data-canvas-resource-mention-menu]")!;
            expect(menu.parentElement).toBe(inModal ? container : document.body);
            expect(menu.classList.contains("pointer-events-auto")).toBe(true);
            const search = menu.querySelector("input")!;
            expect(search.getAttribute("aria-controls")).toBe("qa-mention-list");
            const option = menu.querySelector<HTMLElement>("[role='listbox'] [role='option']")!;
            search.focus();
            expect(document.activeElement).toBe(search);
            expect(inModal ? container.contains(document.activeElement) : true).toBe(true);
            await act(async () => {
                Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(search, "角色");
                search.dispatchEvent(new dom.Event("input", { bubbles: true }));
            });
            expect(query).toBe("角色");
            await act(async () => search.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })));
            expect(search.getAttribute("aria-activedescendant")).toBe(option.id);
            expect(anchor.getAttribute("aria-activedescendant")).toBe(option.id);
            await act(async () => menu.querySelector<HTMLButtonElement>(".canvas-resource-mention-item")!.dispatchEvent(new dom.PointerEvent("pointerdown", { bubbles: true, cancelable: true })));
            expect(selected).toEqual(["asset-1"]);
        } finally {
            await act(async () => root.unmount());
            container.remove();
            host.remove();
        }
    });
}
