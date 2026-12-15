import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Input, InputNumber } from "antd";
import { nanoid } from "nanoid";
import { AppModal } from "@/components/ui/product/app-modal";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { ModelPicker } from "@/components/model-picker";
import { SubmitButton } from "@/components/ui/base/buttons/submit-button";
import { listVideoReferenceModels, videoReferenceOperationError, videoReferenceSegmentError } from "@/lib/canvas/canvas-video-regeneration";
import { modelCompatibilityError, type ModelRequirements } from "@/lib/model-selection";
import { resolveVideoMediaUrl } from "@/services/file-storage";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";
import { useCanvasPromptPreferencesStore } from "@/stores/canvas/use-canvas-prompt-preferences-store";
import { CanvasPromptFontSizeControl } from "./canvas-prompt-font-size-control";
import { CanvasToolComposer } from "./canvas-tool-composer";
import { useCanvasToolPreference } from "./use-canvas-tool-preference";

export type CanvasVideoSegmentItem = { id: string; startMs: number; endMs: number; sourceNodeId?: string; sourceStorageKey?: string; sourceUrl?: string };
type VideoSegmentOperation = "reference_to_video" | "inpaint";
export type CanvasVideoSegmentParams = { startMs: number; endMs: number } & ({ mode: "audio" } | { mode: "video"; prompt: string; segments: CanvasVideoSegmentItem[]; model: string; operation: VideoSegmentOperation });

type Props = { node: CanvasNodeData; open: boolean; mode: "audio" | "video"; config: AiConfig; onClose: () => void; onConfirm: (params: CanvasVideoSegmentParams) => void };
const videoUseOptions: { value: VideoSegmentOperation; label: string }[] = [
    { value: "reference_to_video", label: "作为参考" },
    { value: "inpaint", label: "编辑原片" },
];

