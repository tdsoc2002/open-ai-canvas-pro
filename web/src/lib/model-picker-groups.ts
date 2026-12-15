import { matchModelBrandSeries } from "@/lib/model-logo-id";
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

export function groupAgentModelsByBrand(config: AiConfig, groups: ModelPickerGroup[]) {
    const brands = new Map<string, Omit<ModelPickerGroup, "kind">>();
    const other = { key: "other", label: "其他模型", icon: "", models: [] as DisplayModelGroup[] };
    for (const group of groups) {
        for (const option of group.models) {
            const model = option.models[0];
            const modelName = modelOptionName(model);
            const brand = matchModelBrandSeries(option.label, modelName, modelIcon(config, model));
            if (!brand) {
                other.models.push(option);
                continue;
            }
            let category = brands.get(brand.key);
            if (!category) {
                category = { key: brand.key, label: brand.label, icon: brand.icon, models: [] };
                brands.set(brand.key, category);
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

function isHumanRouteLabel(label: string, modelKey: string) {
    if (!label || label.toLowerCase() === modelKey.toLowerCase()) return false;
    return !/^[a-z0-9._:/-]+$/i.test(label);
}

function appendProductGroupOption(groups: Map<string, ModelPickerGroup>, groupKey: string, groupLabel: string, groupIcon: string, option: DisplayModelGroup) {
    let group = groups.get(groupKey);
    if (!group) {
        group = { key: groupKey, label: groupLabel, icon: groupIcon, kind: "product", models: [] };
        groups.set(groupKey, group);
    } else if (!group.icon && groupIcon) {
        group.icon = groupIcon;
    }
    // 同系列内相同型号的多条线路紧邻排列，保持首次出现的型号顺序。
    let lastSameIndex = -1;
    for (let index = group.models.length - 1; index >= 0; index -= 1) {
        if (group.models[index].label === option.label) {
            lastSameIndex = index;
            break;
        }
    }
    if (lastSameIndex >= 0) {
        group.models.splice(lastSameIndex + 1, 0, option);
    } else {
        group.models.push(option);
    }
}

// 一级按品牌/模型系列归类；二级展开该系列下的具体版本与独立调用线路。
export function groupModelsForPicker(config: AiConfig, options: string[], presentation?: "workbench-image"): ModelPickerGroup[] {
    const groups = new Map<string, ModelPickerGroup>();
    for (const channel of config.channels) {
        const models = options.filter((value) => resolveModelChannel(config, value).id === channel.id);
        const directModels = models.filter((value) => isDirectSystemModel(config, value));
        for (const value of directModels) {
            const model = modelOptionName(value);
            const cost = channel.modelCosts?.find((item) => item.model === model);
            const name = cost?.displayName?.trim();
            const productLabel = presentation === "workbench-image" ? workbenchImageProductName(model, name) : name || "未分类";
            const configuredIcon = cost?.icon?.trim();
            const series = productLabel === "未分类" ? undefined : matchModelBrandSeries(productLabel, model, configuredIcon);
            const groupLabel = series?.label ?? productLabel;
            const groupKey = JSON.stringify(["product", series ? series.key : productLabel]);
            const groupIcon = configuredIcon || series?.icon || modelIcon(config, value);
            const channelLabel = cost?.channelLabel?.trim() || "";
            const optionLabel =
                series && productLabel.toLowerCase() === series.label.toLowerCase() && isHumanRouteLabel(channelLabel, model)
                    ? channelLabel.toLowerCase().startsWith(productLabel.toLowerCase())
                        ? channelLabel
                        : `${productLabel} ${channelLabel}`
                    : productLabel;
            appendProductGroupOption(groups, groupKey, groupLabel, groupIcon, { key: value, label: optionLabel, models: [value] });
        }
        const otherModels = models.filter((value) => !isDirectSystemModel(config, value));
        if (otherModels.length) {
            const groupedOthers = groupModelsByDisplayName(config, otherModels);
            if (channel.scope === "system") {
                for (const option of groupedOthers) {
                    const sampleValue = option.models[0];
                    const sampleKey = modelOptionName(sampleValue);
                    const sampleCost = channel.modelCosts?.find((item) => item.model === sampleKey);
                    const configuredIcon = sampleCost?.icon?.trim();
                    const series = option.label === "未分类" ? undefined : matchModelBrandSeries(option.label, sampleKey, configuredIcon);
                    const groupLabel = series?.label ?? option.label;
                    const groupKey = JSON.stringify(["product", series ? series.key : option.label]);
                    const groupIcon = configuredIcon || series?.icon || modelIcon(config, sampleValue);
                    appendProductGroupOption(groups, groupKey, groupLabel, groupIcon, option);
                }
            } else {
                const key = JSON.stringify(["channel", channel.id]);
                groups.set(key, {
                    key,
                    label: channel.name || "未命名渠道",
                    icon: modelIcon(config, otherModels[0]),
                    kind: "channel",
                    models: groupedOthers,
                });
            }
        }
    }
    return Array.from(groups.values());
}
