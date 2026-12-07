import { groupModelsByDisplayName, isDirectSystemModel, type DisplayModelGroup } from "@/lib/model-selection";
import { modelIcon, modelOptionName, resolveModelChannel, type AiConfig } from "@/stores/use-config-store";

export type ModelPickerGroup = {
    key: string;
    label: string;
    icon: string;
    kind: "product" | "channel";
    models: DisplayModelGroup[];
};

export { isDirectSystemModel } from "@/lib/model-selection";

const textModelBrands = [
    { icon: "DeepSeek", label: "DeepSeek", name: /^(?:deepseek|深度求索)(?=$|[\s._-]|\d)/i },
    { icon: "Hunyuan", label: "腾讯混元", name: /^(?:腾讯\s*混元|混元|hunyuan)(?=$|[\s._-]|\d)/i, iconAliases: ["tencent"] },
    { icon: "ChatGLM", label: "智谱 GLM", name: /^(?:智谱\s*glm|智谱|chatglm|glm|zhipu)(?=$|[\s._-]|\d)/i, iconAliases: ["zhipu"] },
    { icon: "Kimi", label: "Kimi", name: /^(?:kimi|moonshot(?:ai)?|月之暗面)(?=$|[\s._-]|\d)/i, iconAliases: ["moonshot"] },
    { icon: "Minimax", label: "MiniMax", name: /^(?:minimax|abab)(?=$|[\s._-]|\d)/i },
    { icon: "Stepfun", label: "阶跃星辰", name: /^(?:阶跃星辰|stepfun|step)(?=$|[\s._-]|\d)/i },
    { icon: "XiaomiMiMo", label: "小米 MiMo", name: /^(?:小米\s*mimo|小米|mimo)(?=$|[\s._-]|\d)/i },
    { icon: "Qwen", label: "通义千问", name: /^(?:通义千问|千问|qwen)(?=$|[\s._-]|\d)/i, iconAliases: ["alibaba"] },
    { icon: "Doubao", label: "豆包", name: /^(?:豆包|doubao)(?=$|[\s._-]|\d)/i, iconAliases: ["bytedance"] },
    { icon: "OpenAI", label: "OpenAI", name: /^(?:openai|chatgpt|gpt|o[134])(?=$|[\s._-]|\d)/i },
    { icon: "Claude", label: "Claude", name: /^(?:claude|anthropic)(?=$|[\s._-]|\d)/i, iconAliases: ["anthropic"] },
    { icon: "Gemini", label: "Gemini", name: /^(?:gemini|gemma|google)(?=$|[\s._-]|\d)/i, iconAliases: ["google"] },
    { icon: "Grok", label: "Grok", name: /^(?:grok|xai)(?=$|[\s._-]|\d)/i, iconAliases: ["xai"] },
];

export function groupAgentModelsByBrand(config: AiConfig, groups: ModelPickerGroup[]) {
    const brands = new Map<string, Omit<ModelPickerGroup, "kind">>();
    const other = { key: "other", label: "其他模型", icon: "", models: [] as DisplayModelGroup[] };
    for (const group of groups) {
        for (const option of group.models) {
            const model = option.models[0];
            const modelName = modelOptionName(model);
            const displayName = group.kind === "product" ? group.label : option.label;
            const icon = modelIcon(config, model).toLowerCase();
            const brand =
                textModelBrands.find((item) => item.name.test(displayName)) ??
                textModelBrands.find((item) => item.name.test(modelName.slice(modelName.lastIndexOf("/") + 1))) ??
                textModelBrands.find((item) => item.icon.toLowerCase() === icon || item.iconAliases?.includes(icon));
            if (!brand) {
                other.models.push(option);
                continue;
            }
            let category = brands.get(brand.icon);
            if (!category) {
                category = { key: brand.icon, label: brand.label, icon: brand.icon, models: [] };
                brands.set(brand.icon, category);
            }
            category.models.push(option);
        }
    }
    return other.models.length ? [...brands.values(), other] : [...brands.values()];
}

const workbenchImageNames = new Map([
    ["gpt-image-2", "GPT Image 2"],
    ["tencent-image-2", "GPT Image 2"],
    ["gpt-image-2.5-flare", "GPT Image 2.5 Flare"],
    ["tencent-image-flare", "GPT Image 2.5 Flare"],
    ["gpt-image-2.5-sunburst", "GPT Image 2.5 Sunburst"],
    ["tencent-image-sunburst", "GPT Image 2.5 Sunburst"],
]);

function workbenchImageProductName(model: string, configuredName?: string) {
    const name = workbenchImageNames.get(model.toLowerCase());
    // 只归并有明确对应关系的渠道别名，不把其他厂商的相似型号放进同一组。
    const oldName = name?.replace("GPT ", "腾讯 ");
    if (configuredName && configuredName !== "未分类" && configuredName !== oldName && configuredName.toLowerCase() !== model.toLowerCase()) return configuredName;
    return name ?? model;
}

export function modelChannelLabel(config: AiConfig, value: string) {
    const channel = resolveModelChannel(config, value);
    const cost = channel.modelCosts?.find((item) => item.model === modelOptionName(value));
    if (channel.scope === "system") return cost?.channelLabel?.trim() || modelOptionName(value);
    return cost?.channelLabel?.trim() || channel.name || "未命名渠道";
}

// 一级仅决定展示分组；二级保留独立调用 ID 和售价。
export function groupModelsForPicker(config: AiConfig, options: string[], presentation?: "workbench-image"): ModelPickerGroup[] {
    const groups = new Map<string, ModelPickerGroup>();
    for (const channel of config.channels) {
        const models = options.filter((value) => resolveModelChannel(config, value).id === channel.id);
        const directModels = models.filter((value) => isDirectSystemModel(config, value));
        for (const value of directModels) {
            const model = modelOptionName(value);
            const cost = channel.modelCosts?.find((item) => item.model === model);
            const name = cost?.displayName?.trim();
            const label = presentation === "workbench-image" ? workbenchImageProductName(model, name) : name || "未分类";
            const key = JSON.stringify(["product", label]);
            let group = groups.get(key);
            if (!group) {
                group = { key, label, icon: modelIcon(config, value), kind: "product", models: [] };
                groups.set(key, group);
            }
            const channelLabel = modelChannelLabel(config, value);
            const routeLabel = presentation === "workbench-image" && channelLabel.toLowerCase() === model.toLowerCase() ? channel.name.trim() || channelLabel : channelLabel;
            group.models.push({ key: value, label: routeLabel, models: [value] });
        }
        const otherModels = models.filter((value) => !isDirectSystemModel(config, value));
        if (otherModels.length) {
            const key = JSON.stringify(["channel", channel.id]);
            groups.set(key, {
                key,
                label: channel.scope === "system" ? "可用模型" : channel.name || "未命名渠道",
                icon: modelIcon(config, otherModels[0]),
                kind: "channel",
                models: groupModelsByDisplayName(config, otherModels),
            });
        }
    }
    return Array.from(groups.values());
}
