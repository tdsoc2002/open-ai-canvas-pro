import { scopedLocalStorage } from "@/lib/user-scope";
import { modelOptionName, resolveModelChannel, selectableModelsByCapability, type AiConfig, type ModelCapability } from "@/stores/use-config-store";

export function availableCanvasModel(config: AiConfig, mode: ModelCapability, model: string | null) {
    if (!model || !selectableModelsByCapability(config, mode).includes(model)) return "";
    const channel = resolveModelChannel(config, model);
    const cost = channel.modelCosts?.find((item) => item.model === modelOptionName(model));
    return channel.enabled === false || cost?.available === false ? "" : model;
}

function storageKey(name: string, model?: string) {
    return `yingce:canvas-${name}${model ? `:${encodeURIComponent(model)}` : ""}`;
}

export function readCanvasToolPreference(name: string, model?: string) {
    try {
        return scopedLocalStorage.getItem(storageKey(name, model));
    } catch (error) {
        console.warn("读取画布工具偏好失败", error);
        return null;
    }
}

export function writeCanvasToolPreference(name: string, value: string, model?: string) {
    try {
        scopedLocalStorage.setItem(storageKey(name, model), value);
    } catch (error) {
        console.warn("保存画布工具偏好失败", error);
    }
}
