import { afterAll, expect, test } from "bun:test";
import { Window } from "happy-dom";

const dom = new Window({ url: "http://localhost/" });
for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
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
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ApprovalCard } = await import("../../src/components/canvas/canvas-cloud-agent-panel-parts");
const { canvasThemes } = await import("../../src/lib/canvas-theme");
const { defaultImageCapabilityConfig } = await import("../../src/lib/model-capabilities");
const { imagePresetForRatio, imageSizeConfigWithPresets } = await import("../../src/lib/image-size-presets");
const { imageParameterRequest, projectImageParameters } = await import("../../src/lib/image-parameters");
const { createModelChannel, defaultConfig, normalizeConfigSnapshot, useConfigStore } = await import("../../src/stores/use-config-store");
const { useUserStore } = await import("../../src/stores/use-user-store");
type AgentMediaSettings = import("../../src/services/api/agent").AgentMediaSettings;

const ratios = ["1:1", "4:3", "3:4", "16:9", "9:16", "21:9"];
const tiers = ["1k", "2k", "4k"];
const presets = tiers.flatMap((tier) => ratios.map((ratio) => imagePresetForRatio(tier, ratio)));
const parameters = [
    { name: "size", label: "尺寸", type: "string" as const, encoding: "pixels" as const, values: presets.map((preset) => preset.size), default: "1024x1024" },
    { name: "imageResolution", label: "分辨率", type: "string" as const, values: tiers, default: "1k" },
    { name: "quality", label: "图片质量", type: "string" as const, values: ["auto", "low", "medium", "high"], default: "auto" },
    { name: "seed", label: "种子", type: "integer" as const, values: [1, 42], default: 1 },
    { name: "count", label: "张数", type: "integer" as const, min: 1, max: 1, default: 1 },
    { name: "transparentBackground", label: "透明背景", type: "boolean" as const, default: false },
];
let profile = projectImageParameters(defaultImageCapabilityConfig("openai-image", "gpt-image-2"), parameters);
profile = { ...profile, size: imageSizeConfigWithPresets(profile, presets) };
const models = ["gpt-image-2", "gpt-image-2.5", "limited-image"];
const limitedProfile = projectImageParameters(
    profile,
    parameters.filter((field) => field.name !== "count" && field.name !== "transparentBackground"),
);
limitedProfile.size = profile.size;
const channel = createModelChannel({
    id: "image-system",
    scope: "system",
    interfaceType: "openai-image",
    models,
    modelCosts: models.map((model) => ({
        model,
        channelModelId: `image-system-${model}`,
        displayName: model === "limited-image" ? "limited-image" : "Image",
        channelLabel: model,
        capability: "image",
        protocol: "openai-image",
        capabilityConfig: { version: 1, image: model === "limited-image" ? limitedProfile : profile },
        billingMode: "fixed_request",
        unitPriceMicrocredits: 10_000_000,
    })),
});
const config = normalizeConfigSnapshot({ config: { ...defaultConfig, channels: [channel] } }).config;
useUserStore.setState({ user: { id: "approval-member", username: "member", displayName: "测试会员", role: "user", status: "active" }, hydrated: true });
useConfigStore.setState({ config });
afterAll(() => dom.happyDOM.abort());

