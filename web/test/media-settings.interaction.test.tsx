import { afterAll, expect, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import snapshot from "./fixtures/nano-banana-2-model-capability.json";
import type { ModelCapabilityConfig } from "../src/lib/model-capabilities";

const dom = new Window({ url: "http://localhost/" });
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    HTMLBodyElement: dom.HTMLBodyElement,
    HTMLHtmlElement: dom.HTMLHtmlElement,
    HTMLTextAreaElement: dom.HTMLTextAreaElement,
    SVGElement: dom.SVGElement,
    Element: dom.Element,
    Node: dom.Node,
    Event: dom.Event,
    CustomEvent: dom.CustomEvent,
    ShadowRoot: dom.ShadowRoot,
    MutationObserver: dom.MutationObserver,
    ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
})) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ImageSettingsPanel } = await import("../src/components/image-settings-panel");
const { VideoSettingsPanel, videoResolutionLabel } = await import("../src/components/video-settings-panel");
const { VideoCapabilityOptions, VideoCapabilityPreview, VideoDurationOptions } = await import("../src/components/video-capability-options");
const { defaultConfig, createModelChannel, encodeChannelModel } = await import("../src/stores/use-config-store");
const { CanvasVideoSettingsPopover } = await import("../src/components/canvas/canvas-video-settings-popover");
const { defaultModelCapabilityConfig } = await import("../src/lib/model-capabilities");
const { projectImageParameters } = await import("../src/lib/image-parameters");
const { canvasThemes } = await import("../src/lib/canvas-theme");
const { mediaSettingIssues } = await import("../src/lib/media-settings");
const { backendProviderConfig } = await import("../src/services/api/generation-task");
const { translate } = await import("../src/i18n");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { CanvasImageUpscaleDialog } = await import("../src/pages/canvas/canvas-image-upscale-dialog");
const { CanvasNodeType } = await import("../src/types/canvas");
const { useUserStore } = await import("../src/stores/use-user-store");

afterAll(() => {
    dom.happyDOM.abort();
    for (const [key, value] of originals) value ? Object.defineProperty(globalThis, key, value) : Reflect.deleteProperty(globalThis, key);
});

test("画布 AI 超分可切换到腾讯并提交两个放大倍数", async () => {
    const upscaleChannel = (id: string, name: string, protocol: string, multiples: number[]) =>
        createModelChannel({
            id,
            scope: "system",
            enabled: true,
            models: [id],
            modelCosts: [
                {
                    model: id,
                    displayName: name,
                    capability: "image",
                    protocol,
                    unitPriceMicrocredits: 0,
                    capabilityConfig: {
                        version: 1,
                        image: {
                            ...defaultModelCapabilityConfig(protocol).image!,
                            processing: "image_upscale",
                            parameters: [{ name: "multiple", label: "放大倍数", type: "number", values: multiples }],
                        },
                    },
                },
            ],
        });
    const config = {
        ...defaultConfig,
        channels: [upscaleChannel("gateway", "源点动力", "tack2ai-image-upscale", [2, 4]), upscaleChannel("tencent", "腾讯云 MPS 图片超分", "tencent-mps-image-upscale", [1.5, 2])],
    };
    const features = useUserStore.getState().features;
    useUserStore.setState({ features: { ...features, creditsEnabled: false } });
    const queryClient = new QueryClient();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const accepted: Array<{ model: string; multiple: number }> = [];
    const { quoteModel } = await import("../src/services/api/logical-models");
    const quoteApi = await import("../src/services/api/logical-models");
    const quote = spyOn(quoteApi, "quoteModel").mockImplementation(async ({ intent }: Parameters<typeof quoteModel>[0]) => {
        const edge = Math.round(100 * Number(intent.options?.multiple));
        return {
            quote: { logicalModelId: "", billingMode: "fixed_request", quantity: 1, amountMicrocredits: 0, estimated: false, imageUpscale: { sourceWidth: 100, sourceHeight: 100, outputWidth: edge, outputHeight: edge, reservedAmountMicrocredits: 0 } },
        };
    });
    const popupsByLabel = new Map<string, HTMLElement>();
    const dropdowns = () => Array.from(document.querySelectorAll<HTMLElement>(".ant-select-dropdown"));
    const openSelect = async (label: string) => {
        const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
        expect(input).not.toBeNull();
        const previousDropdowns = dropdowns();
        await act(async () => {
            input!.focus();
            input!.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "ArrowDown", keyCode: 40, bubbles: true }));
        });
        const popup = dropdowns().find((dropdown) => !previousDropdowns.includes(dropdown)) ?? popupsByLabel.get(label);
        expect(popup).toBeDefined();
        popupsByLabel.set(label, popup!);
        return Array.from(popup!.querySelectorAll<HTMLElement>(".ant-select-item-option"));
    };
    const select = async (options: HTMLElement[], label: string) => {
        const option = options.find((item) => item.textContent?.trim() === label);
        expect(option).toBeDefined();
        await act(async () => option!.click());
    };
    const confirm = async () => {
        const button = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.textContent?.trim() === "开始增强");
        expect(button).toBeDefined();
        await act(async () => void (await Bun.sleep(20)));
        expect(button!.disabled).toBe(false);
        await act(async () => button!.click());
    };
    try {
        await act(async () =>
            root.render(
                <QueryClientProvider client={queryClient}>
                    <CanvasImageUpscaleDialog
                        config={config}
                        node={{ id: "source", type: CanvasNodeType.Image, title: "源图片", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { storageKey: "resource:source" } }}
                        onClose={() => {}}
                        onConfirm={(params) => accepted.push({ model: params.model, multiple: params.multiple })}
                    />
                </QueryClientProvider>,
            ),
        );
        await select(await openSelect("增强模型"), "腾讯云 MPS 图片超分");
        const multiples = Array.from(document.querySelectorAll<HTMLButtonElement>('[aria-label="放大倍数"] button'));
        expect(multiples.map((item) => item.textContent?.trim())).toEqual(["1.5×", "2×"]);
        await select(multiples, "1.5×");
        await confirm();
        await select(multiples, "2×");
        await confirm();
        const tencent = encodeChannelModel("tencent", "tencent");
        expect(accepted).toEqual([
            { model: tencent, multiple: 1.5 },
            { model: tencent, multiple: 2 },
        ]);
    } finally {
        quote.mockRestore();
        await act(async () => root.unmount());
        host.remove();
        queryClient.clear();
        useUserStore.setState({ features });
    }
});

