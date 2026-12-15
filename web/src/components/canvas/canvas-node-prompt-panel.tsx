import { mediaSettingIssues } from "@/lib/media-settings";
import { modelCapabilityConfigFor, videoDraftCapabilityFor, videoProfileForOperation, type VideoCapabilityConfig } from "@/lib/model-capabilities";
import { App } from "antd";
import { SubmitButton } from "@/components/ui/base/buttons/submit-button";
import { AppModal } from "@/components/ui/product/app-modal";
import { Tooltip } from "@/components/ui/base/tooltip";
import { AntTooltip } from "@/components/ui/base/tooltip/ant-tooltip";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { FileText, Frame, LoaderCircle, Maximize2, Minus, PenLine, PictureInPicture2, Plus, Table2, Video, X, type IconComponent } from "@/components/ui/icons";
import { useTranslation } from "react-i18next";

import { ModelPicker } from "@/components/model-picker";
import { WorkspaceCreditGiftMark } from "@/components/layout/workspace-credit-gift-mark";
import { modelOptionName, resolveModelChannel, resolveModelRequestConfig, useEffectiveConfig } from "@/stores/use-config-store";
import { canonicalGenerationMetadata, nodeGenerationPrompt } from "@/lib/canvas/generation-contract";
import { PROMPT_EDITOR_VIEWPORT_MARGIN } from "@/lib/canvas/canvas-prompt-editor-size";
import { useCanvasPromptPreferencesStore } from "@/stores/canvas/use-canvas-prompt-preferences-store";
import { CanvasPromptFontSizeControl } from "./canvas-prompt-font-size-control";
import { requestCreditCost } from "@/constant/credits";
import { canvasComposerStyle, canvasThemes } from "@/lib/canvas-theme";
import { modelQuoteDescription, modelQuoteRequest } from "@/lib/model-pricing";
import { formatCreditQuote } from "@/lib/credit-format";
import { modelCompatibilityError, modelRequestOptions, type ModelRequirements } from "@/lib/model-selection";
import { formatBytes } from "@/lib/image-utils";
import {
    VIDEO_ALL_EMPTY_ISSUE,
    VIDEO_EXTEND_EMPTY_ISSUE,
    VIDEO_FRAME_MEDIA_ISSUE,
    canvasVideoFrameIssue,
    canvasVideoFrameNodeIds,
    canvasVideoModelEditOperation,
    canvasVideoModelModeIssue,
    canvasVideoModeForModelSwitch,
    canvasVideoModesForModel,
    canvasVideoOperation,
    canvasVideoReferenceMode,
    isIncompatibleVideoFrameMedia,
    isVideoFrameReferenceMode,
    usesProjectedVideoReferences,
    videoFrameMentionIssue,
    videoReferenceOperation,
} from "@/lib/canvas/canvas-video-reference-mode";
import { tencentVideoEditDurationError, videoRemakeInputIssue } from "@/lib/canvas/canvas-video-regeneration";
import { useGenerationBatchLimit, batchQuoteTotal } from "@/lib/generation-batch-limit";
import { getGenerationCount } from "@/lib/canvas/canvas-project-generation";
import type { ImageDimensions } from "@/lib/canvas/canvas-reference-image-size";
import { navigateToSettings } from "@/lib/settings-navigation";
import { useActiveTheme } from "@/stores/use-theme-store";
import { useUserStore } from "@/stores/use-user-store";
import { CanvasCameraControlPopover } from "./canvas-camera-control-popover";
import { CanvasComposerSelect } from "./canvas-composer-select";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { CanvasAudioSettingsPopover } from "./canvas-audio-settings-popover";
import { buildAssetMentionReferences, canvasPromptAssetMentionIds, canvasReferenceDisplayName } from "@/lib/canvas/canvas-resource-references";
import { splitMentionText } from "./canvas-mention-editable";
import { useAssetStore } from "@/stores/use-asset-store";
import { canvasAudioVoiceBindings } from "@/lib/canvas/canvas-audio-voice-bindings";
import { CanvasResourceMentionTextarea, type CanvasResourceMentionTextareaActions } from "./canvas-resource-mention-textarea";
import { CanvasVideoSettingsPopover } from "./canvas-video-settings-popover";
import { CanvasVideoPromptTools } from "./canvas-video-prompt-tools";
import { CanvasPresetPicker, type CanvasPromptPreset } from "./canvas-preset-picker";
import { CanvasNineGridPicker } from "./canvas-nine-grid-picker";
import { getNineGridMenuItems } from "./canvas-image-toolbar-tools";
import { CanvasChooseImageStylePicker } from "./canvas-choose-image-style-picker";
import { CanvasChooseEffectPicker } from "./canvas-choose-effect-picker";
import { CanvasChooseMotionPicker } from "./canvas-choose-motion-picker";
import { CanvasPortraitTexturePopover } from "./canvas-portrait-texture-popover";
import { CanvasPromptOptimizerDrawer } from "./canvas-prompt-optimizer-drawer";
import { CanvasNodeType, type CanvasGenerationMode, type CanvasNodeData, type CanvasNodeMetadata, type CanvasVideoFrameKey, type CanvasVideoReferenceMode, type CanvasWorkspaceMode } from "@/types/canvas";
import {
    applyToolMention,
    removeToolMentions,
    autoMentionCanvasResourceReferences,
    buildToolMentionReference,
    canvasResourceMentionToken,
    normalizeCanvasNodeMentionTokens,
    parseToolMentionTokens,
    type CanvasResourceReference,
} from "@/lib/canvas/canvas-resource-references";
import { promptOptimizerPlugin, PROMPT_OPTIMIZER_PLUGIN_ID } from "@/lib/plugins/builtin/prompt-optimizer";
import { createPluginHostContext } from "@/services/plugin-host";
import { usePluginStore } from "@/stores/use-plugin-store";
import { useResolvedCanvasResourceReferences } from "./use-resolved-canvas-resource-references";
import { quoteModel, type LogicalModelQuote } from "@/services/api/logical-models";
import { ConnectedReferenceShelf, ReferenceToolsPopover } from "./canvas-node-prompt-references";
import { PromptModalResizeHandle, PromptResizeHandle, clampExpandedModalSize, clampPromptHeight, promptEditorBounds } from "./canvas-node-prompt-resize";
import { audioConfigPatch, buildNodeConfig, defaultMode, modeDisplayName, promptPlaceholder, videoConfigPatch } from "./canvas-node-prompt-config";

export { buildNodeConfig } from "./canvas-node-prompt-config";

export type CanvasNodeGenerationMode = CanvasGenerationMode;

type CanvasNodePromptPanelProps = {
    projectId: string;
    node: CanvasNodeData;
    isRunning: boolean;
    onPromptChange: (nodeId: string, prompt: string) => boolean | void;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onGenerate: (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string) => void;
    mentionReferences?: CanvasResourceReference[];
    onAddReference?: (nodeId: string, reference: CanvasResourceReference) => CanvasResourceReference | undefined;
    onRemoveReference?: (nodeId: string, reference: CanvasResourceReference) => void;
    onReorderReferences?: (nodeId: string, orderedNodeIds: string[]) => void;
    onReplaceReference?: (nodeId: string, oldReference: CanvasResourceReference, sourceNodeId: string) => void;
    onReplaceReferenceFiles?: (nodeId: string, oldReference: CanvasResourceReference, files: File[]) => void;
    onUploadReference?: (nodeId: string, file: File, frame?: CanvasVideoFrameKey) => Promise<void>;
    onUploadRemakeImage?: () => void;
    onClose?: () => void;
    onNodeMouseDown?: (event: ReactPointerEvent, nodeId: string) => void;
    onImageSettingsOpenChange?: (open: boolean) => void;
    workspaceMode?: CanvasWorkspaceMode;
    onListGenerate?: (nodeId: string, prompt: string) => void;
    /** 第一张上游参考图的尺寸；图片尺寸未由用户选择时按它的比例显示和生成。 */
    referenceImageSize?: ImageDimensions;
};

export type CanvasTheme = (typeof canvasThemes)[keyof typeof canvasThemes];

const PROMPT_REFERENCE_SHELF_HEIGHT = 56;
const PROMPT_FRAME_SHELF_HEIGHT = 64;
const PROMPT_EDITOR_MODAL_DEFAULT_WIDTH = 1260;
const PROMPT_EDITOR_MODAL_DEFAULT_HEIGHT = 680;
const imagePresetMenuItems = getNineGridMenuItems();

