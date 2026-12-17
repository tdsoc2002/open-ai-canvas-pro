import { expect, test } from "bun:test";
import { groupModelsForPicker, modelChannelLabel } from "../src/lib/model-picker-groups";
import { groupModelsByDisplayName, modelCompatibilityError, modelGroupReferenceLimits, resolveCompatibleModel } from "../src/lib/model-selection";
import { modelQuoteRequest, priceTiersForCurrentSelection, priceTierSummaryLabel, systemModelQuoteRequest } from "../src/lib/model-pricing";
import { systemChannelModelChannels } from "../src/lib/user-session";
import type { PublicChannelCatalog, PublicChannelModel } from "../src/services/api/logical-models";
import { defaultConfig, modelIcon, normalizeConfigSnapshot, resolveModelRequestConfig, selectableModelsByCapability } from "../src/stores/use-config-store";
import { defaultModelCapabilityConfig } from "../src/lib/model-capabilities";
import { buildGenerationConfig } from "../src/lib/canvas/canvas-project-generation";
import { CanvasNodeType } from "../src/types/canvas";

function model(label = "", price = 300000, modelKey = "seedance-2.0", displayName = modelKey === "seedance-2.0" ? "Seedance 2.0" : modelKey): PublicChannelModel {
    return {
        id: `${modelKey}-${label || "default"}`,
        modelKey,
        displayName,
        channelLabel: label,
        description: label ? `${label}的使用说明` : "",
        icon: "ByteDance",
        capability: "video",
        protocol: "seedance",
        available: true,
        pricingMode: "provider",
        priceLabel: "",
        capabilityConfig: defaultModelCapabilityConfig("seedance", "seedance-2.0"),
        priceTiers: [{ id: "tier", selector: {}, resolution: "*", videoSeconds: 0, billingMode: "per_second", unitPriceMicrocredits: price, inputTokenPriceMicrocredits: 0, outputTokenPriceMicrocredits: 0, cachedTokenPriceMicrocredits: 0 }],
    };
}

function fixture() {
    const channels: PublicChannelCatalog[] = [
        { id: "a", name: "正常渠道", displayName: "正常渠道", models: [model()] },
        { id: "b", name: "渠道 B", displayName: "渠道 B", models: [model("优惠渠道-993")] },
        { id: "c", name: "渠道 C", displayName: "渠道 C", models: [model("特惠渠道-730", 200000)] },
    ];
    return normalizeConfigSnapshot({ config: { ...defaultConfig, channels: systemChannelModelChannels(channels), model: "b::seedance-2.0", videoModel: "b::seedance-2.0" } }).config;
}

test("Seedance 和 Wan 视频组使用供应商品牌图标，后台设置的图标优先", () => {
    const config = fixture();
    const cost = config.channels[1].modelCosts![0];
    cost.icon = "";
    for (const [name, icon] of [
        ["Seedance 2.5", "ByteDance"],
        ["Seedance 2.0", "ByteDance"],
        ["Seedance 2.0 Fast", "ByteDance"],
        ["Seedance 2.0 Mini", "ByteDance"],
        ["Seedance 2.5 Flash", "ByteDance"],
        ["Wan 3.0", "Qwen"],
        ["Wan 3.0 Prime", "Qwen"],
    ]) {
        cost.displayName = name;
        expect(modelIcon(config, config.model)).toBe(icon);
        expect(groupModelsForPicker(config, [config.model])[0].icon).toBe(icon);
    }
    cost.icon = "Jimeng";
    expect(modelIcon(config, config.model)).toBe("Jimeng");
    expect(groupModelsForPicker(config, [config.model])[0].icon).toBe("Jimeng");
});