for (const toolName of ["generate_media", "generate_media_batch"])
    test(`真实图片审批卡片 ${toolName} 可切换模型与规格，提交值与界面一致`, async () => {
        const host = document.createElement("div");
        document.body.append(host);
        const root = createRoot(host);
        let submitted: AgentMediaSettings | undefined;
        const transparentBackground = toolName === "generate_media_batch";
        const initial = {
            channelId: channel.id,
            channelModelKey: "gpt-image-2",
            size: "1024x1024",
            imageResolution: "1k",
            quality: "auto",
            imageParameters: JSON.stringify({ seed: 42, size: "1024x1024", imageResolution: "1k", quality: "auto", count: 1, transparentBackground }),
            prompt: "测试图片",
            referenceNodeIds: [],
        };
        const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === label || item.querySelector(":scope > span:not([aria-hidden])")?.textContent === label)!;
        const press = async (label: string) => {
            expect(button(label), label).toBeDefined();
            await act(async () => button(label).click());
        };
        const selected = (label: string) => {
            expect(button(label), [...host.querySelectorAll("button")].map((item) => item.textContent).join(", ")).toBeDefined();
            expect(button(label).getAttribute("aria-pressed"), label).toBe("true");
        };
        const submit = async (size: string, resolution: string, quality: string) => {
            await press("同意执行");
            expect(submitted).toMatchObject({ channelId: channel.id, channelModelKey: "gpt-image-2", size, imageResolution: resolution, quality });
            expect(JSON.parse(submitted!.imageParameters!)).toEqual({ seed: 42, count: 1, transparentBackground });
            expect(imageParameterRequest(profile, submitted!, true)).toEqual({ size, imageResolution: resolution, quality, seed: 42, count: 1, transparentBackground });
        };
        const render = (submitting = false) =>
            root.render(
                <ApprovalCard
                    approval={{ approvalId: "image-approval", detail: { toolName, arguments: { ...initial, mode: "image", ...(toolName === "generate_media_batch" ? { items: [{ nodeId: "batch-row" }] } : {}) } }, reason: "" }}
                    theme={canvasThemes.dark}
                    submitting={submitting}
                    onReasonChange={() => {}}
                    onApprove={(settings) => {
                        submitted = settings;
                    }}
                    onReject={() => {}}
                />,
            );
        try {
            await act(async () => render());
            selected("1:1");
            expect(button("1:1").querySelector("small")?.textContent).toBe("1024×1024");
            selected("1K");
            await press("16:9");
            selected("16:9");
            expect(host.querySelector("output")?.textContent).toContain("16:9");
            await submit(imagePresetForRatio("1k", "16:9").size, "1k", "auto");
            await press("2K");
            selected("2K");
            selected("16:9");
            await submit(imagePresetForRatio("2k", "16:9").size, "2k", "auto");
            await press("高");
            selected("高");
            selected("16:9");
            await submit(imagePresetForRatio("2k", "16:9").size, "2k", "high");
            await press("9:16");
            selected("9:16");
            await press("4K");
            selected("4K");
            selected("9:16");
            await submit(imagePresetForRatio("4k", "9:16").size, "4k", "high");
            await press("1");
            expect(button("1").getAttribute("aria-pressed")).toBe("true");
            await press("42");
            await submit(imagePresetForRatio("4k", "9:16").size, "4k", "high");
            await act(async () => host.querySelector<HTMLButtonElement>("button.canvas-composer-model-picker")!.click());
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 30));
            });
            const alternative = [...document.querySelectorAll<HTMLButtonElement>("button[data-model-picker-item]")].find((item) => item.textContent?.includes("gpt-image-2.5"));
            expect(alternative).toBeDefined();
            await act(async () => alternative!.click());
            await press("同意执行");
            expect(submitted).toMatchObject({ channelId: channel.id, channelModelKey: "gpt-image-2.5", size: imagePresetForRatio("4k", "9:16").size, imageResolution: "4k", quality: "high" });
            expect(JSON.parse(submitted!.imageParameters!)).toEqual({ seed: 42, count: 1, transparentBackground });
            expect(imageParameterRequest(profile, submitted!, true)).toMatchObject({ seed: 42, count: 1, transparentBackground });
            const picker = host.querySelector<HTMLButtonElement>("button.canvas-composer-model-picker")!;
            if (picker.getAttribute("aria-expanded") !== "true") await act(async () => picker.click());
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 30));
            });
            const limitedGroup = [...document.querySelectorAll<HTMLButtonElement>("button.canvas-model-picker-brand")].find((item) => item.textContent?.includes("limited-image"));
            expect(limitedGroup).toBeDefined();
            await act(async () => limitedGroup!.click());
            const limited = [...document.querySelectorAll<HTMLButtonElement>("button.canvas-model-picker-option")].find((item) => item.textContent?.includes("limited-image"));
            expect(limited).toBeDefined();
            await act(async () => limited!.click());
            await press("同意执行");
            expect(submitted?.channelModelKey).toBe("limited-image");
            expect(JSON.parse(submitted!.imageParameters!)).toEqual({ seed: 42 });
            expect(imageParameterRequest(limitedProfile, submitted!, true)).toEqual({ size: imagePresetForRatio("4k", "9:16").size, imageResolution: "4k", quality: "high", seed: 42 });
            submitted = undefined;
            await act(async () => render(true));
            expect(host.querySelector("fieldset")?.disabled).toBe(true);
            await press("1:1");
            selected("9:16");
            await press("正在提交");
            expect(submitted).toBeUndefined();
        } finally {
            await act(async () => root.unmount());
            host.remove();
        }
    });

