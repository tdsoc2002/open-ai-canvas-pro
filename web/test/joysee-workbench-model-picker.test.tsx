import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultModelCapabilityConfig } from "@/lib/model-capabilities";
import { videoPriceTierSummaryLabel, type ModelPriceTier } from "@/lib/model-pricing";

test("默认、小源与工作台按一级展示名分类，选项和按钮显示相同的二级名称", async () => {
    const dom = new Window({ url: "http://fixture.invalid/" });
    const globals = {
        window: dom,
        document: dom.document,
        Element: dom.Element,
        HTMLElement: dom.HTMLElement,
        SVGElement: dom.SVGElement,
        Node: dom.Node,
        ShadowRoot: dom.ShadowRoot,
        MutationObserver: dom.MutationObserver,
        ResizeObserver: dom.ResizeObserver,
        Event: dom.Event,
        CustomEvent: dom.CustomEvent,
        getComputedStyle: dom.getComputedStyle.bind(dom),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const original = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { ModelPicker } = await import("@/components/model-picker");
    const { defaultConfig, encodeChannelModel } = await import("@/stores/use-config-store");
    const { useUserStore } = await import("@/stores/use-user-store");

    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    const root = createRoot(host as unknown as Element);
    const { user: initialUser, hydrated: initialHydrated, features: initialFeatures } = useUserStore.getState();
    const tier = (quality: string, imageResolution: string, price: number): ModelPriceTier => ({
        selector: { quality, imageResolution },
        resolution: "*",
        videoSeconds: 0,
        billingMode: "fixed_request",
        unitPriceMicrocredits: price,
        inputTokenPriceMicrocredits: 0,
        outputTokenPriceMicrocredits: 0,
        cachedTokenPriceMicrocredits: 0,
    });
    const config = {
        ...defaultConfig,
        channels: [
            {
                id: "image-test",
                name: "测试渠道",
                baseUrl: "",
                apiKey: "",
                apiFormat: defaultConfig.apiFormat,
                scope: "system" as const,
                models: ["gpt-image-2", "gpt-image-2.5-flare"],
                modelCosts: [
                    {
                        model: "gpt-image-2",
                        displayName: "Image",
                        channelLabel: "T-image-2",
                        capability: "image" as const,
                        billingMode: "fixed_request" as const,
                        unitPriceMicrocredits: 50_000,
                        pricePolicy: "channel" as const,
                        logicalPriceTiers: [
                            tier("high", "4k", 5_340_000),
                            tier("high", "1k", 1_580_000),
                            tier("low", "2k", 90_000),
                            tier("low", "1k", 50_000),
                            tier("medium", "2k", 800_000),
                            tier("medium", "2k", 800_000),
                            tier("high", "2k", 3_210_000),
                            tier("medium", "1k", 400_000),
                            tier("low", "4k", 150_000),
                            tier("low", "4k", 160_000),
                            { ...tier("medium", "4k", 1_200_000), selector: { quality: "medium", imageResolution: "4k", size: "1:1" } },
                        ],
                        availability: { dataState: "ready" as const, recentResults: [true], sampleCount24h: 1, trend7d: [], rate24h: 1, computedAt: "" },
                    },
                    { model: "gpt-image-2.5-flare", displayName: "Image", channelLabel: "T-image-2.5-flare", protocol: "tack2ai-image" as const, capability: "image" as const, billingMode: "fixed_request" as const, unitPriceMicrocredits: 50_000 },
                ],
            },
        ],
    };
    const value = encodeChannelModel("image-test", "gpt-image-2");
    const changes: string[] = [];
    const render = async (mode: "default" | "agent" | "workbench") => {
        await act(() =>
            root.render(
                <ModelPicker
                    key={mode}
                    config={config}
                    value={value}
                    capability="image"
                    layout={mode === "agent" ? "agent-compact" : undefined}
                    variant={mode === "default" ? "default" : "creation"}
                    showSelectedPrice={false}
                    onChange={(next) => changes.push(next)}
                />,
            ),
        );
        await act(() => host.querySelector("button")!.click());
        if (mode === "agent") await act(() => dom.document.querySelector<HTMLButtonElement>('.canvas-model-picker-brand[aria-current="true"]')!.click());
    };
    try {
        useUserStore.setState({
            user: { id: "picker-member", username: "picker-member", displayName: "测试会员", role: "user", status: "active" },
            hydrated: true,
            features: { ...initialFeatures, creditsEnabled: true },
        });
        for (const mode of ["default", "agent", "workbench"] as const) {
            await render(mode);
            expect(host.querySelector("button")?.textContent).toBe("T-image-2");
            const menu = dom.document.querySelector(".canvas-model-picker-menu")!;
            expect(menu.querySelector(".canvas-model-picker-brand strong")?.textContent).toBe("Image");
            expect([...menu.querySelectorAll(".canvas-model-picker-option-name")].map((node) => node.textContent)).toEqual(["T-image-2", "T-image-2.5-flare"]);
            expect(menu.querySelectorAll(".model-picker-availability, .model-picker-availability-track, .model-picker-tariff, .model-picker-tariff-help")).toHaveLength(0);
            const selected = menu.querySelector<HTMLButtonElement>('.canvas-model-picker-option[aria-pressed="true"]');
            expect(selected?.querySelector(".canvas-model-picker-option-name")?.textContent).toBe("T-image-2");
            expect(changes).toEqual([]);
        }
        const menu = dom.document.querySelector(".canvas-model-picker-menu")!;
        const nextOption = [...menu.querySelectorAll<HTMLButtonElement>(".canvas-model-picker-option")].find((button) => button.textContent?.includes("T-image-2.5-flare"));
        expect(nextOption).toBeDefined();
        await act(() => nextOption!.click());
        expect(changes).toEqual([encodeChannelModel("image-test", "gpt-image-2.5-flare")]);
        expect(host.querySelector("button")?.getAttribute("aria-expanded")).toBe("false");
    } finally {
        try {
            await act(() => root.unmount());
            useUserStore.setState({ user: initialUser, hydrated: initialHydrated, features: initialFeatures });
            await dom.happyDOM.abort();
        } finally {
            for (const [key, descriptor] of original) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        }
    }
});

test("视频渠道保留分辨率价格，模型卡不重复展示计费规则", async () => {
    const { ModelPickerOption } = await import("@/components/model-picker");
    const { createModelChannel, defaultConfig, encodeChannelModel } = await import("@/stores/use-config-store");
    const model = "wan3.0-video";
    const tier = (resolution: string, unitPriceMicrocredits: number, selector: ModelPriceTier["selector"] = {}): ModelPriceTier => ({
        selector,
        resolution,
        videoSeconds: 0,
        billingMode: "per_second",
        unitPriceMicrocredits,
        inputTokenPriceMicrocredits: 0,
        outputTokenPriceMicrocredits: 0,
        cachedTokenPriceMicrocredits: 0,
        referenceVideoUnitPriceMicrocredits: unitPriceMicrocredits * 2,
    });
    const dom = new Window();
    const root = dom.document.createElement("div");
    for (const referenceVideoBilling of [false, true]) {
        const channel = createModelChannel({
            id: "video-test",
            scope: "system",
            models: [model],
            modelCosts: [
                {
                    model,
                    capability: "video",
                    capabilityConfig: defaultModelCapabilityConfig("dashscope-wan3-video", model),
                    pricePolicy: "channel",
                    billingMode: "per_second",
                    unitPriceMicrocredits: 170_000,
                    logicalPriceTiers: [tier("1080p", 650_000), tier("720", 340_000), tier("*", 170_000, { vquality: "480p" }), tier("*", 420_000, { vquality: "720P", videoSeconds: "10" })],
                    referenceVideoBilling,
                },
            ],
        });
        expect(videoPriceTierSummaryLabel(channel.modelCosts![0].logicalPriceTiers!)).toBe("480P 0.17 积分/秒 · 720P 0.34-0.42 积分/秒 · 1080P 0.65 积分/秒");
        root.innerHTML = renderToStaticMarkup(<ModelPickerOption config={{ ...defaultConfig, channels: [channel] }} model={encodeChannelModel(channel.id, model)} capability="video" onSelect={() => {}} />);
        expect(root.textContent).not.toMatch(/参考视频(?:另计费|不计费)/);
        expect(root.querySelector(".model-picker-tariff")).toBeNull();
    }
});
