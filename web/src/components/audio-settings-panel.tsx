import { useId, type ReactNode } from "react";
import { Input, InputNumber, Select } from "antd";
import { ImageSettingsTheme } from "@/components/image-settings-panel";
import {
    audioFormatOptionsForConfig,
    audioSpeedLabel,
    audioVoiceOptionsForConfig,
    isDoubaoAudioConfig,
    isEvoLinkSeedAudioConfig,
    isEvoLinkQwenAudioConfig,
    isMiniMaxSpeechConfig,
    isTack2AIAudioConfig,
    normalizeAudioFormatForConfig,
    normalizeAudioSpeedValue,
    normalizeAudioVoiceForConfig,
} from "@/lib/audio-generation";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasAudioSettingKey } from "@/components/canvas/canvas-audio-settings-popover";
import { canvasReferenceDisplayName, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { CanvasAudioVoiceBinding } from "@/lib/canvas/canvas-audio-voice-bindings";
import { CanvasReferenceAudioPreview } from "@/components/canvas/canvas-reference-audio-preview";

type AudioSettingsPanelProps = {
    config: AiConfig & { audioVoiceBindings?: CanvasAudioVoiceBinding[] };
    referenceAudioLabels?: string[];
    references?: CanvasResourceReference[];
    onBindingsChange?: (bindings: CanvasAudioVoiceBinding[]) => void;
    onConfigChange: (key: CanvasAudioSettingKey, value: string) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    className?: string;
};

export function AudioSettingsPanel({ config, referenceAudioLabels, references = [], onBindingsChange, onConfigChange, theme, showTitle = true, className = "w-[var(--panel-width-compact)] space-y-2" }: AudioSettingsPanelProps) {
    const listId = useId();
    const doubao = isDoubaoAudioConfig(config);
    const catalogAudio = isTack2AIAudioConfig(config) ? modelCapabilityConfigFor(config, config.model || config.audioModel).audio : undefined;
    const evoLinkSeed = isEvoLinkSeedAudioConfig(config);
    const qwenAudio = isEvoLinkQwenAudioConfig(config);
    const miniMax = isMiniMaxSpeechConfig(config);
    const narrowSpeedRange = miniMax || evoLinkSeed || qwenAudio;
    const minSpeed = catalogAudio?.speedMin ?? (narrowSpeedRange ? 0.5 : 0.25);
    const maxSpeed = catalogAudio?.speedMax ?? (narrowSpeedRange ? 2 : 4);
    const voice = normalizeAudioVoiceForConfig(config, config.audioVoice);
    const voices = audioVoiceOptionsForConfig(config);
    const currentVoice = voices.some((item) => item.value === voice) ? voices : [{ value: voice, label: voice || "不指定音色" }, ...voices];
    const formats = audioFormatOptionsForConfig(config);
    const format = normalizeAudioFormatForConfig(config, config.audioFormat);
    const speed = normalizeAudioSpeedValue(config.audioSpeed);
    const selectVoice = (value: string) => onConfigChange("audioVoice", value);
    const referenceVoice = config.audioMode === "unified_edit" && Boolean(referenceAudioLabels?.length);
    const audioReferences = references.filter((reference) => reference.active && reference.kind === "audio");
    const characterReferences = references.filter((reference) => reference.active && reference.kind === "character");
    const activeAudioMode = config.audioMode === "tts" || config.audioMode === "unified_edit" ? config.audioMode : referenceAudioLabels?.length ? "unified_edit" : "tts";
    const speedPresets = ["0.75", "1", "1.25", "1.5"].filter((value) => Number(value) >= minSpeed && Number(value) <= maxSpeed).map((value) => ({ value, label: audioSpeedLabel(value) }));
    const inlineFormatGroup = formats.length > 0 && formats.length <= 3;
    const modeControl = (
        <fieldset className="min-w-[140px] flex-1 space-y-1">
            <legend className="text-[var(--fs-caption)] font-semibold">模式</legend>
            <AudioOptionGroup
                ariaLabel="音频生成模式"
                value={activeAudioMode}
                theme={theme}
                options={[
                    { label: "朗读", value: "tts" },
                    { label: "配音", value: "unified_edit" },
                ]}
                onChange={(value) => onConfigChange("audioMode", value)}
            />
        </fieldset>
    );
    const formatControl =
        formats.length > 0 ? (
            <fieldset className={inlineFormatGroup ? "min-w-[140px] flex-1 space-y-1" : "space-y-1"}>
                <legend className="text-[var(--fs-caption)] font-semibold">音频格式</legend>
                <AudioOptionGroup ariaLabel="音频格式" value={format} theme={theme} options={formats} onChange={(value) => onConfigChange("audioFormat", value)} />
            </fieldset>
        ) : null;
    return (
        <ImageSettingsTheme theme={theme}>
            <section className={className} style={{ color: theme.node.text }} onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()} aria-label="音频生成参数">
                {showTitle ? <h3 className="text-[var(--fs-ui)] font-semibold">音频设置</h3> : null}
                {inlineFormatGroup ? (
                    <div className="flex flex-wrap items-start gap-2">
                        {modeControl}
                        {formatControl}
                    </div>
                ) : (
                    modeControl
                )}
                {referenceVoice && characterReferences.length && onBindingsChange ? (
                    <fieldset className="space-y-1">
                        <legend className="text-[var(--fs-caption)] font-semibold">
                            角色音色对应 <span className="font-normal opacity-65">仅本次生成</span>
                        </legend>
                        {characterReferences.map((character) => {
                            const audioNodeId = config.audioVoiceBindings?.find((binding) => binding.characterNodeId === character.nodeId)?.audioNodeId || "";
                            const boundAudio = audioReferences.find((audio) => audio.nodeId === audioNodeId);
                            return (
                                <div key={character.nodeId} className="grid grid-cols-[minmax(48px,96px)_28px_minmax(0,1fr)] items-center gap-2 text-[var(--fs-ui)]">
                                    <span className="truncate" title={character.title}>
                                        {character.title || character.label}
                                    </span>
                                    <div className="flex w-7 items-center justify-center">{boundAudio ? <CanvasReferenceAudioPreview reference={boundAudio} compact buttonOnly /> : null}</div>
                                    <Select
                                        aria-label={`${character.title || character.label}的参考音频`}
                                        size="small"
                                        className="min-w-0 w-full"
                                        value={boundAudio?.nodeId}
                                        placeholder="选择参考音频"
                                        options={audioReferences.map((audio) => ({ value: audio.nodeId, label: canvasReferenceDisplayName(audio) }))}
                                        onChange={(value) => onBindingsChange([...(config.audioVoiceBindings || []).filter((binding) => binding.characterNodeId !== character.nodeId), { characterNodeId: character.nodeId, audioNodeId: value }])}
                                    />
                                    {!boundAudio && audioNodeId ? (
                                        <span role="alert" className="col-span-3 text-[var(--fs-caption)]">
                                            引用已失效，请重新选择参考音频
                                        </span>
                                    ) : null}
                                </div>
                            );
                        })}
                    </fieldset>
                ) : null}
                <fieldset className="space-y-1">
                    <legend className="text-[var(--fs-caption)] font-semibold">音色</legend>
                    {referenceVoice ? (
                        <p className="text-[var(--fs-caption)] leading-5" style={{ color: theme.node.muted }}>
                            当前使用参考音色：{referenceAudioLabels!.join("、")}。可用 @音频编号或上方角色对应指定音色；本次不使用音色 ID。
                        </p>
                    ) : evoLinkSeed ? (
                        <p className="text-[var(--fs-caption)] leading-5" style={{ color: theme.node.muted }}>
                            可连接最多 3 段参考音频；不连接时按提示词生成。参考音频将随本次任务发送给 EvoLink，不创建永久音色 ID。
                        </p>
                    ) : doubao ? (
                        <>
                            <p className="text-[var(--fs-caption)] leading-5" style={{ color: theme.node.muted }}>
                                无参考素材时按提示词生成；可连接最多 3 段音频或 1 张图片，图片与音频不能混用。
                            </p>
                            <Input size="small" aria-label="豆包音色 ID" value={voice} allowClear placeholder="留空按提示词生成，或输入可用的音色 ID" onChange={(event) => selectVoice(event.target.value.trim())} />
                            {referenceAudioLabels !== undefined ? (
                                <p className="text-[var(--fs-caption)] leading-5" style={{ color: theme.node.muted }}>
                                    {config.audioMode === "unified_edit" ? "请连接参考音频后生成配音。" : "文本朗读使用所选音色；已连接的参考音频不参与本次生成。"}
                                </p>
                            ) : null}
                            <p className="text-[var(--fs-caption)] leading-5" style={{ color: theme.node.muted }}>
                                仅填写当前模型已开通的音色或复刻音色 ID；不自动套用旧版音色列表。图片参考模式不使用此音色。
                            </p>
                        </>
                    ) : (
                        <>
                            <Input size="small" aria-label="渠道音色 ID" value={qwenAudio ? voice : config.audioVoice || ""} list={listId} placeholder="输入渠道音色 ID" onChange={(event) => selectVoice(event.target.value)} />
                            <datalist id={listId}>
                                {currentVoice.map((item) => (
                                    <option value={item.value} key={item.value}>
                                        {item.label}
                                    </option>
                                ))}
                            </datalist>
                            <AudioOptionGroup
                                ariaLabel="常用音色"
                                value={voice}
                                theme={theme}
                                options={currentVoice}
                                className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,68px),1fr))] gap-1"
                                onChange={selectVoice}
                            />
                        </>
                    )}
                </fieldset>
                {inlineFormatGroup ? null : formatControl}
                {referenceVoice ? (
                    <p className="text-[var(--fs-caption)] leading-5" style={{ color: theme.node.muted }}>
                        参考音色模式请在提示词中描述语速和停顿；当前反代不使用语速倍率参数。
                    </p>
                ) : !catalogAudio || catalogAudio.speedSupported ? (
                    <fieldset className="space-y-1">
                        <legend className="text-[var(--fs-caption)] font-semibold">语速</legend>
                        <div className="flex items-center gap-1.5">
                            {speedPresets.length ? <AudioOptionGroup ariaLabel="常用语速" value={speed} theme={theme} options={speedPresets} className="grid min-w-0 flex-1 grid-flow-col auto-cols-fr gap-1" onChange={(value) => onConfigChange("audioSpeed", value)} /> : null}
                            <InputNumber
                                size="small"
                                aria-label="自定义语速"
                                min={minSpeed}
                                max={maxSpeed}
                                step={0.05}
                                value={Number(speed)}
                                className={speedPresets.length ? "w-20 shrink-0 tabular-nums" : "w-full tabular-nums"}
                                onChange={(value) => {
                                    if (value !== null) onConfigChange("audioSpeed", normalizeAudioSpeedValue(String(value)));
                                }}
                            />
                        </div>
                        {doubao ? (
                            <p className="text-[var(--fs-caption)] leading-5" style={{ color: theme.node.muted }}>
                                1x 为正常语速。情绪克制、低声不等于慢速；提示词也不要重复要求放慢或拖长尾音。
                            </p>
                        ) : null}
                    </fieldset>
                ) : null}
                {evoLinkSeed ? (
                    <p className="text-[var(--fs-caption)] leading-5" style={{ color: theme.node.muted }}>
                        在画布连接参考音频，提示词写清要说的台词与语气。第 1 段参考音频在提示词中写作 @audio1；未写时系统会自动补上。当前插件仅支持参考音频。
                    </p>
                ) : qwenAudio ? (
                    <label className="flex flex-col gap-1 text-[var(--fs-caption)] font-semibold">
                        声音指令（可选）
                        <Input.TextArea aria-label="声音指令" rows={2} value={config.audioInstructions || ""} placeholder="例如：用自然、平静的语气说" onChange={(event) => onConfigChange("audioInstructions", event.target.value)} />
                        <span className="font-normal leading-5" style={{ color: theme.node.muted }}>
                            提示词只写要朗读的文本。可填写系统音色或已有的自定义音色 ID；自定义音色由独立的 Voice Enrollment 接口创建，有效期由 EvoLink 控制。
                        </span>
                    </label>
                ) : doubao ? (
                    <details className="space-y-1 text-[var(--fs-caption)]" style={{ color: theme.node.muted }}>
                        <summary className="cursor-pointer font-medium">豆包提示词写法</summary>
                        <p className="leading-5">在节点的提示词输入框中写声音要求和台词，不是在这里填写。以下为写法建议，效果需试听确认。</p>
                        <p className="leading-5">建议结构：说话方式 + 情绪与节奏 + 要说的原文。默认自然语速、停顿简短，避免堆叠“缓慢、舒缓、娓娓道来”等要求。</p>
                        <p className="leading-5">例如：用自然、亲切的语气说，正常语速，句间短暂停顿，不拖尾音。只说：“大家好，欢迎来到乐见画布。”</p>
                        <p className="leading-5">参考音频：连接素材后使用 @Audio1、@Audio2、@Audio3，编号与参考顺序对应。例如：参考 @Audio1 的音色，以正常语速说：“我们出发吧。”</p>
                        <p className="leading-5">参考图片：最多连接 1 张图片，写清要说的台词；不要与参考音频混用。</p>
                        <p className="leading-5">当前豆包协议没有独立发送声音指令、语言和方言参数；这些要求写入节点提示词，不保证每项都能精确执行。</p>
                    </details>
                ) : miniMax ? (
                    <p className="text-[var(--fs-caption)] leading-5" style={{ color: theme.node.muted }}>
                        MiniMax 按输入文本与音色 ID 合成语音；如需复刻音色，可在音色栏填写账号已有的复刻音色 ID。
                    </p>
                ) : !catalogAudio || catalogAudio.instructionsSupported ? (
                    <label className="flex flex-col gap-1 text-[var(--fs-caption)] font-semibold">
                        声音指令
                        <Input.TextArea aria-label="声音指令" rows={2} value={config.audioInstructions || ""} placeholder="例如：自然、温暖的旁白" onChange={(event) => onConfigChange("audioInstructions", event.target.value)} />
                    </label>
                ) : null}
            </section>
        </ImageSettingsTheme>
    );
}