const VIDEO_MODE_SPARKLE_PATH = "M17.5 2.5 18.35 4.9 20.75 5.75l-2.4.85-.85 2.4-.85-2.4-2.4-.85 2.4-.85Z";
const VIDEO_MODE_CORNER_FRAME_PATH = "M12.5 4H7.5A3.5 3.5 0 0 0 4 7.5v9A3.5 3.5 0 0 0 7.5 20h9a3.5 3.5 0 0 0 3.5-3.5v-4.5";

function createVideoModeIcon(children: ReactNode): IconComponent {
    const ModeIcon: IconComponent = ({ className, size = 16, ...props }) => (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={className} {...props}>
            {children}
        </svg>
    );
    return ModeIcon;
}

const VIDEO_MODE_ICONS: Record<CanvasVideoReferenceMode, IconComponent> = {
    text: createVideoModeIcon(
        <>
            <rect x="3.5" y="3.5" width="17" height="17" rx="3.5" />
            <path d="M8.75 8.75h6.5M12 8.75v6.75" />
        </>,
    ),
    all: createVideoModeIcon(
        <>
            <path d={VIDEO_MODE_CORNER_FRAME_PATH} />
            <path d={VIDEO_MODE_SPARKLE_PATH} fill="currentColor" stroke="none" />
        </>,
    ),
    image: createVideoModeIcon(
        <>
            <rect x="3.5" y="3.5" width="17" height="17" rx="3.5" />
            <circle cx="9" cy="9" r="1.4" />
            <path d="m20.2 15.6-4.1-4.1a1.5 1.5 0 0 0-2.1 0L6.8 18.7" />
        </>,
    ),
    frames: createVideoModeIcon(
        <>
            <path d="M9 6.2 5.9 7a2.5 2.5 0 0 0-1.8 3l2 7.6a2.5 2.5 0 0 0 3 1.8l1.4-.35" />
            <rect x="10" y="4.25" width="10" height="13.5" rx="2.5" />
        </>,
    ),
    edit: createVideoModeIcon(
        <>
            <path d={VIDEO_MODE_CORNER_FRAME_PATH} />
            <path d="M10.2 9.4v5.2L14.6 12Z" />
            <path d={VIDEO_MODE_SPARKLE_PATH} fill="currentColor" stroke="none" />
        </>,
    ),
    extend: createVideoModeIcon(
        <>
            <path
                fill="currentColor"
                stroke="none"
                fillRule="evenodd"
                clipRule="evenodd"
                d="M7.5 4h5.5v4.5a1.5 1.5 0 0 0 1.5 1.5H20v6.5A3.5 3.5 0 0 1 16.5 20h-9A3.5 3.5 0 0 1 4 16.5v-9A3.5 3.5 0 0 1 7.5 4Zm1.5 4.2a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm-2.6 9.3h11.2l-3.5-4.2a1 1 0 0 0-1.52-.02L10.3 16l-1.35-1.5a.9.9 0 0 0-1.35.02L6.4 17.5Z"
            />
            <path d={VIDEO_MODE_SPARKLE_PATH} fill="currentColor" stroke="none" />
        </>,
    ),
};

function summarizeReferences(references: CanvasResourceReference[], hasPrompt: boolean) {
    const videos = references.filter((item) => item.kind === "video");
    return {
        textCount: Number(hasPrompt) + references.filter((item) => item.kind === "text").length,
        imageCount: references.filter((item) => item.kind === "image").length,
        videoCount: videos.length,
        audioCount: references.filter((item) => item.kind === "audio").length,
        characterCount: references.filter((item) => item.kind === "character").length,
        videoDurationsMs: videos.map((item) => item.durationMs ?? 0),
    };
}