export function CanvasVideoSegmentDialog({ node, open, mode, config, onClose, onConfirm }: Props) {
    const fontSize = useCanvasPromptPreferencesStore((state) => state.fontSize);
    const player = useRef<HTMLVideoElement>(null);
    const [url, setUrl] = useState("");
    const [error, setError] = useState("");
    const [duration, setDuration] = useState(0);
    const [start, setStart] = useState(0);
    const [end, setEnd] = useState(0);
    const [prompt, setPrompt] = useState("");
    const [preferredOperation, setOperation] = useCanvasToolPreference("video-segment-operation");
    const operation = videoUseOptions.find((item) => item.value === preferredOperation)?.value ?? "reference_to_video";
    const [model, setModel] = useCanvasToolPreference(`video-segment-${operation}-model`);
    const submitted = useRef(false);
    useEffect(() => {
        if (!open) return;
        let active = true;
        submitted.current = false;
        setUrl("");
        setError("");
        setStart(0);
        setEnd(0);
        setDuration(0);
        setPrompt("");
        void resolveVideoMediaUrl(node.metadata?.storageKey, node.metadata?.content || "")
            .then((source) => {
                if (active) {
                    setUrl(source);
                    if (!source) setError("视频不可用，请重新选择素材");
                }
            })
            .catch((cause) => {
                if (active) setError(cause instanceof Error ? cause.message : "读取视频失败");
            });
        return () => {
            active = false;
        };
    }, [open, node.id, node.metadata?.storageKey, node.metadata?.content]);
    const requirements = useMemo<ModelRequirements>(
        () => ({
            capability: "video",
            input: { textCount: 1, imageCount: 0, videoCount: 1, audioCount: 0, characterCount: 0 },
            videoOperation: operation,
        }),
        [operation],
    );
    const models = useMemo(
        () => listVideoReferenceModels(config).filter((candidate) => !videoReferenceOperationError({ ...config, model: candidate }, operation) && !modelCompatibilityError(config, candidate, requirements)),
        [config, operation, requirements],
    );
    const modelFilter = useCallback((candidate: string) => models.includes(candidate), [models]);
    const preferredModel = model && models.includes(model) ? model : config.videoModel || config.model;
    const selectedModel = models.includes(preferredModel) ? preferredModel : "";
    const editing = operation === "inpaint";
    const usageLabel = editing ? "视频编辑" : "参考视频生成";
    const submitLabel = editing ? "创建视频编辑节点" : "创建参考生成节点";
    const range = { startMs: Math.round(start * 1000), endMs: Math.round(end * 1000) };
    const validRange = Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= duration && end - start >= 0.1;
    const modelIssue = selectedModel ? "" : models.length ? `请选择支持${usageLabel}的模型` : `暂无支持${usageLabel}的可用模型`;
    const segmentIssue = selectedModel && validRange ? videoReferenceSegmentError({ ...config, model: selectedModel }, range.endMs - range.startMs, operation) : "";
    const confirmDisabled = !validRange || Boolean(error) || (mode === "video" && Boolean(modelIssue || segmentIssue));
    const confirm = () => {
        if (submitted.current || confirmDisabled) return;
        submitted.current = true;
        onConfirm(mode === "audio" ? { mode, ...range } : { mode, ...range, segments: [{ id: nanoid(), ...range, sourceNodeId: node.id }], model: selectedModel, operation, prompt: prompt.trim() });
    };
    return (
        <AppModal open={open} onCancel={onClose} title={mode === "video" ? "使用视频" : "提取声音样本"} footer={null} width={640} centered destroyOnHidden>
            <div className="space-y-4">
                {mode === "video" ? (
                    <div className="space-y-2">
                        <SegmentedControl ariaLabel="视频用途" value={operation} onChange={setOperation} options={videoUseOptions} block />
                        <p className="text-[var(--fs-label)] text-muted-foreground">{editing ? "待编辑视频 · 指定要修改的内容，新结果会保存为独立视频。" : "参考视频 · 借用这段视频的动作、运镜或风格生成新视频。"}</p>
                    </div>
                ) : null}
                {url && !error ? (
                    <video
                        ref={player}
                        src={url}
                        controls
                        playsInline
                        preload="metadata"
                        className="max-h-[40vh] w-full rounded-[var(--r-lg)] bg-[var(--media-surface)]"
                        onLoadedMetadata={(event) => {
                            const value = event.currentTarget.duration;
                            if (Number.isFinite(value) && value > 0) {
                                setDuration(value);
                                setEnd(value);
                            } else setError("无法读取视频时长");
                        }}
                        onError={() => setError("视频预览失败，请检查素材")}
                    />
                ) : (
                    <p role={error ? "alert" : "status"}>{error || "正在读取视频…"}</p>
                )}
                <div className="flex flex-wrap items-end gap-3">
                    <label>
                        起点（秒）
                        <InputNumber aria-label="片段起点（秒）" min={0} max={duration} step={0.1} value={start} onChange={(value) => setStart(value ?? 0)} />
                    </label>
                    <label>
                        终点（秒）
                        <InputNumber aria-label="片段终点（秒）" min={0} max={duration} step={0.1} value={end} onChange={(value) => setEnd(value ?? 0)} />
                    </label>
                    <Button
                        disabled={!duration}
                        onClick={() => {
                            if (player.current) {
                                player.current.currentTime = start;
                                void player.current.play().catch(() => undefined);
                            }
                        }}
                    >
                        预览起点
                    </Button>
                    <Button
                        disabled={!duration}
                        onClick={() => {
                            setStart(0);
                            setEnd(duration);
                        }}
                    >
                        使用全部
                    </Button>
                </div>
                {mode === "video" ? (
                    <CanvasToolComposer>
                        <div className="canvas-node-composer-header">
                            <label className="flex-1 text-[var(--fs-ui)] font-medium" htmlFor="canvas-video-segment-prompt">
                                {editing ? "编辑提示词" : "参考生成提示词"}
                            </label>
                            <div className="canvas-node-composer-window-tools">
                                <CanvasPromptFontSizeControl compact />
                            </div>
                        </div>
                        <div className="canvas-node-composer-editor">
                            <Input.TextArea
                                id="canvas-video-segment-prompt"
                                variant="borderless"
                                className="canvas-node-composer-input thin-scrollbar"
                                style={{ fontSize }}
                                value={prompt}
                                onChange={(event) => setPrompt(event.target.value)}
                                autoSize={{ minRows: 2, maxRows: 4 }}
                                placeholder={editing ? "想改哪里？哪些内容要保留？" : "想参考原片的哪些动作、镜头或风格？"}
                            />
                        </div>
                        <p role="status" className="text-[var(--fs-label)] text-muted-foreground">
                            {modelIssue || segmentIssue || "创建节点后，由你手动提交生成。"}
                        </p>
                        <div className="canvas-node-composer-footer">
                            <div className="canvas-node-composer-model">
                                <ModelPicker
                                    className="canvas-node-composer-model-trigger"
                                    config={config}
                                    value={selectedModel}
                                    onChange={setModel}
                                    capability="video"
                                    requirements={requirements}
                                    modelFilter={modelFilter}
                                    variant="creation"
                                    showConfiguredModelName
                                    showSelectedPrice={false}
                                    fullWidth
                                />
                            </div>
                            <div className="canvas-node-composer-send-tools">
                                <SubmitButton className="canvas-node-generate-button" size="small" label={submitLabel} disabled={confirmDisabled} onClick={confirm}>
                                    {submitLabel}
                                </SubmitButton>
                            </div>
                        </div>
                    </CanvasToolComposer>
                ) : (
                    <CanvasToolComposer>
                        <div className="canvas-node-composer-footer">
                            <p className="text-[var(--fs-label)] text-muted-foreground">选定范围会保存为 MP3 素材，可用于角色声音参考。</p>
                            <div className="canvas-node-composer-send-tools">
                                <SubmitButton className="canvas-node-generate-button" size="small" label="保存声音样本" disabled={confirmDisabled} onClick={confirm}>
                                    保存声音样本
                                </SubmitButton>
                            </div>
                        </div>
                    </CanvasToolComposer>
                )}
            </div>
        </AppModal>
    );
}