function AudioOptionGroup({
    ariaLabel,
    value,
    options,
    theme,
    className = "grid grid-flow-col auto-cols-fr gap-1",
    onChange,
}: {
    ariaLabel: string;
    value: string;
    options: ReadonlyArray<{ label: ReactNode; value: string }>;
    theme: CanvasTheme;
    className?: string;
    onChange: (value: string) => void;
}) {
    return (
        <div role="group" aria-label={ariaLabel} className={className}>
            {options.map((option) => {
                const selected = value === option.value;
                return (
                    <button
                        key={option.value}
                        type="button"
                        aria-pressed={selected}
                        className="flex h-7 min-w-0 cursor-pointer items-center justify-center rounded-[var(--r-md)] border px-2 text-center text-[var(--fs-ui)] font-medium leading-tight tabular-nums aria-pressed:font-semibold enabled:hover:border-current/40 focus-visible:outline-2 focus-visible:outline-offset-2"
                        style={{
                            background: selected ? theme.toolbar.activeBg : "transparent",
                            color: theme.node.text,
                            borderColor: selected ? theme.node.activeStroke : theme.node.edge,
                            outlineColor: theme.node.activeStroke,
                        }}
                        onClick={() => onChange(option.value)}
                    >
                        <span className="min-w-0 truncate">{option.label}</span>
                    </button>
                );
            })}
        </div>
    );
}