export function CanvasNodePromptPanel({
    projectId,
    node,
    isRunning,
    onPromptChange,
    onConfigChange,
    onGenerate,
    mentionReferences = [],
    onAddReference,
    onRemoveReference,
    onReorderReferences,
    onReplaceReference,
    onReplaceReferenceFiles,
    onUploadReference,
    onUploadRemakeImage,
    onClose,
    onNodeMouseDown,
    onImageSettingsOpenChange,
    workspaceMode = "professional",
    onListGenerate,
    referenceImageSize,
}: CanvasNodePromptPanelProps) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const globalConfig = useEffectiveConfig();
    const fontSize = useCanvasPromptPreferencesStore((state) => state.fontSize);
    const themeName = useActiveTheme();
    const theme = canvasThemes[themeName];
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    // 画布节点选几张等于拆几单，上限按账号同时任务数。
    const batchLimit = useGenerationBatchLimit();
    const promptOptimizerInstallation = usePluginStore((state) => state.installations.find((item) => item.manifest.id === PROMPT_OPTIMIZER_PLUGIN_ID));
    const promptOptimizerEnabled = usePluginStore((state) => state.pluginStates[PROMPT_OPTIMIZER_PLUGIN_ID]?.effectiveEnabled ?? Boolean(state.installations.find((item) => item.manifest.id === PROMPT_OPTIMIZER_PLUGIN_ID)?.enabled));
    const simpleMode = workspaceMode === "simple";
    const mode = defaultMode(node.type);
    const showPromptTemplates = !simpleMode && mode !== "image";
    node = { ...node, metadata: canonicalGenerationMetadata(node, mode) };
    const hasTextContent = node.type === CanvasNodeType.Text && Boolean(node.metadata?.content?.trim());
    const hasImageContent = node.type === CanvasNodeType.Image && Boolean(node.metadata?.content);
    const savedPrompt = nodeGenerationPrompt(node);
    const [prompt, setPrompt] = useState(savedPrompt);
    const promptRef = useRef(savedPrompt);
    const promptEditorActionsRef = useRef<CanvasResourceMentionTextareaActions | null>(null);
    const expandedPromptEditorActionsRef = useRef<CanvasResourceMentionTextareaActions | null>(null);
    const referenceInputRef = useRef<HTMLInputElement>(null);
    const videoReferenceFrameRef = useRef<CanvasVideoFrameKey | undefined>(undefined);
    const [uploadingReference, setUploadingReference] = useState(false);
    const [presetOpen, setPresetOpen] = useState(false);
    const [expandedPresetOpen, setExpandedPresetOpen] = useState(false);
    const [nineGridOpen, setNineGridOpen] = useState(false);
    const [expandedNineGridOpen, setExpandedNineGridOpen] = useState(false);
    const [styleToolOpen, setStyleToolOpen] = useState(false);
    const [expandedStyleToolOpen, setExpandedStyleToolOpen] = useState(false);
    const [effectToolOpen, setEffectToolOpen] = useState(false);
    const [expandedEffectToolOpen, setExpandedEffectToolOpen] = useState(false);
    const [motionToolOpen, setMotionToolOpen] = useState(false);
    const [expandedMotionToolOpen, setExpandedMotionToolOpen] = useState(false);
    const [expandedPromptOpen, setExpandedPromptOpen] = useState(false);
    const [expandedModalSize, setExpandedModalSize] = useState<{ width: number; height: number } | null>(null);
    const expandedModalRef = useRef<HTMLDivElement>(null);
    const [manualPromptHeight, setManualPromptHeight] = useState<number | null>(null);
    const [promptOptimizerOpen, setPromptOptimizerOpen] = useState(false);
    const [autoLinkEnabled, setAutoLinkEnabled] = useState(true);
    const resolvedMentionReferences = useResolvedCanvasResourceReferences(mentionReferences, { projectId });
    const promptToolReferences = useMemo(() => parseToolMentionTokens(prompt).map(({ toolId, label, type, icon }) => buildToolMentionReference(toolId, label, type, icon)), [prompt]);
    const textareaReferences = useMemo(() => {
        if (!promptToolReferences.length) return resolvedMentionReferences;
        const existingIds = new Set(resolvedMentionReferences.map((r) => r.id));
        const extras = promptToolReferences.filter((r) => !existingIds.has(r.id));
        return extras.length ? [...resolvedMentionReferences, ...extras] : resolvedMentionReferences;
    }, [resolvedMentionReferences, promptToolReferences]);
    // 当前提示词持有的九宫格工具图标，用于触发按钮回显已选工具。
    const activeNineGridTool = useMemo(() => parseToolMentionTokens(prompt).find((tool) => tool.type === "nine_grid"), [prompt]);
    const activeNineGridIcon = activeNineGridTool?.icon ?? "Grid3x3";
    const selectedPresetPlaceholder = mode === "image" ? imagePresetMenuItems.find((item) => item.toolId === activeNineGridTool?.toolId)?.placeholder : undefined;
    const activeStyleTool = parseToolMentionTokens(prompt).find((t) => t.type === "style");
    const activeEffectTool = parseToolMentionTokens(prompt).find((t) => t.type === "effect");
    // 当前提示词持有的运镜工具标签（可多个），用于运镜按钮回显与菜单高亮。
    const activeMotionTools = useMemo(() => parseToolMentionTokens(prompt).filter((tool) => tool.type === "motion"), [prompt]);
    const activeMotionTool = activeMotionTools[0];
    const normalizedSavedPrompt = useMemo(() => normalizeCanvasNodeMentionTokens(savedPrompt, mentionReferences), [mentionReferences, savedPrompt]);
    const activeReferences = resolvedMentionReferences.filter((item) => item.active && item.kind !== "skill" && item.kind !== "tool");
    const assetIds = useMemo(() => (mode === "video" ? canvasPromptAssetMentionIds(prompt) : []), [mode, prompt]);
    const assets = useAssetStore((state) => (assetIds.length ? state.assets : undefined));
    const mentionedAssets = useMemo(() => (assets ? buildAssetMentionReferences(assets.filter((asset) => assetIds.includes(asset.id))) : []), [assets, assetIds]);
    const mediaMentions = mode === "video" && prompt.includes("@") ? splitMentionText(prompt, [...activeReferences, ...mentionedAssets]).flatMap((part) => (part.type === "mention" && part.reference.kind !== "text" ? [part.reference] : [])) : [];
    const inputReferences = mode === "video" ? [...activeReferences.filter((item) => item.nodeId !== node.id || mediaMentions.includes(item)), ...mentionedAssets] : activeReferences;
    const hasMedia = inputReferences.some((item) => item.kind !== "text");
    const hasVideoInput = inputReferences.some((item) => item.kind === "video");
    const hasVisualReference = inputReferences.some((item) => item.kind === "image" || item.kind === "video" || item.kind === "character");
    const hasAudioReference = inputReferences.some((item) => item.kind === "audio");
    const hasVideoConnection = activeReferences.some((item) => item.nodeId !== node.id && item.kind === "video");
    const canUseTableMode = mode === "text" && Boolean(onListGenerate) && activeReferences.some((item) => item.nodeId !== node.id && (item.kind === "image" || item.kind === "video"));
    const isTableMode = canUseTableMode && Boolean(node.metadata?.listMode);
    const videoMode = canvasVideoReferenceMode(node, hasMedia, hasVideoConnection);
    const hasIncompatibleFrameMedia = inputReferences.some((item) => isIncompatibleVideoFrameMedia(item.kind));
    const imageModeLimitIssue = inputReferences.filter((item) => item.kind === "image").length > 1 ? "图生视频只支持一张首帧图片，请移除多余图片或切换模式。" : "";
    const showFrameSlots = isVideoFrameReferenceMode(videoMode);
    const videoFrameOptions = activeReferences.filter((item) => item.kind === "image");
    const frameIds = canvasVideoFrameNodeIds(node.metadata, videoMode);
    const startFrameId = node.metadata?.videoStartFrameNodeId;
    const endFrameId = videoMode === "frames" ? node.metadata?.videoEndFrameNodeId : undefined;
    const canMentionFrameReference = useCallback((item: CanvasResourceReference) => item.kind === "text" || item.kind === "skill" || (item.kind === "image" && (item.nodeId === startFrameId || item.nodeId === endFrameId)), [startFrameId, endFrameId]);
    const shelfReferences =
        videoMode === "text"
            ? resolvedMentionReferences.filter((item) => item.kind === "text" || item.kind === "skill" || item.kind === "tool")
            : showFrameSlots
              ? resolvedMentionReferences.filter((item) => item.kind !== "image" || !frameIds.includes(item.nodeId))
              : videoMode === "edit" || videoMode === "extend"
                ? resolvedMentionReferences.filter((item) => item.kind !== "audio")
                : resolvedMentionReferences;
    const usedReferences =
        videoMode === "text" || showFrameSlots
            ? inputReferences.filter((item) => item.kind === "text" || (showFrameSlots && item.kind === "image" && frameIds.includes(item.nodeId)))
            : videoMode === "edit" || videoMode === "extend"
              ? inputReferences.filter((item) => item.kind !== "audio")
              : inputReferences;
    const inputSummary = {
        ...summarizeReferences(usedReferences, Boolean(prompt.trim())),
        videoImageRoles: videoMode
            ? usedReferences.filter((item) => item.kind === "image").map((item) => (showFrameSlots && item.nodeId === startFrameId ? "first_frame" : showFrameSlots && item.nodeId === endFrameId ? "last_frame" : "reference_image"))
            : undefined,
    };
    const availableInputSummary = usedReferences === inputReferences ? inputSummary : summarizeReferences(inputReferences, Boolean(prompt.trim()));
    const videoOperation = mode === "video" ? canvasVideoOperation(node, inputSummary) : undefined;
    const requirements: ModelRequirements = {
        capability: mode,
        input: inputSummary,
        videoOperation,
        videoSeconds: mode === "video" ? (node.metadata?.seconds ?? globalConfig.videoSeconds) : undefined,
        options: modelRequestOptions(
            {
                ...globalConfig,
                size: node.metadata?.size || globalConfig.size,
                quality: node.metadata?.quality || globalConfig.quality,
                count: String(node.metadata?.count || globalConfig.count),
                transparentBackground: node.metadata?.transparentBackground || globalConfig.transparentBackground,
                videoSeconds: node.metadata?.seconds ?? globalConfig.videoSeconds,
                vquality: node.metadata?.vquality || globalConfig.vquality,
                videoGenerateAudio: node.metadata?.generateAudio ?? globalConfig.videoGenerateAudio,
                videoWatermark: node.metadata?.watermark ?? globalConfig.videoWatermark,
                audioVoice: node.metadata?.audioVoice ?? globalConfig.audioVoice,
                audioFormat: node.metadata?.audioFormat || globalConfig.audioFormat,
                audioSpeed: node.metadata?.audioSpeed || globalConfig.audioSpeed,
            },
            mode,
        ),
    };
    const config = buildNodeConfig(globalConfig, node, mode, requirements, referenceImageSize);
    const isTencentVideo = Boolean(videoMode) && resolveModelRequestConfig(config, config.model).interfaceType === "tencent-vod-vs";
    const tencentVideoEdit = videoMode === "edit" && isTencentVideo;
    const editSourceDuration = isTencentVideo && availableInputSummary.videoCount === 1 ? (availableInputSummary.videoDurationsMs?.[0] ?? 0) : 0;
    const editSourceIssue = isTencentVideo && availableInputSummary.videoCount > 1 ? "腾讯视频编辑一次只能使用一段原片，请移除多余的视频。" : editSourceDuration > 0 ? tencentVideoEditDurationError(editSourceDuration) : "";
    const editSourceSeconds = tencentVideoEdit && editSourceDuration > 0 && !editSourceIssue ? String(Math.ceil(editSourceDuration / 1000)) : undefined;
    const resolvedOptions = modelRequestOptions(config, mode);
    const resolvedRequirements: ModelRequirements = {
        ...requirements,
        options: tencentVideoEdit ? { ...resolvedOptions, size: "adaptive", videoSeconds: editSourceSeconds } : resolvedOptions,
        videoSeconds: tencentVideoEdit ? editSourceSeconds : mode === "video" ? config.videoSeconds : undefined,
    };
    const videoProfile = mode === "video" ? modelCapabilityConfigFor(config, config.model).video : undefined;
    const imageToVideoProfile = videoProfile ? videoProfileForOperation(videoProfile, "image_to_video") : undefined;
    const frameImageMaxBytes = imageToVideoProfile?.references.maxImageBytes ?? 0;
    const supportedVideoModes = canvasVideoModesForModel(config.model ? videoProfile : undefined);
    const needsVideoEditModel = videoMode === "edit" && !canvasVideoModelEditOperation(videoProfile);
    const promptOptimizerProvider = useMemo(() => {
        if (!promptOptimizerEnabled || !promptOptimizerInstallation || !promptOptimizerPlugin.createPromptOptimizer) return null;
        return promptOptimizerPlugin.createPromptOptimizer(createPluginHostContext(promptOptimizerPlugin, promptOptimizerInstallation, globalConfig));
    }, [globalConfig, promptOptimizerEnabled, promptOptimizerInstallation]);
    // 张数是拆单数，上限与执行链路的 getGenerationCount 保持一致。
    const generationCount = getGenerationCount(config.count);
    const videoBatchMax = config.videoDraftMode ? 1 : Math.min(4, batchLimit);
    const videoGenerationCount = Math.max(1, Math.min(videoBatchMax, Math.floor(Number(node.metadata?.videoCount) || 1)));
    const batchCount = mode === "image" ? generationCount : mode === "video" ? videoGenerationCount : 1;
    const priceChannel = resolveModelChannel(config, config.model);
    const configuredCredits = requestCreditCost({
        channelMode: priceChannel.scope === "system" ? "remote" : "local",
        modelCosts: priceChannel.modelCosts,
        model: modelOptionName(config.model),
        count: batchCount,
        seconds: mode === "video" ? config.videoSeconds : 1,
        capability: mode,
        config,
        requirements: resolvedRequirements,
    });
    // 服务端按单任务报价，图片/视频按每单 1 个询价，显示时再乘实际单数。
    const quoteRequirements: ModelRequirements = mode === "image" || mode === "video" ? { ...resolvedRequirements, options: { ...resolvedRequirements.options, count: 1 } } : resolvedRequirements;
    const quoteRequest = needsVideoEditModel || (tencentVideoEdit && !editSourceSeconds) ? undefined : modelQuoteRequest(config, config.model, mode, quoteRequirements);
    const quoteRequestKey = JSON.stringify(quoteRequest || null);
    const [quoteResult, setQuoteResult] = useState<{ requestKey: string; quote: LogicalModelQuote | null } | null>(null);
    const currentQuote = quoteResult?.requestKey === quoteRequestKey ? quoteResult : null;
    const routeQuote = creditsEnabled ? currentQuote?.quote : undefined;
    const costPending = creditsEnabled && Boolean(quoteRequest) && !currentQuote;
    const credits = routeQuote ? batchQuoteTotal(routeQuote.amountMicrocredits, batchCount) : needsVideoEditModel || tencentVideoEdit ? undefined : configuredCredits;
    const canPickReferences = Boolean(onAddReference && !node.metadata?.locked);
    const referenceHint = canPickReferences ? "，输入 @ 引用素材" : "";
    const placeholder = selectedPresetPlaceholder || `${promptPlaceholder(mode, hasImageContent, hasTextContent)}${referenceHint}`;
    const composerTokens = canvasComposerStyle(theme);
    const hasShelfReferences = shelfReferences.some((item) => item.active && item.kind !== "skill" && item.kind !== "tool");
    const shelfHeight = showFrameSlots ? PROMPT_FRAME_SHELF_HEIGHT : hasShelfReferences ? PROMPT_REFERENCE_SHELF_HEIGHT : 0;
    const promptBounds = promptEditorBounds(false, shelfHeight, fontSize);
    const expandedPromptBounds = promptEditorBounds(true, shelfHeight, fontSize);
    const composerHeight = clampPromptHeight(manualPromptHeight ?? promptBounds.min, promptBounds);
    const measureExpandedModalSize = () => {
        const rect = expandedModalRef.current?.getBoundingClientRect();
        if (!rect?.width || !rect.height) return { width: PROMPT_EDITOR_MODAL_DEFAULT_WIDTH, height: PROMPT_EDITOR_MODAL_DEFAULT_HEIGHT };
        return { width: Math.round(rect.width), height: Math.round(rect.height) };
    };
    const settingsIssue = mediaSettingIssues(config, mode)[0]?.message || "";
    const frameIssue = showFrameSlots
        ? canvasVideoFrameIssue(
              node.metadata,
              videoFrameOptions.map((item) => item.nodeId),
              videoMode,
          )
        : "";
    const missingVideoInputIssue =
        videoMode === "all" && !hasMedia ? VIDEO_ALL_EMPTY_ISSUE : inputSummary.videoCount === 0 ? (videoMode === "edit" ? t("canvasC.videoPromptTools.editVideoRequired") : videoMode === "extend" ? VIDEO_EXTEND_EMPTY_ISSUE : "") : "";
    const hasIncompatibleMention =
        (videoMode === "text" && mediaMentions.length > 0) || (showFrameSlots && mediaMentions.some((item) => !frameIds.includes(item.nodeId))) || ((videoMode === "edit" || videoMode === "extend") && mediaMentions.some((item) => item.kind === "audio"));
    const remakeIssue = videoRemakeInputIssue(node.metadata, inputSummary.imageCount + inputSummary.characterCount, inputSummary.videoDurationsMs || [], config);
    const modelSelectionInput = videoMode === "edit" && missingVideoInputIssue ? { ...inputSummary, videoCount: 1 } : inputSummary;
    const currentVideoChoice = videoMode && videoOperation ? { mode: videoMode, operation: videoOperation, input: modelSelectionInput } : undefined;
    const videoModelDisabledReason = (model: string) => {
        if (isRunning && model !== config.model) return "生成中无法切换模型";
        return canvasVideoModesForModel(modelCapabilityConfigFor(config, model).video).length ? "" : "该模型没有可用的视频生成模式";
    };
    const videoModelSelectionIssue = currentVideoChoice && config.model ? canvasVideoModelModeIssue(config, config.model, currentVideoChoice) : "";
    const videoModelIssue = videoModelSelectionIssue || (videoMode && config.model ? modelCompatibilityError(config, config.model, resolvedRequirements) : "");
    const videoSettingsUnavailable = !config.model || needsVideoEditModel || Boolean(videoModelSelectionIssue) || videoMode === "extend";
    const frameMediaIssue = hasIncompatibleFrameMedia ? VIDEO_FRAME_MEDIA_ISSUE : "";
    const imageModeInputIssue = frameMediaIssue || imageModeLimitIssue;
    const textModeInputIssue = hasMedia ? "已连接媒体输入，无法使用纯文生视频。" : "";
    const videoModeInputIssue = videoMode === "text" ? textModeInputIssue : videoMode === "image" ? imageModeInputIssue : videoMode === "frames" ? frameMediaIssue : "";
    const videoModeHint =
        videoMode &&
        (videoModeInputIssue ||
            (needsVideoEditModel ? "当前模型不支持视频编辑，请切换模型或生成模式。" : "") ||
            missingVideoInputIssue ||
            (videoMode === "edit" ? editSourceIssue : "") ||
            frameIssue ||
            (hasIncompatibleMention ? videoFrameMentionIssue(videoMode) : "") ||
            videoModelIssue ||
            remakeIssue ||
            settingsIssue);
    const hasDraftReferences = config.videoDraftMode && videoDraftCapabilityFor(config, config.model)?.referenceOnly && usedReferences.some((reference) => reference.kind !== "text");
    const isSubmitDisabled = Boolean(videoMode === "extend" || videoModeHint || remakeIssue || settingsIssue || (!prompt.trim() && !hasDraftReferences) || isRunning);
    const remakeNeedsImage = Boolean(remakeIssue && inputSummary.videoCount && !inputSummary.imageCount && !inputSummary.characterCount);
    const showRemakeUpload = remakeNeedsImage && Boolean(onUploadRemakeImage);
    const uploadReference = node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Audio || (videoMode && !showRemakeUpload) ? onUploadReference : undefined;
    const referenceUploadDisabled = Boolean(node.metadata?.locked) || isRunning || uploadingReference;
    const canOptimizePrompt = Boolean(promptOptimizerProvider) && (mode === "image" || mode === "video");
    const isPortraitTexture = mode === "image" && Boolean(node.metadata?.portraitTexture);
    const autoMentionedPrompt = useMemo(() => {
        return showFrameSlots ? autoMentionCanvasResourceReferences(prompt, resolvedMentionReferences, canMentionFrameReference) : autoMentionCanvasResourceReferences(prompt, shelfReferences);
    }, [prompt, showFrameSlots, resolvedMentionReferences, canMentionFrameReference, shelfReferences]);
    const canAutoMention = autoMentionedPrompt !== prompt;

    useEffect(() => {
        promptRef.current = normalizedSavedPrompt;
        setPrompt(normalizedSavedPrompt);
    }, [node.id, normalizedSavedPrompt]);

    useEffect(() => {
        setExpandedPromptOpen(false);
        setExpandedPresetOpen(false);
        setExpandedModalSize(null);
        setManualPromptHeight(null);
    }, [node.id]);

    useEffect(() => {
        if (!expandedPromptOpen) return;
        const constrainSize = () =>
            setExpandedModalSize((size) => {
                if (!size) return size;
                const next = clampExpandedModalSize(size);
                return next.width === size.width && next.height === size.height ? size : next;
            });
        constrainSize();
        window.addEventListener("resize", constrainSize);
        return () => window.removeEventListener("resize", constrainSize);
    }, [expandedPromptOpen]);

    useEffect(() => {
        setQuoteResult(null);
        if (!creditsEnabled || !quoteRequest) {
            return;
        }
        const controller = new AbortController();
        quoteModel(quoteRequest, controller.signal)
            .then(({ quote }) => {
                if (!controller.signal.aborted) setQuoteResult({ requestKey: quoteRequestKey, quote });
            })
            .catch(() => {
                if (!controller.signal.aborted) setQuoteResult({ requestKey: quoteRequestKey, quote: null });
            });
        return () => controller.abort();
        // quoteRequestKey captures the full normalized request without retriggering on object identity.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [creditsEnabled, quoteRequestKey]);

    const skillReferences = useMemo(() => resolvedMentionReferences.filter((item) => item.kind === "skill"), [resolvedMentionReferences]);

    const updatePrompt = (value: string) => {
        if (node.metadata?.locked) return false;
        if (value === promptRef.current) return true;
        if (onPromptChange(node.id, value) === false) return false;
        promptRef.current = value;
        setPrompt(value);
        if (showPromptTemplates && /(^|\s)\/[\p{L}\p{N}_-]*$/u.test(value)) {
            if (expandedPromptOpen) setExpandedPresetOpen(true);
            else setPresetOpen(true);
        }
        return true;
    };

    const updatePromptFromCurrent = (updater: (currentPrompt: string) => string) => {
        updatePrompt(updater(promptRef.current));
    };

    const applyPreset = (preset: CanvasPromptPreset) => {
        const withoutSlash = prompt.replace(/(^|\s)\/[\p{L}\p{N}_-]*$/u, "$1").trimEnd();
        updatePrompt(withoutSlash ? `${withoutSlash}\n${preset.prompt}` : preset.prompt);
    };

    const insertPromptReference = (reference: CanvasResourceReference) => {
        const token = canvasResourceMentionToken(reference);
        const editorActions = expandedPromptOpen ? expandedPromptEditorActionsRef.current : promptEditorActionsRef.current;
        if (editorActions) {
            editorActions.insertTextAtSelection(token);
            return;
        }
        const pendingMentionMatch = /@[^\s@，。！？、,.!?;:]*\s*$/.exec(prompt);
        const basePrompt = pendingMentionMatch ? prompt.slice(0, pendingMentionMatch.index) : prompt;
        updatePrompt(basePrompt ? `${basePrompt.replace(/\s*$/u, "")} ${token} ` : `${token} `);
    };

    const removeMotionToolMention = () => updatePromptFromCurrent((currentPrompt) => removeToolMentions(currentPrompt, "motion"));

    const chooseReferenceFile = (frame?: CanvasVideoFrameKey) => {
        videoReferenceFrameRef.current = frame;
        referenceInputRef.current?.click();
    };

    const changeModel = (model: string) => {
        if (model === config.model || (videoMode && isRunning)) return;
        const targetProfile = videoMode ? modelCapabilityConfigFor(config, model).video : undefined;
        const next = videoMode && targetProfile ? canvasVideoModeForModelSwitch(targetProfile, videoMode, availableInputSummary, videoFrameOptions.length) : undefined;
        if (videoMode && !next) return;
        const editOperation = next === "edit" ? canvasVideoModelEditOperation(targetProfile, videoOperation) : undefined;
        const modePatch = next && (next !== videoMode || (editOperation && editOperation !== videoOperation)) ? videoModePatch(next, targetProfile) : {};
        onConfigChange(node.id, {
            model,
            ...modePatch,
            ...(node.metadata?.videoDraftStage ? { videoDraftStage: undefined, videoDraftSourceTaskId: undefined, videoDraftResolution: undefined, videoDraftError: undefined } : {}),
        });
    };

    const videoModePatch = (next: CanvasVideoReferenceMode, profile?: VideoCapabilityConfig): Partial<CanvasNodeMetadata> => {
        const operation = (next === "edit" ? canvasVideoModelEditOperation(profile, videoOperation) : undefined) ?? videoReferenceOperation(next, hasVisualReference, hasAudioReference);
        const nextProfile = profile?.modeLimits?.[operation] && videoProfileForOperation(profile, operation);
        const keptStartFrame = node.metadata?.videoStartFrameNodeId && videoFrameOptions.some((item) => item.nodeId === node.metadata?.videoStartFrameNodeId) ? node.metadata.videoStartFrameNodeId : videoFrameOptions[0]?.nodeId;
        const keptEndFrame =
            node.metadata?.videoEndFrameNodeId && node.metadata.videoEndFrameNodeId !== keptStartFrame && videoFrameOptions.some((item) => item.nodeId === node.metadata?.videoEndFrameNodeId)
                ? node.metadata.videoEndFrameNodeId
                : videoFrameOptions.find((item) => item.nodeId !== keptStartFrame)?.nodeId;
        return {
            videoReferenceMode: next,
            ...(node.metadata?.videoRemake ? { videoRemake: undefined } : {}),
            videoEditOperation: operation,
            ...(next !== "edit" && nextProfile?.ratios.length && !nextProfile.ratios.includes(config.size) ? { size: nextProfile.defaultRatio } : {}),
            videoStartFrameNodeId: isVideoFrameReferenceMode(next) ? keptStartFrame : undefined,
            videoEndFrameNodeId: next === "frames" ? keptEndFrame : undefined,
        };
    };

    const editVideoRequired = t("canvasC.videoPromptTools.editVideoRequired");
    const videoModeDisabledReason = (next: CanvasVideoReferenceMode) => {
        if (!supportedVideoModes.includes(next)) return "当前模型不支持此模式。";
        if (isRunning && next !== videoMode) return "生成中无法切换模式。";
        if (next === "text") return textModeInputIssue;
        if (next === "image") return imageModeInputIssue;
        if (next === "frames") return frameMediaIssue;
        if (next === "edit") return hasVideoInput ? editSourceIssue : editVideoRequired;
        if (next === "all" && hasMedia) {
            return canvasVideoModelModeIssue(config, config.model, {
                mode: next,
                operation: videoReferenceOperation(next, hasVisualReference, hasAudioReference),
                input: { ...availableInputSummary, videoImageRoles: Array<string>(availableInputSummary.imageCount).fill("reference_image") },
            });
        }
        return "";
    };

    const changeVideoMode = (next: CanvasVideoReferenceMode) => {
        if (isRunning || videoModeDisabledReason(next) || (next === videoMode && !usesProjectedVideoReferences(node))) return;
        onConfigChange(node.id, videoModePatch(next, videoProfile));
    };

    const submit = () => {
        const text = prompt.trim();
        if (isSubmitDisabled) return false;
        if (mode === "text" && isTableMode && onListGenerate) onListGenerate(node.id, text);
        else onGenerate(node.id, mode, text);
        return true;
    };

    const submitExpandedPrompt = () => {
        if (submit()) {
            setExpandedPresetOpen(false);
            setExpandedNineGridOpen(false);
            setExpandedPromptOpen(false);
        }
    };

    const renderVideoModeControl = (expanded: boolean) => {
        if (!videoMode) return null;
        const labels = {
            text: t("canvasC.videoPromptTools.textMode"),
            all: t("canvasC.videoPromptTools.allMode"),
            image: t("canvasC.videoPromptTools.imageMode"),
            frames: t("canvasC.videoPromptTools.frameMode"),
            edit: t("canvasC.videoPromptTools.editMode"),
            extend: t("canvasC.videoPromptTools.retiredExtendMode"),
        };
        const menuModes: CanvasVideoReferenceMode[] = ["text", "all", "image", "frames", "edit"];
        const options = menuModes
            .map((value) => {
                const disabledReason = videoModeDisabledReason(value);
                const showTooltip = value === "edit" && disabledReason === editVideoRequired;
                return { value, label: labels[value], disabled: Boolean(disabledReason), disabledReason, showTooltip, title: showTooltip ? "" : undefined };
            })
            .sort((left, right) => Number(right.disabled) - Number(left.disabled));
        return (
            <CanvasComposerSelect<CanvasVideoReferenceMode>
                className="canvas-video-reference-mode"
                classNames={{ popup: { root: "canvas-video-reference-mode-popup" } }}
                icon={VIDEO_MODE_ICONS[videoMode] ?? Video}
                placement="bottomLeft"
                popupMatchSelectWidth={false}
                menuItemSelectedIcon={null}
                listHeight={480}
                virtual={false}
                getPopupContainer={expanded ? (trigger: HTMLElement) => trigger.closest<HTMLElement>(".ant-modal") ?? document.body : undefined}
                ariaLabel={t("canvasC.videoPromptTools.mode")}
                value={videoMode}
                labelRender={({ value, label }) => labels[value as CanvasVideoReferenceMode] ?? label}
                disabled={Boolean(node.metadata?.locked) || !supportedVideoModes.length}
                optionRender={(option) => {
                    const OptionIcon = VIDEO_MODE_ICONS[option.data.value as CanvasVideoReferenceMode] ?? Video;
                    const content = (
                        <span className="canvas-video-reference-mode-option">
                            <OptionIcon className="canvas-video-reference-mode-option-icon" aria-hidden />
                            <span>
                                {option.data.label}
                                {option.data.disabledReason && !option.data.showTooltip ? <span className="canvas-video-reference-mode-option-reason">{option.data.disabledReason}</span> : null}
                            </span>
                        </span>
                    );
                    return option.data.showTooltip ? (
                        <AntTooltip title={option.data.disabledReason} placement="right" mouseEnterDelay={0} styles={{ container: { minHeight: 0, paddingBlock: "var(--space-1)", paddingInlineEnd: "var(--space-1)" } }}>
                            {content}
                        </AntTooltip>
                    ) : (
                        content
                    );
                }}
                options={options}
                onChange={changeVideoMode}
            />
        );
    };

    const renderComposerHeader = (expanded: boolean) => (
        <div
            className="canvas-node-composer-header cursor-grab select-none active:cursor-grabbing"
            data-canvas-node-drag-handle
            title="拖动节点"
            onPointerDown={(event) => {
                const target = event.target instanceof Element ? event.target : null;
                if (!target?.closest('button, input, textarea, select, a, [contenteditable="true"], [data-canvas-no-drag]')) onNodeMouseDown?.(event, node.id);
            }}
        >
            <div className="canvas-node-composer-header-tools">
                {uploadReference || showRemakeUpload ? (
                    <button type="button" className="canvas-node-composer-header-action is-labeled" disabled={referenceUploadDisabled} onClick={showRemakeUpload ? onUploadRemakeImage : () => chooseReferenceFile()}>
                        {uploadingReference ? <LoaderCircle className="motion-safe:animate-spin" aria-hidden /> : <Plus aria-hidden />}
                        {mode === "audio"
                            ? "上传参考音频"
                            : mode !== "video" || remakeNeedsImage
                              ? "上传参考图"
                              : videoMode === "edit" && inputSummary.videoCount === 0
                                ? "上传待编辑视频"
                                : videoMode === "extend" && inputSummary.videoCount === 0
                                  ? "上传待续写视频"
                                  : showFrameSlots
                                    ? "上传帧图片"
                                    : "上传参考素材"}
                    </button>
                ) : null}
                {canPickReferences ? (
                    <button type="button" className="canvas-node-composer-header-action is-labeled" onClick={() => (expanded ? expandedPromptEditorActionsRef : promptEditorActionsRef).current?.openReferencePicker()}>
                        <Frame aria-hidden />
                        引用素材
                    </button>
                ) : null}
                {isPortraitTexture ? <CanvasPortraitTexturePopover value={node.metadata?.portraitTexture} placement={expanded ? "bottomRight" : "bottomLeft"} onChange={(portraitTexture) => onConfigChange(node.id, { portraitTexture })} /> : null}
                {!simpleMode && (mode === "image" || mode === "video") ? (
                    <div className="canvas-node-tool-controls canvas-node-tool-controls-inline flex items-center gap-1" data-canvas-no-zoom data-canvas-wheel-scroll onPointerDown={(e) => e.stopPropagation()}>
                        {mode === "image" ? (
                            <>
                                <CanvasChooseImageStylePicker
                                    open={expanded ? expandedStyleToolOpen : styleToolOpen}
                                    onOpenChange={expanded ? setExpandedStyleToolOpen : setStyleToolOpen}
                                    activeToolId={activeStyleTool?.toolId}
                                    activeLabel={activeStyleTool?.label}
                                    onSelect={(id, label) => updatePromptFromCurrent((currentPrompt) => applyToolMention(currentPrompt, { id, label, type: "style" }, "Palette"))}
                                    onClear={() => updatePromptFromCurrent((currentPrompt) => removeToolMentions(currentPrompt, "style"))}
                                />
                                <CanvasNineGridPicker
                                    open={expanded ? expandedNineGridOpen : nineGridOpen}
                                    onOpenChange={expanded ? setExpandedNineGridOpen : setNineGridOpen}
                                    icon={activeNineGridIcon}
                                    selectedToolId={activeNineGridTool?.toolId}
                                    onSelect={(id, label, icon) => updatePromptFromCurrent((currentPrompt) => applyToolMention(currentPrompt, { id, label, type: "nine_grid" }, icon))}
                                />
                            </>
                        ) : (
                            <>
                                <CanvasChooseEffectPicker
                                    open={expanded ? expandedEffectToolOpen : effectToolOpen}
                                    onOpenChange={expanded ? setExpandedEffectToolOpen : setEffectToolOpen}
                                    activeToolId={activeEffectTool?.toolId}
                                    activeLabel={activeEffectTool?.label}
                                    onSelect={(id, label) => updatePromptFromCurrent((currentPrompt) => applyToolMention(currentPrompt, { id, label, type: "effect" }, "Aperture"))}
                                    onClear={() => updatePromptFromCurrent((currentPrompt) => removeToolMentions(currentPrompt, "effect"))}
                                />
                                <CanvasChooseMotionPicker
                                    open={expanded ? expandedMotionToolOpen : motionToolOpen}
                                    onOpenChange={expanded ? setExpandedMotionToolOpen : setMotionToolOpen}
                                    activeToolIds={activeMotionTools.map((t) => t.toolId)}
                                    activeLabel={activeMotionTool?.label}
                                    onSelect={(id, label) => updatePromptFromCurrent((currentPrompt) => applyToolMention(currentPrompt, { id, label, type: "motion" }, "Camera"))}
                                    onClear={removeMotionToolMention}
                                />
                            </>
                        )}
                    </div>
                ) : null}
                {showPromptTemplates ? (
                    <CanvasPresetPicker mode={mode} skillReferences={skillReferences} open={expanded ? expandedPresetOpen : presetOpen} onOpenChange={expanded ? setExpandedPresetOpen : setPresetOpen} onSelect={applyPreset} appearance="quiet" />
                ) : null}
                {!simpleMode && (mode === "image" || mode === "video") ? (
                    <CanvasCameraControlPopover cameraControl={node.metadata?.cameraControl} onCameraControlChange={(options) => onConfigChange(node.id, { cameraControl: options })} theme={theme} composerHeader />
                ) : null}
                {canOptimizePrompt ? (
                    <Tooltip title="用 AI 润色提示词">
                        <button type="button" className="canvas-node-composer-header-action is-labeled" onClick={() => setPromptOptimizerOpen(true)} aria-label="润色提示词">
                            <PenLine />
                            <span>润色</span>
                        </button>
                    </Tooltip>
                ) : null}
            </div>
            <div className="canvas-node-composer-window-tools" data-canvas-no-drag>
                <CanvasPromptFontSizeControl compact />
                {!expanded ? (
                    <Tooltip title="放大编辑">
                        <button type="button" className="canvas-node-composer-header-action is-icon" onClick={() => setExpandedPromptOpen(true)} aria-label="放大编辑提示词">
                            <Maximize2 />
                        </button>
                    </Tooltip>
                ) : null}
                {!expanded && onClose ? (
                    <Tooltip title="关闭">
                        <button type="button" className="canvas-node-composer-header-action is-icon" onClick={onClose} aria-label="关闭创作面板">
                            <X />
                        </button>
                    </Tooltip>
                ) : null}
            </div>
        </div>
    );

    const renderSubmitButton = (expanded: boolean) => {
        const formattedCredits = creditsEnabled && !costPending && credits != null ? formatCreditQuote(credits, { roundUp: routeQuote?.billingMode === "image_usage" }) : undefined;
        const costLabel = formattedCredits === undefined ? undefined : `${routeQuote?.estimated ? "预估" : "消耗"} ${formattedCredits} 积分`;
        const submitLabel = formattedCredits === undefined ? "Submit" : `Submit (${routeQuote?.estimated ? "estimated " : ""}${formattedCredits} credits)`;
        const actionLabel = isRunning ? "Generating" : costPending ? "Submit (loading credit quote)" : submitLabel;
        const quoteDescription = routeQuote && costLabel ? ((mode === "image" || mode === "video") && batchCount > 1 ? `${costLabel}，单条报价：${modelQuoteDescription(routeQuote)}` : modelQuoteDescription(routeQuote)) : costLabel;
        return (
            <SubmitButton
                className="canvas-node-generate-button"
                shape="default"
                size="small"
                cost={formattedCredits}
                costIcon={<WorkspaceCreditGiftMark className="is-compact" />}
                costPending={costPending}
                disabled={!isRunning && isSubmitDisabled}
                loading={isRunning}
                aria-busy={isRunning || costPending}
                label={actionLabel}
                title={quoteDescription || actionLabel}
                onClick={() => (expanded ? submitExpandedPrompt() : submit())}
            />
        );
    };

    const renderComposerSendTools = (expanded: boolean) => (
        <div className="canvas-node-composer-send-tools">
            <ReferenceToolsPopover canAutoMention={canAutoMention} autoLinkEnabled={autoLinkEnabled} onAutoMention={() => updatePrompt(autoMentionedPrompt)} onAutoLinkEnabledChange={setAutoLinkEnabled} compact />
            {renderSubmitButton(expanded)}
        </div>
    );

    const renderComposerControls = (expanded: boolean) => (
        <div className="canvas-node-composer-footer">
            {videoModeHint ? (
                <p role="status" className="basis-full text-[var(--fs-label)]" style={{ color: theme.node.muted }}>
                    {videoModeHint}
                </p>
            ) : null}
            <div className="canvas-node-composer-model">
                <ModelPicker
                    className="canvas-node-composer-model-trigger"
                    fullWidth
                    config={config}
                    value={config.model}
                    onChange={changeModel}
                    capability={mode}
                    placeholder={mode === "text" ? "选择文本模型" : undefined}
                    requirements={modelSelectionInput === inputSummary ? resolvedRequirements : { ...resolvedRequirements, input: modelSelectionInput }}
                    matchCurrentRequirements={!videoMode}
                    modelDisabledReason={videoMode ? videoModelDisabledReason : undefined}
                    onMissingConfig={() => navigateToSettings({ continueCreation: true })}
                    showSelectedPrice={false}
                    showOptionPrices={creditsEnabled}
                    variant="creation"
                    showConfiguredModelName
                    videoDraftMode={mode === "video" && Boolean(node.metadata?.videoDraftMode)}
                    onVideoDraftModeChange={
                        mode === "video"
                            ? (enabled) => {
                                  if (enabled === Boolean(node.metadata?.videoDraftMode)) return;
                                  onConfigChange(node.id, {
                                      videoDraftMode: enabled,
                                      ...(node.metadata?.videoDraftStage ? { videoDraftStage: undefined, videoDraftSourceTaskId: undefined, videoDraftResolution: undefined, videoDraftError: undefined } : {}),
                                  });
                              }
                            : undefined
                    }
                />
            </div>
            {renderVideoModeControl(expanded)}
            <div className="canvas-node-composer-output-tools">
                {mode === "text" ? (
                    <>
                        {canUseTableMode ? (
                            <div className="flex items-center gap-[var(--space-half)]" role="group" aria-label="文本输出方式">
                                <button type="button" aria-pressed={!isTableMode} onClick={() => onConfigChange(node.id, { listMode: false })} className="canvas-node-composer-control">
                                    <FileText className="canvas-node-composer-control-icon" aria-hidden />
                                    文本
                                </button>
                                <button type="button" aria-pressed={isTableMode} onClick={() => onConfigChange(node.id, { listMode: true })} className="canvas-node-composer-control">
                                    <Table2 className="canvas-node-composer-control-icon" aria-hidden />
                                    表格
                                </button>
                            </div>
                        ) : null}
                        {!isTableMode ? (
                            <CanvasTextCountStepper
                                value={Math.max(1, Math.min(Math.min(15, batchLimit), Math.floor(Math.abs(Number(node.metadata?.textCount) || 1))))}
                                max={Math.max(1, Math.min(15, batchLimit))}
                                disabled={Boolean(node.metadata?.locked)}
                                onChange={(textCount) => onConfigChange(node.id, { textCount })}
                            />
                        ) : (
                            <span className="text-[var(--fs-label)]" style={{ color: theme.node.muted }}>
                                行数和列结构由模型判断
                            </span>
                        )}
                    </>
                ) : mode === "image" ? (
                    <CanvasImageSettingsPopover
                        config={config}
                        countLimit={batchLimit}
                        composerTrigger
                        placement={expanded ? "bottomRight" : "bottomLeft"}
                        getPopupContainer={expanded ? (trigger: HTMLElement) => trigger.closest<HTMLElement>(".ant-modal") ?? document.body : undefined}
                        onConfigChange={(key, value) => onConfigChange(node.id, key === "count" ? { count: Number(value) || 1 } : key === "size" ? { size: value, imageSizeSource: "user" } : { [key]: value })}
                        onMissingConfig={() => navigateToSettings({ continueCreation: true })}
                        onOpenChange={expanded ? undefined : onImageSettingsOpenChange}
                    />
                ) : mode === "video" ? (
                    videoSettingsUnavailable ? (
                        <button type="button" disabled className="canvas-node-composer-control disabled:cursor-not-allowed disabled:opacity-50">
                            <PictureInPicture2 className="canvas-node-composer-control-icon" aria-hidden />
                            {t("canvasC.videoSettings.label")}
                        </button>
                    ) : (
                        <CanvasVideoSettingsPopover
                            config={config}
                            operation={resolvedRequirements.videoOperation}
                            sourceDurationMs={tencentVideoEdit ? editSourceDuration : undefined}
                            countLimit={videoBatchMax}
                            videoCount={videoGenerationCount}
                            composerTrigger
                            placement={expanded ? "bottomRight" : "bottomLeft"}
                            getPopupContainer={expanded ? (trigger: HTMLElement) => trigger.closest<HTMLElement>(".ant-modal") ?? document.body : undefined}
                            onConfigChange={(key, value) => onConfigChange(node.id, videoConfigPatch(key, value))}
                        />
                    )
                ) : mode === "audio" ? (
                    <CanvasAudioSettingsPopover
                        config={{ ...config, audioVoiceBindings: canvasAudioVoiceBindings(node.metadata) }}
                        references={activeReferences}
                        referenceAudioLabels={activeReferences.filter((reference) => reference.kind === "audio").map(canvasReferenceDisplayName)}
                        placement={expanded ? "bottomRight" : "bottomLeft"}
                        getPopupContainer={expanded ? (trigger: HTMLElement) => trigger.closest<HTMLElement>(".ant-modal") ?? document.body : undefined}
                        onBindingsChange={(bindings) => onConfigChange(node.id, { audioVoiceBindings: bindings })}
                        onConfigChange={(key, value) => onConfigChange(node.id, audioConfigPatch(key, value))}
                    />
                ) : null}
            </div>
            {renderComposerSendTools(expanded)}
        </div>
    );

    const renderPromptEditor = (expanded: boolean, fill = false) => {
        const bounds = expanded ? expandedPromptBounds : promptBounds;
        const height = expanded ? expandedPromptBounds.min : composerHeight;
        return (
            <>
                <div className={fill ? "canvas-node-composer-editor flex-1" : "canvas-node-composer-editor"} style={fill ? { minHeight: bounds.min } : { height, ...(expanded ? { flexGrow: 1, flexShrink: 0 } : null) }}>
                    <ConnectedReferenceShelf
                        targetNodeId={node.id}
                        references={shelfReferences}
                        frameSlots={
                            showFrameSlots ? (
                                <CanvasVideoPromptTools
                                    thumbnailSlots
                                    metadata={videoMode === "image" ? { ...node.metadata, videoEndFrameNodeId: undefined } : node.metadata}
                                    frameOptions={videoFrameOptions}
                                    singleFrame={videoMode === "image" || !supportedVideoModes.includes("frames")}
                                    disabled={referenceUploadDisabled}
                                    onMetadataChange={(patch) => onConfigChange(node.id, patch)}
                                    onUploadFrame={uploadReference ? chooseReferenceFile : undefined}
                                />
                            ) : undefined
                        }
                        theme={theme}
                        onInsert={insertPromptReference}
                        canInsert={showFrameSlots ? canMentionFrameReference : undefined}
                        onRemove={(reference) => onRemoveReference?.(node.id, reference)}
                        onReorder={onReorderReferences ? (orderedNodeIds) => onReorderReferences(node.id, orderedNodeIds) : undefined}
                        onReplaceReference={onReplaceReference ? (oldReference, sourceNodeId) => onReplaceReference(node.id, oldReference, sourceNodeId) : undefined}
                        onReplaceReferenceFiles={onReplaceReferenceFiles ? (oldReference, files) => onReplaceReferenceFiles(node.id, oldReference, files) : undefined}
                    />
                    <CanvasResourceMentionTextarea
                        value={prompt}
                        readOnly={Boolean(node.metadata?.locked)}
                        references={textareaReferences}
                        onSelectReference={onAddReference ? (reference) => onAddReference(node.id, reference) : undefined}
                        canMentionReference={showFrameSlots ? canMentionFrameReference : undefined}
                        includeAssetLibrary
                        // 节点生成器引用素材较多，菜单够宽时用多列显示。
                        mentionMenuWidth={520}
                        onChange={updatePrompt}
                        autoLinkEnabled={autoLinkEnabled && videoMode !== "text"}
                        onReferenceFilesDrop={onReplaceReferenceFiles ? (reference, files) => onReplaceReferenceFiles(node.id, reference, files) : undefined}
                        actionsRef={expanded ? expandedPromptEditorActionsRef : promptEditorActionsRef}
                        onPointerDown={(event) => {
                            event.currentTarget.dataset.inputModality = "pointer";
                        }}
                        onBlurCapture={(event) => {
                            delete event.currentTarget.dataset.inputModality;
                        }}
                        containerClassName="min-h-0 flex-1"
                        className="canvas-node-composer-input thin-scrollbar"
                        style={{ fontSize, lineHeight: 1.6 }}
                        placeholder={mode === "video" ? "描述你想生成的画面，输入 @ 引用素材" : placeholder}
                        aria-label={`${modeDisplayName(mode)}提示词`}
                    />
                </div>
                {!expanded && <PromptResizeHandle height={height} min={bounds.min} max={bounds.max} onResize={setManualPromptHeight} />}
            </>
        );
    };

    return (
        <CanvasPromptOptimizerDrawer
            open={promptOptimizerOpen}
            prompt={prompt}
            generationMode={mode === "image" || mode === "video" ? mode : "image"}
            targetModel={modelOptionName(config.model) || config.model}
            targetProtocol={priceChannel.modelCosts?.find((item) => item.model === modelOptionName(config.model))?.protocol || priceChannel.interfaceType}
            config={globalConfig}
            optimizerModel={globalConfig.textModel}
            references={activeReferences}
            provider={promptOptimizerProvider}
            onClose={() => setPromptOptimizerOpen(false)}
            onApply={(nextPrompt) => updatePrompt(nextPrompt)}
        >
            <div
                className="canvas-node-composer canvas-node-composer-content"
                data-generation-mode={mode}
                style={composerTokens}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onWheel={(event) => event.stopPropagation()}
            >
                {uploadReference ? (
                    <input
                        ref={referenceInputRef}
                        type="file"
                        accept={mode === "audio" ? "audio/*,.mp3,.wav" : mode !== "video" || showFrameSlots || remakeNeedsImage ? "image/*" : videoMode === "edit" || videoMode === "extend" ? "video/*,image/*" : "image/*,video/*,audio/*,.mp3,.wav"}
                        hidden
                        onChange={async (event) => {
                            const file = event.currentTarget.files?.[0];
                            const frame = videoReferenceFrameRef.current;
                            event.currentTarget.value = "";
                            videoReferenceFrameRef.current = undefined;
                            if (!file) return;
                            if (showFrameSlots && file.type.startsWith("image/") && frameImageMaxBytes > 0 && file.size > frameImageMaxBytes) {
                                message.warning(`帧图片单张不能超过 ${formatBytes(frameImageMaxBytes)}`);
                                return;
                            }
                            setUploadingReference(true);
                            try {
                                await uploadReference(node.id, file, frame);
                            } finally {
                                setUploadingReference(false);
                            }
                        }}
                    />
                ) : null}
                {renderComposerHeader(false)}

                {renderPromptEditor(false)}

                {renderComposerControls(false)}

                <AppModal
                    flush
                    className="canvas-prompt-editor-modal"
                    open={expandedPromptOpen}
                    title={null}
                    footer={null}
                    centered
                    width={expandedModalSize?.width ?? `min(${PROMPT_EDITOR_MODAL_DEFAULT_WIDTH}px, 92vw)`}
                    style={{ maxWidth: `calc(100vw - ${PROMPT_EDITOR_VIEWPORT_MARGIN}px)` }}
                    onCancel={() => {
                        setExpandedPresetOpen(false);
                        setExpandedNineGridOpen(false);
                        setExpandedPromptOpen(false);
                    }}
                    styles={{
                        container: { borderRadius: "var(--canvas-composer-radius)", background: theme.node.panel, boxShadow: theme.node.shadow },
                        body: { minHeight: 0 },
                    }}
                >
                    <div
                        ref={expandedModalRef}
                        className="canvas-node-composer-content relative flex min-h-0 flex-col"
                        data-generation-mode={mode}
                        style={{
                            ...composerTokens,
                            color: theme.node.text,
                            maxHeight: `calc(100dvh - ${PROMPT_EDITOR_VIEWPORT_MARGIN}px)`,
                            ...(expandedModalSize ? { height: expandedModalSize.height } : { minHeight: `min(${PROMPT_EDITOR_MODAL_DEFAULT_HEIGHT}px, 80dvh)` }),
                        }}
                    >
                        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
                            <div className="shrink-0 pr-8">{renderComposerHeader(true)}</div>
                            {renderPromptEditor(true, Boolean(expandedModalSize))}
                            <div className="shrink-0">{renderComposerControls(true)}</div>
                        </div>
                        <PromptModalResizeHandle size={expandedModalSize} measure={measureExpandedModalSize} onResize={setExpandedModalSize} accent={theme.node.muted} />
                    </div>
                </AppModal>
            </div>
        </CanvasPromptOptimizerDrawer>
    );
}

function CanvasTextCountStepper({ value, max, disabled = false, onChange }: { value: number; max: number; disabled?: boolean; onChange: (value: number) => void }) {
    const limit = Math.max(1, max);
    const current = Math.max(1, Math.min(limit, Math.floor(value) || 1));
    const [draft, setDraft] = useState(String(current));
    useEffect(() => {
        setDraft(String(current));
    }, [current]);
    const commit = (next: number) => {
        const clamped = Math.max(1, Math.min(limit, Math.floor(next) || 1));
        setDraft(String(clamped));
        if (clamped !== current) onChange(clamped);
    };
    return (
        <div className="canvas-node-composer-text-count" role="group" aria-label="文本生成份数" data-disabled={disabled || undefined}>
            <button type="button" data-no-press className="canvas-node-composer-text-count-step" disabled={disabled || current <= 1} aria-label="减少生成份数" onClick={() => commit(current - 1)}>
                <Minus aria-hidden />
            </button>
            <label className="canvas-node-composer-text-count-field">
                <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    disabled={disabled}
                    aria-label={`文本生成份数，1 到 ${limit} 份`}
                    value={draft}
                    style={{ width: `${Math.max(1, draft.length)}ch` }}
                    onFocus={(event) => event.currentTarget.select()}
                    onChange={(event) => {
                        const digits = event.target.value.replace(/\D+/g, "").slice(0, 2);
                        setDraft(digits);
                        if (!digits) return;
                        const parsed = Number(digits);
                        if (parsed >= 1) {
                            const clamped = Math.min(limit, parsed);
                            if (clamped !== parsed) setDraft(String(clamped));
                            if (clamped !== current) onChange(clamped);
                        }
                    }}
                    onBlur={() => commit(Number(draft) || current)}
                    onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Enter") {
                            event.preventDefault();
                            event.currentTarget.blur();
                        } else if (event.key === "ArrowUp") {
                            event.preventDefault();
                            commit(current + 1);
                        } else if (event.key === "ArrowDown") {
                            event.preventDefault();
                            commit(current - 1);
                        }
                    }}
                />
                <span>份</span>
            </label>
            <button type="button" data-no-press className="canvas-node-composer-text-count-step" disabled={disabled || current >= limit} aria-label="增加生成份数" onClick={() => commit(current + 1)}>
                <Plus aria-hidden />
            </button>
        </div>
    );
}
