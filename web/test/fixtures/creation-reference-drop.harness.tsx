import { afterAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { ComponentProps } from "react";
import type { CreationConversation, CreationMessage } from "../../src/pages/create/creation-types";

const dom = new Window({ url: "http://localhost/create" });
for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    localStorage: dom.localStorage,
    sessionStorage: dom.sessionStorage,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
    HTMLTextAreaElement: dom.HTMLTextAreaElement,
    SVGElement: dom.SVGElement,
    Element: dom.Element,
    Node: dom.Node,
    Event: dom.Event,
    MutationObserver: dom.MutationObserver,
    ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
}))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { CreationComposer, CreationMessageView } = await import("../../src/pages/create/creation-workspace");
const { useCreationContext } = await import("../../src/pages/create/use-creation-context");
const { creationHistoryIndex } = await import("../../src/pages/create/creation-context");
const { defaultConfig } = await import("../../src/stores/use-config-store");
const { defaultModelCapabilityConfig } = await import("../../src/lib/model-capabilities");
const { CREATION_IMAGE_DRAG_TYPE } = await import("../../src/pages/create/creation-reference-drop");
const { buildCreationMentionReferences } = await import("../../src/pages/create/creation-references");
const { canvasResourceMentionToken } = await import("../../src/lib/canvas/canvas-resource-references");
const { setEditableSelection } = await import("../../src/components/canvas/canvas-mention-editable");
afterAll(() => dom.happyDOM.abort());

const imageResult: CreationMessage = {
    id: "result",
    role: "assistant",
    mode: "image",
    status: "done",
    content: "已生成",
    createdAt: "2026-01-01T00:00:00Z",
    resultStorageKeys: ["image:a", "image:b"],
    resultUrls: ["/a.png", "/b.png"],
};