test("腾讯 VOD 的分组和型号使用同一产品图标，保留后台指定的图标", () => {
    const config = fixture();
    const cost = config.channels[1].modelCosts![0];
    cost.protocol = "tencent-vod-vs";
    cost.icon = "";
    for (const [name, icon] of [
        ["Seedance", "vod:Seedance"],
        ["HappyWan", "vod:HappyWan"],
        ["可灵 Kling", "vod:Kling"],
        ["海螺 Hailuo", "vod:MiniMax"],
        ["MAGI", "vod:MAGI"],
        ["万相 Wan", "vod:Wan"],
    ]) {
        cost.displayName = name;
        expect(modelIcon(config, config.model)).toBe(icon);
        expect(groupModelsForPicker(config, [config.model])[0].icon).toBe(icon);
    }
    cost.icon = "Jimeng";
    expect(modelIcon(config, config.model)).toBe("Jimeng");
});

test("同一品牌的不同一级展示名独立分组，未配置二级时沿用模型 ID", () => {
    const channels = systemChannelModelChannels([
        {
            id: "wan",
            name: "官方",
            displayName: "官方",
            models: [model("", 300000, "wan3.0-video", "Wan 3.0"), model("", 300000, "wan3.0-video-prime", "Wan 3.0 Prime")],
        },
    ]);
    const config = { ...defaultConfig, channels };
    const groups = groupModelsForPicker(config, selectableModelsByCapability(config, "video"));
    expect(groups.map((group) => group.label)).toEqual(["Wan 3.0", "Wan 3.0 Prime"]);
    expect(groups.map((group) => group.models[0].label)).toEqual(["wan3.0-video", "wan3.0-video-prime"]);
});

test("same model display name groups all channels and preserves their prices", () => {
    const config = fixture();
    const groups = groupModelsForPicker(config, selectableModelsByCapability(config, "video"));
    expect(groups).toHaveLength(1);
    expect(config.channels.map((channel) => channel.modelCosts![0].description)).toEqual(["", "优惠渠道-993的使用说明", "特惠渠道-730的使用说明"]);
    expect(groups.map((group) => [group.label, group.kind, group.models.map((item) => [item.label, item.models])])).toEqual([
        [
            "Seedance 2.0",
            "product",
            [
                ["seedance-2.0", ["a::seedance-2.0"]],
                ["优惠渠道-993", ["b::seedance-2.0"]],
                ["特惠渠道-730", ["c::seedance-2.0"]],
            ],
        ],
    ]);
    expect(config.channels.map((channel) => priceTierSummaryLabel(priceTiersForCurrentSelection(channel.modelCosts![0].logicalPriceTiers!, "video", config)))).toEqual(["0.30 积分/秒", "0.30 积分/秒", "0.20 积分/秒"]);
});

test("grouping uses display name even when model keys differ, without merging channel options", () => {
    const channels = systemChannelModelChannels([
        { id: "mita", name: "秘塔", displayName: "秘塔", models: [model("秘塔（满血渠道）", 90_000, "MiniMax H3", "MiniMax H3")] },
        { id: "other", name: "其他供应商", displayName: "其他供应商", models: [model("秘塔（满血渠道）", 80_000, "minimax-h3-alt", "MiniMax H3")] },
    ]);
    const config = normalizeConfigSnapshot({ config: { ...defaultConfig, channels } }).config;
    const groups = groupModelsForPicker(config, selectableModelsByCapability(config, "video"));
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("MiniMax H3");
    expect(groups[0].models.map((item) => item.models)).toEqual([["mita::MiniMax H3"], ["other::minimax-h3-alt"]]);
    expect(groups[0].models.map((item) => item.label)).toEqual(["秘塔（满血渠道）", "秘塔（满血渠道）"]);
});

