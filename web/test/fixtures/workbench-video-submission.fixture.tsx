import assert from "node:assert/strict";
import { mock } from "bun:test";
import { Window } from "happy-dom";
import type { AiConfig } from "../../src/stores/use-config-store";
import type { ModelQuoteRequest } from "../../src/services/api/logical-models";
const dom = new Window({ url: "http://localhost/" });
for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    SVGElement: dom.SVGElement,
    ShadowRoot: dom.ShadowRoot,
    ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
}))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const storage = { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} };
mock.module("@/lib/localforage-storage", () => ({ localForageStorage: storage, localForageStorageForScope: () => storage }));
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { MemoryRouter } = await import("react-router");
const antd = await import("antd");
const errors: string[] = [];
const notices: React.ReactNode[] = [];
const app = { message: { error: (v: string) => errors.push(v), warning: (v: string) => errors.push(v), success: (content: React.ReactNode) => notices.push(content) }, modal: {} };
mock.module("antd", () => ({ ...antd, App: { useApp: () => app } }));
const stores = await import("../../src/stores/use-config-store");
let config: AiConfig;
mock.module("@/stores/use-config-store", () => ({ ...stores, useEffectiveConfig: () => config }));
const api = await import("../../src/services/api/workbench");
const requests: Parameters<typeof api.createWorkbenchTask>[0][] = [];
mock.module("@/services/api/workbench", () => ({
    ...api,
    listWorkbenchTools: async () => ({ tools: [] }),
    listWorkbenchTasks: async () => [],
    createWorkbenchTask: async (input: Parameters<typeof api.createWorkbenchTask>[0]) => {
        requests.push(input);
        return { id: "workbench-video", status: "queued" };
    },
}));
const quoteApi = await import("../../src/services/api/logical-models");
const quotes: ModelQuoteRequest[] = [];
mock.module("@/services/api/logical-models", () => ({
    ...quoteApi,
    quoteModel: async (input: ModelQuoteRequest) => {
        quotes.push(input);
        return { quote: { amountMicrocredits: 0 } };
    },
}));
const composer = await import("../../src/pages/workbench/workbench-composer");
let submit: undefined | (() => void);
let setPrompt: undefined | ((value: string) => void);
mock.module("../../src/pages/workbench/workbench-composer", () => ({
    ...composer,
    ComposerFooter: (props: { onSubmit(): void }) => {
        submit = props.onSubmit;
        return null;
    },
}));
mock.module("@/components/canvas/canvas-resource-mention-textarea", () => ({
    CanvasResourceMentionTextarea: (props: { onChange(value: string): void }) => {
        setPrompt = props.onChange;
        return null;
    },
}));
const { useCreationPreferencesStore } = await import("../../src/stores/use-creation-preferences-store");
const { useUserStore } = await import("../../src/stores/use-user-store");
const { defaultModelCapabilityConfig } = await import("../../src/lib/model-capabilities");
const { projectImageParameters } = await import("../../src/lib/image-parameters");
const { workbenchParameterSummary } = await import("../../src/pages/workbench/workbench-batches");
const { WorkbenchPage } = await import("../../src/pages/workbench/image-workbench-page");
useUserStore.setState({ features: { ...useUserStore.getState().features, creditsEnabled: true, taskCenterEnabled: true } });
try {
    for (const supportedAudio of [false, true]) {
        const protocol = "newapi-channel-2";
        const capability = defaultModelCapabilityConfig(protocol);
        capability.video!.duration = { selection: "enum", values: [5, 10], default: 5 };
        capability.video!.ratios = ["16:9"];
        capability.video!.defaultRatio = "16:9";
        capability.video!.resolutions = ["1080p", "480p", "720p"];
        capability.video!.defaultResolution = "720p";
        capability.video!.generateAudio = { supported: supportedAudio, default: false };
        capability.video!.watermark = { supported: false, default: false };
        config = {
            ...stores.defaultConfig,
            videoGenerateAudio: "true",
            videoWatermark: "true",
            model: "test::model",
            videoModel: "test::model",
            channels: [
                stores.createModelChannel({
                    id: "test",
                    scope: "system",
                    baseUrl: "/api",
                    apiKey: "fixture-only",
                    models: ["model"],
                    modelCosts: [{ model: "model", capability: "video", protocol, capabilityConfig: capability, billingMode: "fixed_request", unitPriceMicrocredits: 0 }],
                }),
            ],
        };
        useCreationPreferencesStore.setState({ hydrated: true, preferences: { video: { seconds: "30", ratio: "21:9", videoQuality: "2K" } } });
        const host = document.createElement("div");
        document.body.append(host);
        const root = createRoot(host);
        try {
            await act(async () =>
                root.render(
                    <MemoryRouter>
                        <WorkbenchPage kind="video" />
                    </MemoryRouter>,
                ),
            );
            assert.ok(setPrompt);
            assert.ok(submit);
            assert.deepEqual(Array.from(host.querySelectorAll(".wb-field-label"), (element) => element.textContent).slice(0, 3), ["分辨率", "宽高比", "时长"]);
            const resolutionGroup = host.querySelector('[role="radiogroup"][aria-label="分辨率"]');
            assert.ok(resolutionGroup);
            assert.deepEqual(
                Array.from(resolutionGroup.querySelectorAll('[role="radio"]'), (option) => option.textContent),
                ["480p", "720p", "1080p"],
            );
            assert.equal(resolutionGroup.querySelector('[aria-checked="true"]')?.textContent, "720p");
            await act(async () => setPrompt!("测试提示词"));
            await act(async () => submit!());
            const request = requests.pop();
            assert.ok(request, errors.join(";"));
            const expected = { seconds: 5, ratio: "16:9", resolution: "720p" };
            assert.equal(request.parameters.seconds, expected.seconds);
            assert.equal(request.parameters.ratio, expected.ratio);
            assert.equal(request.parameters.resolution, expected.resolution);
            assert.equal(request.parameters.generateAudio, supportedAudio ? true : undefined);
            assert.equal(request.parameters.watermark, undefined);
            const quote = quotes.at(-1)!;
            assert.ok(quote);
            assert.equal(quote.intent.options.videoSeconds, expected.seconds);
            assert.equal(quote.intent.options.size, expected.ratio);
            assert.equal(quote.intent.options.vquality, expected.resolution);
            assert.equal(quote.intent.options.videoGenerateAudio, supportedAudio ? true : undefined);
            // AppProviders 在 RouterProvider 外面显示消息。
            assert.equal(notices.length, 1);
            assert.match(renderToStaticMarkup(notices.pop()), /href="\/tasks">查看创作历史/);
        } finally {
            await act(async () => root.unmount());
            host.remove();
        }
    }
    for (const aspect of [true, false]) {
        const protocol = "tack2ai-image";
        const model = aspect ? "midjourney-niji-8" : "banana-2 async";
        const selected = stores.encodeChannelModel("test", model);
        const capability = defaultModelCapabilityConfig(protocol, model);
        const field = aspect ? { name: "aspectRatio", label: "宽高比", values: ["16:9", "1:1", "9:16"], default: "16:9" } : { name: "imageResolution", label: "分辨率", values: ["1k", "2k", "4k"], default: "1k" };
        capability.image = projectImageParameters(capability.image!, [
            { ...field, type: "string" },
            { name: "count", label: "张数", type: "integer", min: 1, max: 1, default: 1 },
        ]);
        config = {
            ...stores.defaultConfig,
            model: selected,
            imageModel: selected,
            imageParameters: '{"aspectRatio":"1:1","ignored":1}',
            channels: [
                stores.createModelChannel({
                    id: "test",
                    scope: "system",
                    baseUrl: "/api",
                    apiKey: "fixture-only",
                    models: [model],
                    modelCosts: [{ model, capability: "image", protocol, capabilityConfig: capability, billingMode: "fixed_request", unitPriceMicrocredits: 0 }],
                }),
            ],
        };
        useCreationPreferencesStore.setState({ hydrated: true, preferences: {} });
        const host = document.createElement("div");
        document.body.append(host);
        const root = createRoot(host);
        try {
            await act(async () =>
                root.render(
                    <MemoryRouter>
                        <WorkbenchPage kind="image" />
                    </MemoryRouter>,
                ),
            );
            const choices = Array.from(host.querySelectorAll<HTMLButtonElement>(".image-size-picker button"));
            assert.deepEqual(
                choices.map((button) => button.textContent),
                field.values.map((value) => value.toUpperCase()),
            );
            assert.equal(choices[0].getAttribute("aria-pressed"), "true");
            await act(async () => choices[2].click());
            await act(async () => setPrompt!("一只白色陶瓷杯"));
            await act(async () => submit!());
            const request = requests.pop();
            assert.ok(request, errors.join(";"));
            const expected = { [field.name]: field.values[2], count: 1 };
            assert.deepEqual(request.parameters, expected);
            assert.deepEqual(quotes.at(-1)?.intent.options, expected);
            assert.deepEqual(workbenchParameterSummary("image", request.parameters, 1), [field.values[2].toUpperCase(), "1 张"]);
            const saved = useCreationPreferencesStore.getState().preferences.imageByModel?.[selected];
            if (aspect) assert.equal(JSON.parse(saved!.imageParameters!).aspectRatio, "9:16");
            else assert.equal(saved?.imageResolution, "4k");
            const reset = host.querySelector<HTMLButtonElement>('button[aria-label="重置创作面板"]');
            assert.ok(reset);
            await act(async () => reset.click());
            assert.equal(choices[0].getAttribute("aria-pressed"), "true");
        } finally {
            await act(async () => root.unmount());
            host.remove();
        }
    }
    console.log("workbench media submission: passed");
} finally {
    dom.happyDOM.abort();
}