test("图片地址更新保留节点，第二张图的快捷操作只引用第二张", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const actions: string[] = [];
    const noop = () => {};
    const render = (item: CreationMessage) =>
        act(async () =>
            root.render(
                <CreationMessageView
                    item={item}
                    shotNumber={0}
                    historyEntries={creationHistoryIndex([item], []).byMessage.get(item.id)}
                    onUseResult={(entry, action) => actions.push(action + ":" + entry.attachment?.storageKey)}
                    onRetryFailure={noop}
                    onRefreshResult={noop}
                    onRecoverMedia={noop}
                    onCreateVariant={noop}
                    onEditUserMessage={noop}
                    onContinueCanvas={noop}
                    openingCanvas={false}
                />,
            ),
        );
    try {
        await render(imageResult);
        const images = host.querySelectorAll(".creation-image-result img");
        expect(images).toHaveLength(2);
        const second = images[1];
        await render({ ...imageResult, resultUrls: ["/a.png", "/b-new.png"] });
        expect(host.querySelectorAll(".creation-image-result img")[1]).toBe(second);
        expect(second.getAttribute("src")).toBe("/b-new.png");
        const group = host.querySelector('[aria-label="历史图片2"]')!;
        for (const button of group.querySelectorAll("button")) await act(async () => button.click());
        expect(actions).toEqual(["quote:image:b", "continue:image:b", "pin:image:b"]);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

test("固定参考可单轮移除，独立生成只保留手动引用，切换会话清空解析与草稿", async () => {
    const root = createRoot(document.createElement("div"));
    const conversation: CreationConversation = { id: "one", title: "角色", updatedAt: imageResult.createdAt, messages: [{ ...imageResult, pinnedResults: [1] }] };
    let state!: ReturnType<typeof useCreationContext>;
    function Probe({ source, prompt }: { source: CreationConversation; prompt: string }) {
        state = useCreationContext(source, "scope", [], "image", prompt);
        return null;
    }
    const render = (prompt: string, source = conversation) => act(async () => root.render(<Probe source={source} prompt={prompt} />));
    const keys = () => state.attachments.map((item) => item.storageKey);
    try {
        await render("继续");
        expect(keys()).toEqual(["image:b"]);
        await act(async () => state.exclude(state.pinnedIds));
        expect(keys()).toEqual([]);
        await act(async () => state.resetTurn());
        expect(keys()).toEqual(["image:b"]);
        await act(async () => state.setIndependent(true));
        expect(keys()).toEqual([]);
        expect(state.needsContext).toBe(false);
        await render("@[attachment:history:result:0] 换背景");
        expect(keys()).toEqual(["image:a"]);
        await render("@历史图片1 的人物拿着 @历史图片2 的道具");
        expect(keys()).toEqual(["image:a", "image:b"]);
        await render("@[attachment:history:result:0] 和 @[attachment:history:result:1] 再看 @历史图片1");
        expect(keys()).toEqual(["image:a", "image:b"]);
        await act(async () => state.setAttachments([...state.attachments].reverse()));
        await render("@历史图片1 和 @历史图片2 调整构图");
        expect(keys()).toEqual(["image:b", "image:a"]);
        const next = { ...conversation, id: "two", messages: [imageResult] };
        await render("给她换件衣服", next);
        expect(state.needsContext).toBe(true);
        await act(async () => state.setPlan({ note: "沿用角色", ids: ["history:result:1"] }));
        expect(state.needsContext).toBe(false);
        expect(keys()).toEqual(["image:b"]);
        await act(async () => state.exclude(["history:result:1"]));
        expect(keys()).toEqual([]);
        expect(state.needsContext).toBe(false);
        await render("新主题", { ...next, id: "three", messages: [] });
        expect(state.plan).toBeNull();
        expect(keys()).toEqual([]);
        expect(state.needsContext).toBe(false);
    } finally {
        await act(async () => root.unmount());
    }
});

test("文件与生成图片拖到编辑区均追加；标签替换只消费一次；忙碌时不接收", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const drops: unknown[] = [],
        replacements: unknown[] = [];
    const noop = () => {};
    const capability = defaultModelCapabilityConfig();
    const props: ComponentProps<typeof CreationComposer> = {
        variant: "thread",
        independent: false,
        onToggleContext: noop,
        needsContext: false,
        planning: false,
        contextPlan: null,
        onContextNote: noop,
        pinnedIds: [],
        referenceUploadBusy: false,
        onUploadReferences: noop,
        mode: "image",
        prompt: "",
        setPrompt: noop,
        busy: false,
        generationActive: false,
        referenceReplacementBusy: false,
        referenceDropBusy: false,
        onReferenceDrop: (drop) => drops.push(drop),
        attachments: [],
        maxReferences: 3,
        references: [],
        onRemoveAttachment: noop,
        onClearAttachments: noop,
        onClearComposer: noop,
        onReorderAttachments: noop,
        onReplaceAttachment: noop,
        onReplaceReferenceFiles: (...args) => replacements.push(args),
        onOpenLibrary: noop,
        onModeChange: noop,
        model: "",
        modelRequirements: {},
        videoProfile: capability.video!,
        imageProfile: capability.image!,
        config: defaultConfig,
        onModelChange: noop,
        ratio: "1:1",
        setRatio: noop,
        seconds: "5",
        setSeconds: noop,
        quality: "auto",
        setQuality: noop,
        imageResolution: "auto",
        setImageResolution: noop,
        setImageParameters: noop,
        setTransparentBackground: noop,
        videoQuality: "720",
        setVideoQuality: noop,
        count: "1",
        setCount: noop,
        textStreaming: true,
        setTextStreaming: noop,
        textThinkingLevels: [],
        textThinkingLevel: "",
        textThinkingRequest: "auto",
        setTextThinkingLevel: noop,
        promptOptimizerProvider: null,
        composerFocusRef: { current: null },
        onPromptFocus: noop,
        onSubmit: noop,
    };
    const fire = async (target: Element, type: string, transfer: unknown) => {
        const event = new dom.Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: transfer });
        await act(async () => target.dispatchEvent(event as unknown as Event));
        return event.defaultPrevented;
    };
    const file = new File(["png"], "reference.png", { type: "image/png" });
    const transfer = { types: ["Files"], files: [file], items: [{ kind: "file", type: "image/png", getAsFile: () => file }], getData: () => "", dropEffect: "none" };
    const render = (overrides: Partial<typeof props> = {}) =>
        act(async () =>
            root.render(
                <QueryClientProvider client={queryClient}>
                    <CreationComposer {...props} {...overrides} />
                </QueryClientProvider>,
            ),
        );
    try {
        await render();
        const editor = host.querySelector("textarea, [contenteditable]")!;
        expect(await fire(editor, "dragover", transfer)).toBe(true);
        expect(host.textContent).toContain("松开添加参考图");
        expect(await fire(editor, "drop", transfer)).toBe(true);
        expect(drops).toEqual([{ kind: "files", files: [file] }]);
        await fire(editor, "drop", { types: [CREATION_IMAGE_DRAG_TYPE], files: [], items: [], getData: () => JSON.stringify({ messageId: "done", resultKey: "resource:image" }) });
        expect(drops[1]).toEqual({ kind: "result", image: { messageId: "done", resultKey: "resource:image" } });
        const attachment = { id: "image", name: "old.png", type: "image/png", dataUrl: "/old.png", previewUrl: "/old.png" };
        const references = buildCreationMentionReferences([], [attachment]);
        await render({ attachments: [attachment], references, prompt: canvasResourceMentionToken(references[0]) });
        const chip = host.querySelector("[data-mention-reference-id]")!;
        expect(chip).not.toBeNull();
        await fire(chip, "drop", transfer);
        expect(replacements).toHaveLength(1);
        expect(drops).toHaveLength(2);
        await render({ referenceDropBusy: true });
        await fire(host.querySelector(".creation-chat-composer")!, "drop", transfer);
        expect(drops).toHaveLength(2);
        const history = creationHistoryIndex([imageResult], []).entries.map((entry) => ({ ...entry.reference, mentionGroup: "本次对话" }));
        const changes: string[] = [];
        let submissions = 0;
        await render({
            references: history,
            setPrompt: (text) => {
                changes.push(text);
            },
            onSubmit: () => submissions++,
        });
        const rich = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
        await act(async () => {
            rich.focus();
            rich.textContent = "@";
            setEditableSelection(rich, 1);
            rich.dispatchEvent(new dom.InputEvent("input", { bubbles: true }));
        });
        const menu = document.querySelector("[data-canvas-resource-mention-menu]")!;
        expect(menu.textContent).toContain("本次对话");
        const option = Array.from(menu.querySelectorAll('[role="option"]')).find((item) => item.textContent?.includes("历史图片2"))!;
        await act(async () => {
            option.dispatchEvent(new dom.PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
        });
        expect(changes.at(-1)).toBe("@[attachment:history:result:1] ");
        expect(submissions).toBe(0);
        await render({ prompt: "换背景", needsContext: true, onSubmit: () => submissions++ });
        expect(host.textContent).not.toContain("解析上下文");
        const send = host.querySelector<HTMLButtonElement>('[data-slot="submit-button"]')!;
        await act(async () => send.click());
        expect(submissions).toBe(1);
        await render({ prompt: "换背景", needsContext: true, busy: true, planning: true, onSubmit: () => submissions++ });
        expect(host.textContent).toContain("正在关联上下文");
        const loading = host.querySelector<HTMLButtonElement>('[data-slot="submit-button"]')!;
        expect(loading.disabled).toBe(true);
        await act(async () => loading.click());
        expect(submissions).toBe(1);
        await render({ prompt: "换背景", contextPlan: { ids: [], note: "保留角色" } });
        expect(host.querySelector<HTMLTextAreaElement>('[aria-label="本次沿用的设定"]')?.value).toBe("保留角色");
        expect(host.textContent).not.toContain("解析上下文");
        expect(host.querySelector('[data-slot="submit-button"]')).not.toBeNull();
    } finally {
        await act(async () => root.unmount());
        queryClient.clear();
        host.remove();
    }
});
