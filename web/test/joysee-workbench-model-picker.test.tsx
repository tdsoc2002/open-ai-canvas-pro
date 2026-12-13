import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultModelCapabilityConfig } from "@/lib/model-capabilities";
import type { ModelPriceTier } from "@/lib/model-pricing";

test("默认、小源与工作台复用无成功率的渠道卡和独立价目入口", async () => {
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
    const initialFeatures = useUserStore.getState().features;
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
                        displayName: "腾讯 Image 2",
                        channelLabel: "渠道 A",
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
                    { model: "gpt-image-2.5-flare", displayName: "GPT Image 2.5 Flare", capability: "image" as const, billingMode: "fixed_request" as const, unitPriceMicrocredits: 50_000 },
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
                    groupWorkbenchImages={mode === "workbench"}
                    showSelectedPrice={false}
                    showOptionPrices
                    onChange={(next) => changes.push(next)}
                />,
            ),
        );
        await act(() => host.querySelector("button")!.click());
        if (mode === "agent") await act(() => dom.document.querySelector<HTMLButtonElement>('.canvas-model-picker-brand[aria-current="true"]')!.click());
    };
    const assertSharedMenu = () => {
        const menu = dom.document.querySelector(".canvas-model-picker-menu")!;
        expect(menu.querySelectorAll(".model-picker-availability, .model-picker-availability-track, .canvas-model-picker-option-logo")).toHaveLength(0);
        expect(menu.textContent).not.toContain("1/1");
        const option = menu.querySelector<HTMLButtonElement>(".canvas-model-picker-option")!;
        expect(option.getAttribute("aria-pressed")).toBe("true");
        expect(option.textContent).toContain("已选");
        expect(option.querySelector(".model-picker-tariff strong")?.textContent).toBe("0.05-5.34");
        expect(option.querySelector(".model-picker-tariff")?.textContent).toBe("0.05-5.34 积分");
        const help = menu.querySelector<HTMLButtonElement>(".model-picker-tariff-help")!;
        expect(option.contains(help)).toBe(false);
        return { option, help };
    };

    try {
        useUserStore.setState({ features: { ...initialFeatures, creditsEnabled: true } });
        await render("default");
        expect(host.querySelector("button")?.textContent).toBe("渠道 A");
        await act(() => assertSharedMenu().help.click());
        expect(dom.document.querySelector('table[aria-label="画质与分辨率积分单价"]')).not.toBeNull();
        expect(changes).toEqual([]);
        await render("agent");
        const category = dom.document.querySelector<HTMLButtonElement>(".canvas-model-picker-brand[aria-current=true]")!;
        expect(category).not.toBeNull();
        await act(() => category.click());
        expect(host.querySelector("button")?.textContent).toBe("渠道 A");
        await act(() => assertSharedMenu().help.click());
        expect(dom.document.querySelector('table[aria-label="画质与分辨率积分单价"]')).not.toBeNull();
        expect(changes).toEqual([]);
        await render("workbench");
        expect(host.querySelector("button")?.textContent).toBe("GPT Image 2");
        expect(host.querySelector("button")?.getAttribute("title")).toBe("GPT Image 2");
        expect(dom.document.querySelector(".canvas-model-picker-brand-rail .canvas-model-picker-brand strong")?.textContent).toBe("GPT Image 2");
        const { option, help } = assertSharedMenu();
        expect(option.querySelector(".canvas-model-picker-option-name")?.textContent).toBe("GPT Image 2");
        expect(help.getAttribute("aria-label")).toBe("查看GPT Image 2的积分价目");
        await act(() => help.click());
        const matrix = dom.document.querySelector('table[aria-label="画质与分辨率积分单价"]');
        expect([...(matrix?.querySelectorAll("thead th") ?? [])].map((cell) => cell.textContent)).toEqual(["画质", "1K", "2K", "4K"]);
        const rows = [...matrix!.querySelectorAll("tbody tr")].map((row) => [...row.querySelectorAll("th, td")].map((cell) => cell.textContent));
        expect(rows).toEqual([
            ["低", "0.05 积分", "0.09 积分", "价格配置冲突"],
            ["中", "0.40 积分", "0.80 积分", "—"],
            ["高", "1.58 积分", "3.21 积分", "5.34 积分"],
        ]);
        expect(dom.document.querySelector('table[aria-label="积分价目"] tbody')?.textContent).toBe("画质 中 / 分辨率 4K / 1:11.20 积分");
        expect(changes).toEqual([]);
        const details = dom.document.querySelector(".model-picker-tariff-details")!;
        await act(() => details.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
        expect(help.getAttribute("aria-expanded")).toBe("false");
        expect(dom.document.activeElement === help).toBe(true);
        await act(() => useUserStore.setState({ features: { ...initialFeatures, creditsEnabled: false } }));
        expect(dom.document.querySelectorAll(".model-picker-tariff-help, .model-picker-tariff")).toHaveLength(0);
        const nextGroup = dom.document.querySelector<HTMLButtonElement>('.canvas-model-picker-brand-rail .canvas-model-picker-brand[aria-pressed="false"]')!;
        await act(() => {
            nextGroup.dispatchEvent(new dom.PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
        });
        expect(nextGroup.getAttribute("aria-pressed")).toBe("false");
        await act(() => nextGroup.click());
        const nextOption = dom.document.querySelector<HTMLButtonElement>(".canvas-model-picker-model-pane .canvas-model-picker-option")!;
        expect(nextOption.querySelector(".canvas-model-picker-option-name")?.textContent).toBe("GPT Image 2.5 Flare");
        expect(changes).toEqual([]);
        await act(() => nextOption.click());
        expect(changes).toEqual([encodeChannelModel("image-test", "gpt-image-2.5-flare")]);
        expect(host.querySelector("button")?.getAttribute("aria-expanded")).toBe("false");
    } finally {
        await act(() => root.unmount());
        useUserStore.setState({ features: initialFeatures });
        await dom.happyDOM.abort();
        for (const [key, descriptor] of original) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("视频渠道卡按分辨率显示每秒积分，参考视频计费规则不占用渠道卡", async () => {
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
        root.innerHTML = renderToStaticMarkup(<ModelPickerOption config={{ ...defaultConfig, channels: [channel] }} model={encodeChannelModel(channel.id, model)} capability="video" showPrice owner="video-test" onSelect={() => {}} />);
        const rows = [...root.querySelectorAll(".model-picker-tariff[data-shared-unit] > .model-picker-tariff-row")];
        expect(rows.map((row) => [...row.children].map((item) => item.textContent))).toEqual([["480P 0.17", "720P 0.34-0.42"], ["1080P 0.65 积分/秒"]]);
        expect(root.querySelector(".canvas-model-picker-option-meta")?.textContent).not.toMatch(/参考视频(?:另计费|不计费)/);
        expect(root.querySelector(".model-picker-tariff-help")).not.toBeNull();
    }
});