for (const toolName of ["generate_media", "generate_media_batch"])
    test(`图片审批 ${toolName} 的独立宽高比和分辨率与实际提交一致`, async () => {
        const ratio = { name: "aspectRatio", label: "宽高比", type: "string" as const, binding: "providerOptions.tack2ai-image.aspectRatio", values: ["1:1", "9:16", "16:9"] };
        const resolution = { name: "imageResolution", label: "分辨率档位", type: "string" as const, binding: "resolution", values: ["1K", "4K"] };
        const count = { name: "count", label: "张数", type: "integer" as const, min: 1, max: 1, default: 1 };
        const variants = [
            { model: "both", fields: [ratio, resolution] },
            { model: "tier-only", fields: [resolution] },
            { model: "ratio-only", fields: [{ ...ratio, default: "1:1" }] },
        ];
        const td = createModelChannel({
            id: "td-system",
            scope: "system",
            interfaceType: "tack2ai-image",
            models: variants.map(({ model }) => model),
            modelCosts: variants.map(({ model, fields }) => ({
                model,
                channelModelId: `td-${model}`,
                displayName: model,
                channelLabel: model,
                capability: "image",
                protocol: "tack2ai-image",
                capabilityConfig: { version: 1, image: projectImageParameters(defaultImageCapabilityConfig("tack2ai-image", model), [...fields, count]) },
                billingMode: "fixed_request",
                unitPriceMicrocredits: 10_000_000,
            })),
        });
        useConfigStore.setState({ config: normalizeConfigSnapshot({ config: { ...defaultConfig, channels: [td] } }).config });
        const host = document.createElement("div");
        document.body.append(host);
        const root = createRoot(host);
        const submitted: (AgentMediaSettings | undefined)[] = [];
        const imageParameters = toolName === "generate_media" ? '{"aspectRatio":"9:16","count":1}' : '{"count":1,"aspectRatio":"9:16"}';
        const args = { mode: "image", channelId: td.id, channelModelKey: "both", size: "", imageResolution: "1K", imageParameters, quality: "" };
        const detail =
            toolName === "generate_media"
                ? { toolName, arguments: { ...args, prompt: "海边" } }
                : {
                      call: {
                          function: {
                              name: toolName,
                              arguments: JSON.stringify({
                                  ...args,
                                  items: [
                                      { nodeId: "a", prompt: "海边" },
                                      { nodeId: "b", prompt: "森林" },
                                  ],
                              }),
                          },
                      },
                      preview: {
                          kind: "media_batch",
                          title: "确认批量生成",
                          description: "生成两张图片",
                          items: [
                              { operation: "generate_media_item", summary: "海边" },
                              { operation: "generate_media_item", summary: "森林" },
                          ],
                      },
                  };
        const press = async (label: string) => {
            const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === label);
            expect(button?.disabled, label).toBe(false);
            await act(async () => button!.click());
        };
        const switchTo = async (name: string) => {
            const picker = host.querySelector<HTMLButtonElement>("button.canvas-composer-model-picker")!;
            if (picker.getAttribute("aria-expanded") !== "true") await act(async () => picker.click());
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 30));
            });
            const group = [...document.querySelectorAll<HTMLButtonElement>("button.canvas-model-picker-brand")].find((item) => item.textContent?.includes(name));
            if (group) await act(async () => group.click());
            const option = [...document.querySelectorAll<HTMLButtonElement>("button.canvas-model-picker-option")].find((item) => item.textContent?.includes(name));
            expect(option, name).toBeDefined();
            await act(async () => option!.click());
        };
        const summary = () => [...host.querySelectorAll("fieldset p")].find((element) => element.textContent?.startsWith("本次规格"))?.textContent;
        const submit = async (channelModelKey: string, imageResolution: string, aspectRatio?: string) => {
            await press("同意执行");
            const result = submitted.at(-1);
            expect(result).toMatchObject({ channelModelKey, size: "", imageResolution });
            expect(JSON.parse(result!.imageParameters!)).toEqual(aspectRatio ? { count: 1, aspectRatio } : { count: 1 });
        };
        try {
            await act(async () => {
                root.render(<ApprovalCard approval={{ approvalId: "td-image", detail, reason: "" }} theme={canvasThemes.dark} submitting={false} onApprove={(settings) => submitted.push(settings)} onReject={() => {}} onReasonChange={() => {}} />);
            });
            expect(summary()).toBe("本次规格：9:16 · 1K");
            await press("同意执行");
            expect(submitted).toEqual([undefined]);
            await press("16:9");
            expect(summary()).toBe("本次规格：16:9 · 1K");
            await press("4K");
            expect(summary()).toBe("本次规格：16:9 · 4K");
            await submit("both", "4K", "16:9");
            await press("跟随模型默认");
            expect(summary()).toBe("本次规格：4K");
            await submit("both", "4K");
            await press("9:16");
            await switchTo("tier-only");
            expect(summary()).toBe("本次规格：4K");
            await submit("tier-only", "4K");
            await press("跟随模型默认");
            expect(summary()).toBeUndefined();
            await submit("tier-only", "");
            await switchTo("ratio-only");
            expect(summary()).toBe("本次规格：1:1");
            await submit("ratio-only", "", "1:1");
        } finally {
            await act(async () => root.unmount());
            host.remove();
            useConfigStore.setState({ config });
        }
    });
