import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Frame, X } from "@/components/ui/icons";
import { ModelPicker } from "@/components/model-picker";
import { SubmitButton } from "@/components/ui/base/buttons/submit-button";
import { canvasComposerStyle, canvasThemes } from "@/lib/canvas-theme";
import { getInputSummary } from "@/lib/canvas/canvas-project-domain";
import { isCanvasWorkflowProvider } from "@/lib/canvas/canvas-workflow";
import { navigateToSettings } from "@/lib/settings-navigation";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { useCanvasPromptPreferencesStore } from "@/stores/canvas/use-canvas-prompt-preferences-store";
import { useEffectiveConfig } from "@/stores/use-config-store";
import { CanvasPromptFontSizeControl } from "./canvas-prompt-font-size-control";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { CanvasGenerationMode, CanvasNodeData, CanvasNodeMetadata, CanvasWorkspaceMode } from "@/types/canvas";
import { canvasConfigGenerationState } from "./canvas-config-node-panel";
import { normalizeGenerationNodeMentionTokens, type NodeGenerationInput } from "./canvas-node-generation";
import { CanvasPresetPicker, type CanvasPromptPreset } from "./canvas-preset-picker";
import { CanvasVideoPromptTools } from "./canvas-video-prompt-tools";
import { ConnectedReferenceShelf } from "./canvas-node-prompt-references";
import { CanvasResourceMentionTextarea, type CanvasResourceMentionTextareaActions } from "./canvas-resource-mention-textarea";
import { getEditableSelection, setEditableSelection } from "./canvas-mention-editable";
import { composerReferences, insertComposerPreset } from "./canvas-composer-references";

type ComposerProps = {
    node: CanvasNodeData;
    value: string;
    inputs: NodeGenerationInput[];
    skillReferences?: CanvasResourceReference[];
    isRunning: boolean;
    onChange: (value: string) => boolean | void;
    onMetadataChange: (patch: Partial<CanvasNodeMetadata>) => void;
    onGenerate: (nodeId: string, mode: CanvasGenerationMode, prompt: string) => void;
    onClose: () => void;
    workspaceMode?: CanvasWorkspaceMode;
};