test("视频能力草稿的星标、移除和添加同步到画布预览", async () => {
    let profile = defaultModelCapabilityConfig("dashscope-wan3-video", "wan3.0-video").video!;
    profile.duration = { selection: "enum", values: [5, 10, 15], default: 10 };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const update = (patch: Partial<typeof profile>) => {
        profile = { ...profile, ...patch };
        render();
    };
    const render = () =>
        root.render(
            <>
                <VideoCapabilityOptions profile={profile} disabled={false} update={update} />
                <VideoDurationOptions duration={profile.duration} disabled={false} update={(patch) => update({ duration: { ...profile.duration, ...patch } })} />
                <VideoCapabilityPreview profile={profile} model="wan3.0-video" />
            </>,
        );
    const click = (label: string) =>
        act(async () => {
            const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
            expect(button).not.toBeNull();
            button!.click();
        });
    const selectedPreview = () => Array.from(host.querySelectorAll('aside button[aria-pressed="true"]'), (button) => button.textContent);
    try {
        await act(async () => render());
        await click("设 支持比例 9:16 为默认");
        expect(selectedPreview()).toContain("9:16");
        await click("移除 支持比例 9:16");
        expect(profile.defaultRatio).toBe("adaptive");
        expect(selectedPreview()).toContain("自适应");
        await click("移除 固定时长（秒） 5");
        expect(profile.duration.default).toBe(10);
        await click("设 固定时长（秒） 15 为默认");
        expect(profile.duration.default).toBe(15);
        for (const value of [...profile.resolutions]) await click(`移除 输出分辨率 ${value}`);
        expect(profile.defaultResolution).toBe("");
        expect(host.querySelector("aside")?.textContent).not.toContain("分辨率");
        await click("添加 输出分辨率 720p");
        expect(profile.defaultResolution).toBe("720p");
        expect(selectedPreview()).toContain("720P");
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

for (const protocol of ["grok-image", "agnes-image"] as const) {
    test(`${protocol} 图片面板恢复旧 quality=1k，选中 1K 且不要求用户重置`, async () => {
        const capabilityConfig = defaultModelCapabilityConfig(protocol);
        const channel = createModelChannel({ id: "legacy", scope: "system", interfaceType: protocol, models: ["B"], modelCosts: [{ model: "B", capability: "image", capabilityConfig, unitPriceMicrocredits: 0 }] });
        const config = { ...defaultConfig, channels: [channel], model: "legacy::B", size: "16:9", quality: "1k", imageResolution: "auto", count: "1", transparentBackground: "false", imageParameters: "{}" };
        const host = document.createElement("div");
        document.body.append(host);
        const root = createRoot(host);
        try {
            await act(async () => root.render(<ImageSettingsPanel config={config} theme={canvasThemes.light} onConfigChange={() => {}} bypassPriceGuard />));
            expect(host.querySelector('[role="alert"]')).toBeNull();
            const selected = [...host.querySelectorAll('button[aria-pressed="true"]')].map((button) => button.textContent);
            expect(selected).toContain("1K");
            expect(selected).not.toContain("2K");
            expect(backendProviderConfig(config, "image").imageResolution).toBe("1k");
        } finally {
            await act(async () => root.unmount());
            host.remove();
        }
    });
}

test("真实图片设置面板自动移除旧扩展，保留兼容种子并允许提交", async () => {
    const image = projectImageParameters(defaultModelCapabilityConfig().image!, [
        { name: "size", label: "尺寸", type: "string", values: ["1:1", "16:9"], default: "1:1" },
        { name: "seed", label: "种子", type: "integer", min: 0, max: 100, default: 1 },
    ]);
    const channel = createModelChannel({ id: "image", scope: "system", interfaceType: "openai-image", models: ["B"], modelCosts: [{ model: "B", capability: "image", capabilityConfig: { version: 1, image }, unitPriceMicrocredits: 0 }] });
    let config = {
        ...defaultConfig,
        channels: [channel],
        model: encodeChannelModel("image", "B"),
        size: "16:9",
        quality: "auto",
        imageResolution: "auto",
        count: "1",
        transparentBackground: "false",
        imageParameters: '{"seed":42,"old_style":"film"}',
    };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const render = () =>
        root.render(
            <ImageSettingsPanel
                config={config}
                theme={canvasThemes.dark}
                onConfigChange={(field, value) => {
                    config = { ...config, [field]: value };
                    render();
                }}
            />,
        );
    try {
        await act(async () => render());
        expect(host.querySelector('[role="alert"]')).toBeNull();
        expect(backendProviderConfig(config, "image").imageParameters).toMatchObject({ seed: 42 });
        expect(backendProviderConfig(config, "image").imageParameters).not.toHaveProperty("old_style");
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

test("画布视频规格与声音状态共用设置按钮，声音在弹窗里切换", async () => {
    const withAudio = defaultModelCapabilityConfig();
    withAudio.video!.generateAudio = { supported: true, default: true };
    const silent = defaultModelCapabilityConfig();
    silent.video!.generateAudio = { supported: false, default: false };
    const channel = createModelChannel({
        id: "video-sound",
        scope: "system",
        interfaceType: "newapi-channel-2",
        models: ["with-audio", "silent"],
        modelCosts: [
            { model: "with-audio", capability: "video", capabilityConfig: withAudio, unitPriceMicrocredits: 0 },
            { model: "silent", capability: "video", capabilityConfig: silent, unitPriceMicrocredits: 0 },
        ],
    });
    let config = { ...defaultConfig, channels: [channel], model: encodeChannelModel(channel.id, "with-audio"), videoGenerateAudio: "" };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const render = () =>
        root.render(
            <CanvasVideoSettingsPopover
                config={config}
                onConfigChange={(field, value) => {
                    config = { ...config, [field]: value };
                    render();
                }}
            />,
        );
    const audioLabel = translate("library.tasks.params.audio");
    try {
        await act(async () => render());
        const settingsTrigger = host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
        expect(host.querySelectorAll("button")).toHaveLength(1);
        expect(settingsTrigger.getAttribute("aria-label")).toContain(`${audioLabel} · ${translate("library.tasks.params.enabled")}`);
        const speaker = settingsTrigger.querySelector<HTMLElement>("[data-trigger-status]")!;
        await act(async () => speaker.click());
        expect(settingsTrigger.getAttribute("aria-expanded")).toBe("true");
        expect(config.videoGenerateAudio).toBe("");
        const panelToggle = document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="生成声音"]');
        expect(panelToggle?.getAttribute("aria-checked")).toBe("true");
        expect(document.querySelector('button[role="switch"][aria-label="添加水印"]')).toBeNull();
        await act(async () => panelToggle!.click());
        expect(config.videoGenerateAudio).toBe("false");
        expect(settingsTrigger.getAttribute("aria-label")).toContain(`${audioLabel} · ${translate("library.tasks.params.disabled")}`);

        config = { ...config, model: encodeChannelModel(channel.id, "silent") };
        await act(async () => render());
        expect(settingsTrigger.querySelector("[data-trigger-status]")).toBeNull();
        expect(document.querySelector('button[role="switch"][aria-label="生成声音"]')).toBeNull();
        expect(host.querySelectorAll("button")).toHaveLength(1);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

test("真实视频设置面板自动适配时长与分辨率，不发送不支持的音频", async () => {
    const capabilityConfig = defaultModelCapabilityConfig();
    capabilityConfig.video = {
        ...capabilityConfig.video!,
        duration: { selection: "enum", values: [5, 10], default: 5 },
        ratios: ["16:9", "9:16"],
        defaultRatio: "16:9",
        resolutions: ["4k", "1440p", "1080p", "480p", "720p"],
        defaultResolution: "720p",
        generateAudio: { supported: false, default: false },
        watermark: { supported: false, default: false },
    };
    const channel = createModelChannel({ id: "video", scope: "system", interfaceType: "newapi-channel-2", models: ["B"], modelCosts: [{ model: "B", capability: "video", capabilityConfig, unitPriceMicrocredits: 0 }] });
    let config = { ...defaultConfig, channels: [channel], model: encodeChannelModel("video", "B"), size: "9:16", videoSeconds: "12", vquality: "2K", videoGenerateAudio: "true", videoWatermark: "false" };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const render = () =>
        root.render(
            <VideoSettingsPanel
                config={config}
                theme={canvasThemes.light}
                onConfigChange={(field, value) => {
                    config = { ...config, [field]: value };
                    render();
                }}
            />,
        );
    try {
        await act(async () => render());
        const resolutionButtons = () => [...host.querySelectorAll('[role="group"]')].find((group) => group.firstElementChild?.textContent === "分辨率")!.querySelectorAll("button");
        const resolutionLabels = () => Array.from(resolutionButtons(), (button) => button.textContent);
        expect(resolutionLabels()).toEqual(["480P", "720P", "1080P", "2K", "4K"]);
        expect(host.querySelector('[role="alert"]')).toBeNull();
        expect(mediaSettingIssues(config, "video")).toEqual([]);
        expect(host.querySelector('button[role="switch"][aria-label="生成声音"]')).toBeNull();
        expect(host.querySelector('button[role="switch"][aria-label="添加水印"]')).toBeNull();
        expect(host.textContent).not.toContain("输出");
        expect(backendProviderConfig(config, "video")).toMatchObject({ size: "9:16", videoSeconds: "5", vquality: "720p", videoGenerateAudio: undefined });
        await act(async () => resolutionButtons()[4].click());
        expect(config.vquality).toBe("4k");
        config = { ...config, vquality: "auto" };
        await act(async () => render());
        expect(host.querySelector('[role="alert"]')).toBeNull();
        expect(host.textContent).not.toContain("W");
        expect(host.querySelector('button[aria-pressed="true"]')?.textContent).not.toContain("720");
        expect(videoResolutionLabel("auto")).toBe("自动");
        expect(backendProviderConfig(config, "video").vquality).toBe("auto");
        // Seedance 面板按模型名分流；实际 newapi-channel-2 仍允许 auto 省略。
        const seedanceModel = "seedance-2.0";
        config = { ...config, model: encodeChannelModel("video", seedanceModel), channels: [{ ...channel, models: [seedanceModel], modelCosts: [{ ...channel.modelCosts![0], model: seedanceModel }] }] };
        await act(async () => render());
        expect(resolutionLabels()).toEqual(["480P", "720P", "1080P", "2K", "4K"]);
        const seedanceResolution = [...host.querySelectorAll("button")].find((button) => button.textContent === "720P")!;
        expect(seedanceResolution).toBeDefined();
        expect(seedanceResolution.getAttribute("aria-pressed")).toBe("false");
        expect(backendProviderConfig(config, "video").vquality).toBe("auto");
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