test("文本模型保留后台两级名称，品牌和图标不改写分类", () => {
    const textModel = (key: string, name: string, label: string, icon = "") => ({ ...model(label, 100_000, key, name), capability: "text", protocol: "openai-text", icon });
    const config = {
        ...defaultConfig,
        channels: systemChannelModelChannels([
            {
                id: "direct",
                name: "官方",
                displayName: "官方",
                models: [textModel("other-01", "实验模型", ""), textModel("MiniMax-M2.5", "MiniMax M2.5", "官方线路"), textModel("MiniMax-M2.7", "MiniMax", "M2.7 高速版"), textModel("relay-a", "月之暗面实验版", "Kimi 实验版", "Moonshot")],
            },
            { id: "backup", name: "备用", displayName: "备用", models: [textModel("minimax-m2.5", "MiniMax M2.5", "官方线路"), textModel("relay-kimi", "长文版", "Kimi 长文版", "Moonshot")] },
        ]),
    };
    const options = selectableModelsByCapability(config, "text");
    const categories = groupModelsForPicker(config, options);
    expect(categories.map(({ label, models }) => [label, models.map((item) => item.label)])).toEqual([
        ["实验模型", ["other-01"]],
        ["MiniMax M2.5", ["官方线路", "官方线路"]],
        ["MiniMax", ["M2.7 高速版"]],
        ["月之暗面实验版", ["Kimi 实验版"]],
        ["长文版", ["Kimi 长文版"]],
    ]);
});

test("Seedance 2.5 跨渠道按一级名称归组，Flash 保留独立分组", () => {
    const channels = systemChannelModelChannels([
        { id: "ark", name: "火山方舟", displayName: "火山方舟", models: [model("火山方舟", 560_000, "doubao-seedance-2-5-260628", "Seedance 2.5")] },
        {
            id: "vod",
            name: "腾讯直连",
            displayName: "腾讯直连",
            models: [model("腾讯直连", 600_000, "vs-seedance-2.5", "Seedance 2.5"), model("腾讯直连", 400_000, "vs-seedance-2.5-flash", "Seedance 2.5 Flash")],
        },
    ]);
    const config = { ...defaultConfig, channels };
    const groups = groupModelsForPicker(config, selectableModelsByCapability(config, "video"));
    expect(groups.map(({ label }) => label)).toEqual(["Seedance 2.5", "Seedance 2.5 Flash"]);
    expect(groups.flatMap((group) => group.models.map(({ label, key }) => [label, key]))).toEqual([
        ["火山方舟", "ark::doubao-seedance-2-5-260628"],
        ["腾讯直连", "vod::vs-seedance-2.5"],
        ["腾讯直连", "vod::vs-seedance-2.5-flash"],
    ]);
});

test("catalog projection keeps promotional tags scoped to each channel model", () => {
    const channels = systemChannelModelChannels([
        { id: "a", name: "A", displayName: "A", models: [{ ...model("A", 100_000), tags: [{ text: "限时特价", color: "purple" }] }] },
        { id: "b", name: "B", displayName: "B", models: [{ ...model("B", 200_000), tags: [{ text: "官方1折", color: "gold" }] }] },
    ]);
    const config = normalizeConfigSnapshot({ config: { ...defaultConfig, channels } }).config;
    expect(config.channels[0].modelCosts![0].tags).toEqual([{ text: "限时特价", color: "purple" }]);
    expect(config.channels[1].modelCosts![0].tags).toEqual([{ text: "官方1折", color: "gold" }]);
});

test("selection and quote keep the chosen channel even when another channel is cheaper", () => {
    const config = fixture();
    const value = "b::seedance-2.0";
    expect(resolveCompatibleModel(config, value, { capability: "video" })).toBe(value);
    expect(resolveModelRequestConfig(config, value)).toMatchObject({ channelId: "b", model: "seedance-2.0" });
    expect(modelQuoteRequest(config, value, "video")).toMatchObject({ channelId: "b", modelKey: "seedance-2.0" });
    config.channels[1].modelCosts![0].channelLabel = "新展示名";
    expect(modelChannelLabel(config, value)).toBe("新展示名");
    expect(resolveModelRequestConfig(config, value)).toMatchObject({ channelId: "b", model: "seedance-2.0" });
});

function sameChannelVariants() {
    const channels = systemChannelModelChannels([{ id: "comfy", name: "Comfy", displayName: "Comfy", models: [model("高速版", 100_000, "h3-fast", "MiniMax H3"), model("多图一致性", 200_000, "h3-multi", "MiniMax H3")] }]);
    return normalizeConfigSnapshot({ config: { ...defaultConfig, channels, model: "comfy::h3-multi", videoModel: "comfy::h3-multi" } }).config;
}

