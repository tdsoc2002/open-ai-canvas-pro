import { useMemo, useState } from "react";
import { availableCanvasModel, readCanvasToolPreference, writeCanvasToolPreference } from "@/lib/canvas/canvas-tool-preferences";
import { resolvedMediaConfig, type ImageSettings } from "@/lib/media-settings";
import { defaultImageParamsForModel } from "@/lib/model-selection";
import { getActiveUserScope } from "@/lib/user-scope";
import type { AiConfig } from "@/stores/use-config-store";
import { useCanvasToolPreference } from "./use-canvas-tool-preference";

const fields: (keyof ImageSettings)[] = ["size", "imageResolution", "quality", "imageParameters", "transparentBackground", "count"];

export function useCanvasImageToolSettings(tool: "region-edit" | "batch-image", config: AiConfig) {
    const [preferred, selectModel] = useCanvasToolPreference(`${tool}-model`);
    const model = useMemo(() => availableCanvasModel(config, "image", preferred) || config.imageModel || config.model, [config, preferred]);
    const scope = getActiveUserScope();
    const stored = useMemo(() => {
        const settings: ImageSettings = {};
        if (!model) return settings;
        for (const field of fields) {
            const value = readCanvasToolPreference(`${tool}-${field}`, model);
            if (value !== null) settings[field] = value;
        }
        return settings;
    }, [tool, model, scope]);
    const [changes, setChanges] = useState<Record<string, ImageSettings>>({});
    const key = JSON.stringify([scope, tool, model]);
    const settings = useMemo(() => {
        const defaults = model && model !== (config.imageModel || config.model) ? defaultImageParamsForModel(config, model) : {};
        return resolvedMediaConfig({ ...config, ...defaults, ...stored, ...changes[key], model, imageModel: model }, "image");
    }, [config, model, stored, changes, key]);
    function changeSetting(field: keyof AiConfig, value: string) {
        if (!model || !fields.some((item) => item === field)) return;
        selectModel(model);
        writeCanvasToolPreference(`${tool}-${field}`, value, model);
        setChanges((current) => ({ ...current, [key]: { ...current[key], [field]: value } }));
    }
    return { settings, selectModel, changeSetting };
}