export function CanvasConfigComposer({ node, value, inputs, skillReferences = [], isRunning, onChange, onMetadataChange, onGenerate, onClose, workspaceMode = "professional" }: ComposerProps) {
    const { t } = useTranslation();
    const { metadata } = node;
    const generationMode = metadata?.generationMode || "image";
    const readOnly = Boolean(metadata?.locked);
    const fontSize = useCanvasPromptPreferencesStore((state) => state.fontSize);
    const theme = canvasThemes[useActiveTheme()];
    const container = useRef<HTMLDivElement>(null);
    const editorActions = useRef<CanvasResourceMentionTextareaActions | null>(null);
    const caret = useRef<{ start: number; end: number } | null>(null);
    const [presetsOpen, setPresetsOpen] = useState(false);
    const references = useMemo(() => composerReferences(inputs, skillReferences), [inputs, skillReferences]);
    const prompt = useMemo(() => normalizeGenerationNodeMentionTokens(value, inputs), [value, inputs]);
    const simple = workspaceMode === "simple";
    const workflow = isCanvasWorkflowProvider(metadata);
    const globalConfig = useEffectiveConfig();
    const { config, requirements, canGenerate, capabilityError } = canvasConfigGenerationState(globalConfig, node, generationMode, getInputSummary(inputs), Boolean(prompt.trim()));
    const submit = canGenerate && !isRunning && !readOnly && !workflow ? () => onGenerate(node.id, generationMode, prompt) : undefined;
    const updatePrompt = (next: string) => {
        if (readOnly) return false;
        if (next === prompt) return true;
        return onChange(next);
    };

    const rememberCaret = () => {
        const editor = container.current?.querySelector<HTMLElement>("[contenteditable='true'],textarea");
        caret.current = editor instanceof HTMLTextAreaElement ? { start: editor.selectionStart, end: editor.selectionEnd } : getEditableSelection(editor || null);
    };
    const insertPreset = (preset: CanvasPromptPreset) => {
        const position = caret.current || { start: prompt.length, end: prompt.length };
        const next = insertComposerPreset(prompt, position.start, position.end, preset.prompt);
        if (updatePrompt(next.text) === false) return;
        setPresetsOpen(false);
        requestAnimationFrame(() => {
            const editor = container.current?.querySelector<HTMLElement>("[contenteditable='true'],textarea");
            editor?.focus();
            if (editor instanceof HTMLTextAreaElement) editor.setSelectionRange(next.caret, next.caret);
            else if (editor) setEditableSelection(editor, next.caret);
        });
    };
    const frameOptions = references.filter((ref) => ref.kind === "image" && ref.previewUrl).map((ref) => ({ nodeId: ref.nodeId, label: ref.label, title: ref.title, previewUrl: ref.previewUrl }));
    return (
        <section
            data-canvas-no-zoom
            className="canvas-config-composer canvas-node-composer canvas-node-composer-content"
            style={canvasComposerStyle(theme)}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <header className="canvas-node-composer-header">
                <div className="canvas-node-composer-header-tools">
                    {!readOnly && references.length ? (
                        <button type="button" className="canvas-node-composer-header-action is-labeled" onClick={() => editorActions.current?.openReferencePicker()}>
                            <Frame aria-hidden />
                            引用素材
                        </button>
                    ) : null}
                    {!simple && !readOnly ? <CanvasPresetPicker mode={generationMode} skillReferences={skillReferences} open={presetsOpen} onOpenChange={setPresetsOpen} onSelect={insertPreset} appearance="quiet" /> : null}
                </div>
                <div className="canvas-node-composer-window-tools">
                    <CanvasPromptFontSizeControl compact />
                    <button type="button" className="canvas-node-composer-header-action is-icon" aria-label={t("canvasA.configComposer.close")} onClick={onClose}>
                        <X aria-hidden />
                    </button>
                </div>
            </header>
            {generationMode === "video" && !simple ? (
                <div className="mb-3">
                    <CanvasVideoPromptTools
                        metadata={metadata}
                        frameOptions={frameOptions}
                        referenceMode={workflow ? "all" : "frames"}
                        referenceSummary={{
                            imageCount: inputs.filter((input) => input.type === "image" || input.type === "character").length,
                            videoCount: inputs.filter((input) => input.type === "video").length,
                            audioCount: inputs.filter((input) => input.type === "audio").length,
                        }}
                        onMetadataChange={onMetadataChange}
                    />
                </div>
            ) : null}
            <ConnectedReferenceShelf references={references} theme={theme} onInsert={(reference) => editorActions.current?.insertTextAtSelection(`@${reference.label} `)} />
            <div
                ref={container}
                className="canvas-config-composer-editor canvas-node-composer-editor"
                style={{ height: Math.max(72, Math.ceil(fontSize * 1.6) * 4 + 16), maxHeight: "min(42vh,360px)" }}
                onBlurCapture={rememberCaret}
                onKeyUpCapture={rememberCaret}
                onPointerUpCapture={rememberCaret}
            >
                <CanvasResourceMentionTextarea
                    aria-label={t("canvasA.configComposer.editorLabel")}
                    value={prompt}
                    references={references}
                    readOnly={readOnly}
                    actionsRef={editorActions}
                    onChange={updatePrompt}
                    onSubmit={submit}
                    sendOnEnter={false}
                    placeholder={t("canvasA.configComposer.placeholder")}
                    containerClassName="min-h-0 flex-1"
                    className="canvas-node-composer-input thin-scrollbar"
                    style={{ fontSize, lineHeight: 1.6 }}
                    onKeyDown={(event) => {
                        event.stopPropagation();
                        if (!readOnly && event.key === "/" && !simple && !event.nativeEvent.isComposing)
                            requestAnimationFrame(() => {
                                rememberCaret();
                                setPresetsOpen(true);
                            });
                    }}
                />
            </div>
            {!workflow ? (
                <div className="canvas-node-composer-footer">
                    <div className="canvas-node-composer-model">
                        <ModelPicker
                            className="canvas-node-composer-model-trigger"
                            fullWidth
                            variant="creation"
                            config={config}
                            value={config.model}
                            capability={generationMode}
                            requirements={requirements}
                            showSelectedPrice={false}
                            showConfiguredModelName
                            onChange={(model) => !readOnly && onMetadataChange({ model })}
                            onMissingConfig={() => navigateToSettings({ continueCreation: true })}
                        />
                    </div>
                    <div className="canvas-node-composer-send-tools">
                        <SubmitButton className="canvas-node-generate-button" shape="default" size="small" label="提交生成" title={capabilityError || "提交生成"} loading={isRunning} disabled={!isRunning && !submit} onClick={submit} />
                    </div>
                </div>
            ) : null}
        </section>
    );
}