test("same-channel system variants retain explicit model identity through selection, generation and quote", () => {
    const config = sameChannelVariants();
    const options = selectableModelsByCapability(config, "video");
    expect(groupModelsForPicker(config, options)[0].models).toHaveLength(2);
    expect(groupModelsByDisplayName(config, options).map((group) => group.models)).toEqual(options.map((value) => [value]));
    for (const value of options) {
        expect(resolveCompatibleModel(config, value, { capability: "video" })).toBe(value);
        const generation = buildGenerationConfig(
            config,
            {
                id: "video",
                type: CanvasNodeType.Video,
                title: "Video",
                position: { x: 0, y: 0 },
                width: 100,
                height: 100,
                metadata: { model: value, generationMode: "video" },
            },
            "video",
        );
        expect(generation.model).toBe(value);
        expect(resolveModelRequestConfig(generation, generation.model)).toMatchObject({ channelId: "comfy", model: value.split("::")[1] });
        expect(modelQuoteRequest(config, value, "video")).toMatchObject({ channelId: "comfy", modelKey: value.split("::")[1] });
    }
});

test("same-channel system variants do not borrow capabilities or reroute incompatible selections", () => {
    const config = sameChannelVariants();
    config.channels[0].modelCosts![0].capabilityConfig!.video!.references.maxImages = 0;
    config.channels[0].modelCosts![1].capabilityConfig!.video!.references.maxImages = 2;
    const requirements = { capability: "video" as const, input: { textCount: 1, imageCount: 1, videoCount: 0, audioCount: 0, characterCount: 0 } };
    expect(modelGroupReferenceLimits(config, "comfy::h3-fast", "video")?.maxImages).toBe(0);
    expect(modelCompatibilityError(config, "comfy::h3-fast", requirements)).not.toBe("");
    expect(resolveCompatibleModel(config, "comfy::h3-fast", requirements)).toBe("comfy::h3-fast");
    expect(resolveCompatibleModel(config, "comfy::h3-multi", requirements)).toBe("comfy::h3-multi");
});

test("同组的重名选项保留后台顺序和独立调用 ID", () => {
    const config = fixture();
    const extra = systemChannelModelChannels([
        {
            id: "volc",
            name: "火山引擎",
            displayName: "火山引擎",
            models: [model("标准", 300000, "seedance-2-mini", "Seedance"), model("快速", 300000, "seedance-2-fast", "Seedance"), model("标准", 300000, "seedance-2", "Seedance")],
        },
    ]);
    const groups = groupModelsForPicker({ ...config, channels: extra }, selectableModelsByCapability({ ...config, channels: extra }, "video"));
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ label: "Seedance", kind: "product" });
    expect(groups[0].models.map(({ label, key }) => [label, key])).toEqual([
        ["标准", "volc::seedance-2-mini"],
        ["快速", "volc::seedance-2-fast"],
        ["标准", "volc::seedance-2"],
    ]);
});

test("group metadata is stable across channel reorder and current selection", () => {
    const config = fixture();
    config.channels[1].modelCosts![0].displayName = "不同展示名";
    config.channels[1].modelCosts![0].icon = "Jimeng";
    const options = selectableModelsByCapability(config, "video");
    const first = groupModelsForPicker(config, options)[0];
    const reordered = groupModelsForPicker({ ...config, channels: [...config.channels].reverse(), model: "c::seedance-2.0" }, options);
    expect(reordered[0]).toMatchObject({ key: first.key, label: first.label, icon: first.icon });
    expect(reordered[1]).toMatchObject({ label: "不同展示名", icon: "Jimeng", models: [{ key: "b::seedance-2.0", label: "优惠渠道-993", models: ["b::seedance-2.0"] }] });
});

