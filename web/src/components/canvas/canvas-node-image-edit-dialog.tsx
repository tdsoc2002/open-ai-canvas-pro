import { useEffect, useState } from "react";
import { Input } from "antd";
import { ModelPicker } from "@/components/model-picker";
import { SubmitButton } from "@/components/ui/base/buttons/submit-button";
import { AppModal } from "@/components/ui/product/app-modal";
import type { AiConfig } from "@/stores/use-config-store";
import { defaultImageParamsForModel } from "@/lib/model-selection";
import { availableCanvasModel } from "@/lib/canvas/canvas-tool-preferences";
import { useCanvasToolPreference } from "./use-canvas-tool-preference";
import { CanvasPromptFontSizeControl } from "./canvas-prompt-font-size-control";
import { CanvasToolComposer } from "./canvas-tool-composer";
import { useCanvasPromptPreferencesStore } from "@/stores/canvas/use-canvas-prompt-preferences-store";

export type CanvasImageEditPayload = { prompt: string; generationConfig?: Partial<Pick<AiConfig, "model" | "imageModel" | "size" | "quality" | "transparentBackground">> };

export function CanvasNodeImageEditDialog({
    dataUrl,
    open,
    config,
    preset,
    onClose,
    onConfirm,
}: {
    dataUrl: string;
    open: boolean;
    onClose: () => void;
    onConfirm: (payload: CanvasImageEditPayload) => void;
    config: AiConfig;
    preset?: "remove-background" | null;
}) {
    const [prompt, setPrompt] = useState(preset === "remove-background" ? "移除图片背景，保留主体完整轮廓、细节和边缘，输出透明背景。" : "");
    const [preferredModel, selectModel] = useCanvasToolPreference(preset === "remove-background" ? "remove-background-model" : "image-edit-model");
    const model = availableCanvasModel(config, "image", preferredModel) || config.imageModel || config.model;
    const generationConfig = { ...config, ...(model === config.imageModel ? {} : defaultImageParamsForModel(config, model)), model, imageModel: model };
    const fontSize = useCanvasPromptPreferencesStore((state) => state.fontSize);

    useEffect(() => {
        if (open) setPrompt(preset === "remove-background" ? "移除图片背景，保留主体完整轮廓、细节和边缘，输出透明背景。" : "");
    }, [preset, open, dataUrl]);

    return (
        <AppModal open={open && Boolean(dataUrl)} onCancel={onClose} footer={null} width={860} title={preset === "remove-background" ? "去除背景" : "图片编辑"}>
            <div className="grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
                <div className="grid min-h-[320px] place-items-center overflow-hidden rounded-xl bg-black/5 p-3 dark:bg-white/[0.04]">
                    <img src={dataUrl} alt="待编辑图片" className="max-h-[58vh] max-w-full object-contain" draggable={false} />
                </div>
                <CanvasToolComposer>
                    <div className="canvas-node-composer-header">
                        <label className="flex-1 text-[var(--fs-ui)] font-medium" htmlFor="canvas-image-edit-prompt">
                            修改要求
                        </label>
                        <div className="canvas-node-composer-window-tools">
                            <CanvasPromptFontSizeControl compact />
                        </div>
                    </div>
                    <div className="canvas-node-composer-editor">
                        <Input.TextArea
                            id="canvas-image-edit-prompt"
                            autoFocus
                            variant="borderless"
                            rows={5}
                            value={prompt}
                            className="canvas-node-composer-input thin-scrollbar"
                            style={{ fontSize }}
                            placeholder="例如：把背景换成黄昏海边，保持人物姿势和服装不变"
                            onChange={(event) => setPrompt(event.target.value)}
                        />
                    </div>
                    <div className="canvas-node-composer-footer">
                        <div className="canvas-node-composer-model">
                            <ModelPicker
                                className="canvas-node-composer-model-trigger"
                                config={generationConfig}
                                value={generationConfig.imageModel || generationConfig.model}
                                capability="image"
                                fullWidth
                                variant="creation"
                                showConfiguredModelName
                                placeholder="选择编辑模型"
                                showSelectedPrice={false}
                                onChange={selectModel}
                            />
                        </div>
                        <div className="canvas-node-composer-send-tools">
                            <SubmitButton
                                className="canvas-node-generate-button"
                                size="small"
                                shape="default"
                                label="开始编辑"
                                disabled={!prompt.trim()}
                                onClick={() =>
                                    onConfirm({
                                        prompt: prompt.trim(),
                                        generationConfig: {
                                            model: generationConfig.model,
                                            imageModel: generationConfig.imageModel,
                                            size: generationConfig.size,
                                            quality: generationConfig.quality,
                                            ...(preset === "remove-background" ? { transparentBackground: "true" } : {}),
                                        },
                                    })
                                }
                            />
                        </div>
                    </div>
                </CanvasToolComposer>
            </div>
        </AppModal>
    );
}