test("each channel keeps its own capability restrictions", () => {
    const config = fixture();
    config.channels[0].modelCosts![0].capabilityConfig!.video!.references.maxImages = 0;
    config.channels[1].modelCosts![0].capabilityConfig!.video!.references.maxImages = 2;
    config.channels[1].modelCosts![0].capabilityConfig!.video!.operations = ["image_to_video"];
    const requirements = { capability: "video" as const, input: { textCount: 1, imageCount: 1, videoCount: 0, audioCount: 0, characterCount: 0 } };
    expect(modelCompatibilityError(config, "a::seedance-2.0", requirements)).not.toBe("");
    expect(modelCompatibilityError(config, "b::seedance-2.0", requirements)).toBe("");
    expect(groupModelsForPicker(config, selectableModelsByCapability(config, "video"))[0].models).toHaveLength(3);
});

test("managed models retain their logical quote route and personal channels stay separate", () => {
    const config = fixture();
    config.channels[1].id = "managed";
    config.channels[1].modelCosts![0].logicalModelId = "logical-test";
    config.channels[2].scope = "user";
    const groups = groupModelsForPicker(config, ["a::seedance-2.0", "managed::seedance-2.0", "c::seedance-2.0"]);
    expect(groups.map((item) => item.kind)).toEqual(["product", "channel"]);
    expect(groups[0].models.flatMap((item) => item.models)).toEqual(["a::seedance-2.0", "managed::seedance-2.0"]);
    expect(groups[0].models[1].label).toBe("优惠渠道-993");
    expect(groups[1].models.flatMap((item) => item.models)).toEqual(["c::seedance-2.0"]);
    expect(modelQuoteRequest(config, "managed::seedance-2.0", "video")).toMatchObject({ logicalModelID: "logical-test" });
    expect(groupModelsForPicker(config, [])).toEqual([]);
});

test("new models share 未分类 while explicit groups equal to model IDs remain intact", () => {
    const channels = systemChannelModelChannels([
        { id: "upstream", name: "Provider", displayName: "Provider", models: [model("upstream-a", 300000, "a", "未分类"), model("upstream-b", 300000, "b", "未分类"), { ...model("upstream-c", 300000, "c", "c"), icon: "" }] },
    ]);
    const config = normalizeConfigSnapshot({ config: { ...defaultConfig, channels } }).config;
    const groups = groupModelsForPicker(config, selectableModelsByCapability(config, "video"));
    expect(groups.map((group) => group.label)).toEqual(["未分类", "c"]);
    expect(groups[0].models.map((item) => [item.label, item.models])).toEqual([
        ["upstream-a", ["upstream::a"]],
        ["upstream-b", ["upstream::b"]],
    ]);
    expect(groups[1].models[0].models).toEqual(["upstream::c"]);
});

test("乐见 Image 分类使用各自的二级型号，保留报价所需的原始 ID", () => {
    const image = (key: string, label: string) => ({ ...model(label, 50_000, key, "Image"), capability: "image" as const, protocol: "tencent-vod-og", icon: "OpenAI" });
    const config = {
        ...defaultConfig,
        channels: systemChannelModelChannels([
            {
                id: "vod",
                name: "VOD",
                displayName: "腾讯 VOD 直连",
                models: [image("Tencent-image-2", "T-image-2"), image("Tencent-image-flare", "T-image-2.5-flare"), image("Tencent-image-sunburst", "T-image-2.5-sunburst")],
            },
        ]),
    };
    const groups = groupModelsForPicker(config, selectableModelsByCapability(config, "image"));
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ label: "Image", icon: "OpenAI" });
    expect(groups[0].models.map(({ label, key }) => [label, key])).toEqual([
        ["T-image-2", "vod::Tencent-image-2"],
        ["T-image-2.5-flare", "vod::Tencent-image-flare"],
        ["T-image-2.5-sunburst", "vod::Tencent-image-sunburst"],
    ]);
    expect(systemModelQuoteRequest(config, groups[0].models[1].key, "image")).toMatchObject({ channelId: "vod", modelKey: "Tencent-image-flare" });
});
