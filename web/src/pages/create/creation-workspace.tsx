import { ImageSizePicker } from "@/components/image-size-picker";
import { workspaceTeamId } from "@/lib/workspace-routes";
import { ImageParameterFields } from "@/components/image-parameter-fields";
import { CanvasVideoSettingsPopover } from "@/components/canvas/canvas-video-settings-popover";
import { imagePixelSizeDisplayPresets, imageResolutionUsesQuality, imageSizePresets } from "@/lib/image-size-presets";
import { parseImageParameters } from "@/lib/image-parameters";
import { createPortal } from "react-dom";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type RefObject } from "react";
import { Button, Dropdown, Popover } from "antd";
import { skipToken, useQuery } from "@tanstack/react-query";
import { SubmitButton } from "@/components/ui/base/buttons/submit-button";
import { Check } from "@/components/ui/icons";
import { useWorkspaceTopBarMount } from "@/components/layout/workspace-top-bar-extension";
import { Tooltip } from "@/components/ui/base/tooltip";
import { Reorder, LayoutGroup, motion, useReducedMotion } from "motion/react";
import type { Transition } from "motion/react";
import { type ThinkingLevel, type ThinkingRequest } from "@/lib/text-thinking";
import { ThinkingLevelSlider } from "@/components/thinking-level-slider";
import {
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Clapperboard,
    Clock3,
    Film,
    FolderOpen,
    History,
    Image as ImageIcon,
    LoaderCircle,
    Maximize2,
    MessageSquareText,
    Minimize2,
    Plus,
    Settings2,
    Trash2,
    Upload,
    Video,
    Waves,
    X,
    Orbit,
    PenLine,
} from "@/components/ui/icons";

import { WorkingGlow } from "@/components/ai/working-indicator";
import { CanvasResourceMentionTextarea } from "@/components/canvas/canvas-resource-mention-textarea";
import { VoiceRecordingButton } from "@/components/conversation/voice-recording-button";
import { HoverBorderGradient } from "@/components/ui/aceternity/hover-border-gradient";
import { SpotlightSurface } from "@/components/ui/aceternity/spotlight-surface";
import { ModelPicker } from "@/components/model-picker";
import { aceternityMotion } from "@/lib/aceternity-motion";
import { requestCreditCost } from "@/constant/credits";
import { ASSET_CATEGORY_LABELS } from "@/lib/asset-category";
import { formatShotOrdinal } from "@/lib/shot-label";
import { buildImageResolutionOptions, formatImageResolutionSize, imageSizePresentation, supportsImageResolutionPresets } from "@/lib/image-resolution-tiers";
import { videoDurationOptions, type ImageCapabilityConfig, type VideoCapabilityConfig } from "@/lib/model-capabilities";
import { mediaSettingIssues, preserveImageSettings, preserveVideoSettings as normalizeVideoValue } from "@/lib/media-settings";
import { MediaSettingsNotice } from "@/components/media-settings-notice";
import { mergedImageCapabilityConfig, type ModelRequirements } from "@/lib/model-selection";
import { imageQualityLabel } from "@/lib/image-quality";
import { modelQuoteDescription, modelQuoteRequest, systemModelQuoteRequest } from "@/lib/model-pricing";
import { formatCreditQuote, formatMicrocreditQuote } from "@/lib/credit-format";
import { quoteModel, type ModelQuoteRequest } from "@/services/api/logical-models";
import { modelOptionName, resolveModelChannel, type AiConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { useGenerationBatchLimit, batchQuoteTotal } from "@/lib/generation-batch-limit";
import type { PromptOptimizerProvider } from "@/lib/plugins/plugin-types";
import { type CreationReference } from "./creation-references";
import type { ContextPlan } from "./creation-context";
import { hasCreationReferenceDrop, readCreationReferenceDrop, type CreationReferenceDrop } from "./creation-reference-drop";
import { creationAttachmentKind, creationUploadAccept, type CreationAttachment, type CreationMode } from "./creation-assets";
import { countOptions, modeLabels, qualityOptions, type CreationShotRailEntry } from "./creation-types";
import { creationMessageNeedsResultSync } from "./creation-conversations";
import "./creation-product.css";
import { VideoImageRolePicker } from "@/components/video-image-role-picker";
import { CreationAttachmentThumbnail, CreationMediaPreviewModal } from "./creation-workspace-messages";

export { CreationHistoryDrawer } from "./creation-workspace-history";
export { CreationMessageView } from "./creation-workspace-messages";
export { CreationEmptyBanner, CreationEmptySuggest } from "./creation-workspace-empty";

const CanvasPromptOptimizerDrawer = lazy(() => import("@/components/canvas/canvas-prompt-optimizer-drawer").then((module) => ({ default: module.CanvasPromptOptimizerDrawer })));

export const creationAssetCategoryLabels: Record<string, string> = { all: "全部素材", ...ASSET_CATEGORY_LABELS };

export function CreationWorkspaceToolbar({
    shots,
    onJumpToShot,
    onNewConversation,
    onOpenHistory,
    onContinueCanvas,
    openingCanvas,
}: {
    shots: CreationShotRailEntry[];
    onJumpToShot: (shot: CreationShotRailEntry) => void;
    onNewConversation: () => void;
    onOpenHistory: () => void;
    onContinueCanvas: () => void;
    openingCanvas: boolean;
}) {
    const [railOpen, setRailOpen] = useState(false);
    const railRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!railOpen) return;
        const onPointerDown = (event: MouseEvent) => {
            if (railRef.current && !railRef.current.contains(event.target as Node)) setRailOpen(false);
        };
        window.addEventListener("mousedown", onPointerDown);
        return () => window.removeEventListener("mousedown", onPointerDown);
    }, [railOpen]);
    const mount = useWorkspaceTopBarMount();
    const toolbar = (
        <header className="creation-thread-toolbar workspace-toolbar">
            <div className="creation-toolbar-shots" ref={railRef}>
                <button type="button" className="creation-rail-trigger" aria-expanded={railOpen} aria-haspopup="listbox" onClick={() => setRailOpen((open) => !open)}>
                    <Clapperboard />
                    镜头时间线{shots.length > 0 ? <em className="creation-rail-count">{shots.length}</em> : null}
                </button>
                {railOpen ? (
                    <div className="creation-rail-pop" role="listbox" aria-label="镜头时间线">
                        <div className="creation-rail-pop-head">
                            <span className="creation-rail-pop-title">
                                镜头时间线<small>{shots.length ? `共 ${shots.length} 镜` : "空轨道"}</small>
                            </span>
                            <button type="button" className="creation-rail-pop-close" aria-label="关闭镜头列表" onClick={() => setRailOpen(false)}>
                                <X />
                            </button>
                        </div>
                        {shots.length ? (
                            <ol className="creation-rail-list">
                                {shots.map((shot) => {
                                    const resultStatus = shot.result?.status;
                                    const resultNeedsSync = Boolean(shot.result && creationMessageNeedsResultSync(shot.result));
                                    const statusLabel = resultStatus === "done" ? "完成" : resultNeedsSync ? "待同步" : resultStatus === "error" ? "生成失败" : resultStatus === "pending" ? "生成中" : resultStatus === "cancelled" ? "已停止" : "待生成";
                                    return (
                                        <li key={shot.key}>
                                            <button
                                                type="button"
                                                role="option"
                                                aria-selected="false"
                                                className="creation-rail-row"
                                                onClick={() => {
                                                    setRailOpen(false);
                                                    onJumpToShot(shot);
                                                }}
                                            >
                                                <span className="creation-rail-row-shot">{formatShotOrdinal(shot.ordinal - 1)}</span>
                                                <span className="creation-rail-row-prompt">{shot.user.content || "视频镜头"}</span>
                                                <span className={`creation-rail-row-state is-${resultNeedsSync ? "sync" : resultStatus || "idle"}`}>{statusLabel}</span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ol>
                        ) : (
                            <p className="creation-rail-empty">在下方发送一条视频消息，就会自动成为第 1 镜。</p>
                        )}
                    </div>
                ) : null}
            </div>
            <div className="creation-toolbar-actions">
                <Button loading={openingCanvas} onClick={onContinueCanvas}>
                    画布中继续
                </Button>
                <Tooltip title="新建创作">
                    <Button type="text" aria-label="新建创作" icon={<Plus />} onClick={onNewConversation} />
                </Tooltip>
                <Tooltip title="历史对话">
                    <Button type="text" aria-label="查看历史对话" icon={<History />} onClick={onOpenHistory} />
                </Tooltip>
            </div>
        </header>
    );
    if (mount) return createPortal(toolbar, mount);
    if (mount === null) return null;
    return toolbar;
}

type ComposerProps = {
    independent: boolean;
    onToggleContext: () => void;
    planning: boolean;
    needsContext: boolean;
    contextPlan: ContextPlan | null;
    onContextNote: (note: string) => void;
    pinnedIds: string[];
    variant: "empty" | "thread";
    compact?: boolean;
    modeControl?: ReactNode;
    mode: CreationMode;
    prompt: string;
    setPrompt: (value: string) => void;
    busy: boolean;
    generationActive: boolean;
    referenceReplacementBusy: boolean;
    referenceUploadBusy: boolean;
    referenceDropBusy: boolean;
    onReferenceDrop: (drop: CreationReferenceDrop) => void;
    attachments: CreationAttachment[];
    referenceImageSize?: { width: number; height: number };
    maxReferences: number;
    references: CreationReference[];
    onRemoveAttachment: (id: string) => void;
    onClearAttachments: () => void;
    onClearComposer: () => void;
    onReorderAttachments: (attachments: CreationAttachment[]) => void;
    onReplaceAttachment: (targetAttachmentId: string, replacement: CreationAttachment) => void;
    onReplaceReferenceFiles: (targetAttachmentId: string, files: File[]) => void;
    onOpenLibrary: () => void;
    onUploadReferences: (files: File[]) => void;
    onModeChange: (mode: CreationMode) => void;
    model: string;
    modelRequirements: ModelRequirements;
    textModelIssue?: string;
    videoReferenceIssue?: string;
    videoProfile: VideoCapabilityConfig;
    imageProfile: ImageCapabilityConfig;
    config: AiConfig;
    onModelChange: (value: string) => void;
    ratio: string;
    setRatio: (value: string) => void;
    seconds: string;
    setSeconds: (value: string) => void;
    quality: string;
    setQuality: (value: string) => void;
    imageResolution: string;
    setImageResolution: (value: string) => void;
    imageParameters?: string;
    setImageParameters: (value: string) => void;
    setTransparentBackground: (value: string) => void;
    setVideoQuality: (value: string) => void;
    count: string;
    setCount: (value: string) => void;
    textStreaming: boolean;
    setTextStreaming: (value: boolean) => void;
    /** 当前模型可选的思考档位；为空时不显示思考控件。 */
    textThinkingLevels: ThinkingLevel[];
    /** 当前生效档位；空字符串表示跟随模型默认且模型没有声明默认值。 */
    textThinkingLevel: ThinkingLevel | "";
    textThinkingRequest: ThinkingRequest;
    setTextThinkingLevel: (value: ThinkingRequest) => void;
    promptOptimizerProvider: PromptOptimizerProvider | null;
    composerFocusRef: RefObject<HTMLTextAreaElement | null>;
    onPromptFocus: () => void;
    placeholderOverride?: string;
    onSubmit: () => void;
};

type CreationReferenceFilter = "all" | "image" | "video" | "audio" | "file";

/** 与 LJCanvas 首页一致的模式入口，所有动作仍走当前页面的真实状态。 */
export function CreationModeMenu({ mode, onModeChange, disabled = false, showAll = false }: { mode: CreationMode; onModeChange: (mode: CreationMode) => void; disabled?: boolean; showAll?: boolean }) {
    const [open, setOpen] = useState(false);
    const items = [
        { key: "image", label: "图片生成", icon: <ImageIcon aria-hidden="true" /> },
        { key: "video", label: "视频生成", icon: <Video aria-hidden="true" /> },
        { key: "text", label: "文本创作", icon: <MessageSquareText aria-hidden="true" /> },
    ] as const;
    if (showAll) {
        return (
            <div className="creation-mode-tabs is-expanded" role="group" aria-label="创作模式">
                {items.map(({ key, label, icon }) => (
                    <button key={key} type="button" className="creation-mode-button" aria-pressed={key === mode} disabled={disabled} onClick={() => onModeChange(key)}>
                        {key === mode ? <span className="creation-mode-indicator" aria-hidden /> : null}
                        {icon}
                        <span>{label}</span>
                    </button>
                ))}
            </div>
        );
    }
    const active = items.find((item) => item.key === mode)!;
    return (
        <Dropdown
            trigger={["click"]}
            placement="bottomLeft"
            autoFocus
            open={open}
            onOpenChange={setOpen}
            disabled={disabled}
            classNames={{ root: "creation-mode-menu" }}
            menu={{
                selectable: true,
                selectedKeys: [mode],
                items: items.map((item) => ({
                    key: item.key,
                    icon: item.icon,
                    label: (
                        <span className="creation-mode-menu-label">
                            {item.label}
                            {item.key === mode ? <Check aria-hidden="true" /> : null}
                        </span>
                    ),
                })),
                onClick: ({ key }) => {
                    setOpen(false);
                    if (key === "image" || key === "video" || key === "text") onModeChange(key);
                },
            }}
        >
            <button type="button" className="creation-chat-control creation-mode-trigger" disabled={disabled} aria-label={`创作模式：${active.label}`} aria-haspopup="menu" aria-expanded={open}>
                {active.icon}
                <span>{active.label}</span>
                <ChevronDown aria-hidden="true" />
            </button>
        </Dropdown>
    );
}

const CREATION_PROMPT_MIN_HEIGHT = 48;
const CREATION_PROMPT_MAX_HEIGHT = 300;

function clampCreationPromptHeight(height: number) {
    return Math.min(CREATION_PROMPT_MAX_HEIGHT, Math.max(CREATION_PROMPT_MIN_HEIGHT, Math.ceil(height)));
}

function useCreationQuote(userId: string | undefined, request: ModelQuoteRequest | undefined) {
    return useQuery({
        queryKey: ["creation-model-quote", userId, request],
        queryFn: request ? ({ signal }) => quoteModel(request, signal) : skipToken,
        staleTime: 0,
    });
}

export function CreationComposer(props: ComposerProps) {
    const [referenceDragOver, setReferenceDragOver] = useState(false);
    const [previewUrl, setPreviewUrl] = useState("");
    const [previewStorageKey, setPreviewStorageKey] = useState<string | undefined>(undefined);
    const [previewType, setPreviewType] = useState<"image" | "video">("image");
    const [promptOptimizerOpen, setPromptOptimizerOpen] = useState(false);
    const [referenceMenuOpen, setReferenceMenuOpen] = useState(false);
    const [promptHeight, setPromptHeight] = useState(CREATION_PROMPT_MIN_HEIGHT);
    const [referenceFilter, setReferenceFilter] = useState<CreationReferenceFilter>("all");
    const [canDragReferences, setCanDragReferences] = useState(false);
    const [dropTargetReferenceId, setDropTargetReferenceId] = useState<string | null>(null);
    const attachmentTrackRef = useRef<HTMLUListElement>(null);
    const cardDragRef = useRef<{ startX: number; startY: number; moved: boolean } | null>(null);
    const suppressAttachmentClickRef = useRef(false);
    const [trackState, setTrackState] = useState({ canScrollLeft: false, canScrollRight: false, isExpanded: true, isDragging: false });
    const previousAttachmentCountRef = useRef(0);
    const localReferenceInputRef = useRef<HTMLInputElement>(null);
    const interactionBusy = props.busy || props.referenceReplacementBusy || props.referenceUploadBusy || props.referenceDropBusy;
    // 创作页张数等于拆单数，上限按账号同时任务数，硬上限仍为 15。
    const imageBatchLimit = Math.min(15, useGenerationBatchLimit());
    const settingsError = mediaSettingIssues(props.config, props.mode, props.model)
        .map((item) => item.message)
        .join("；");
    const modelOrReferenceIssue = props.textModelIssue || (props.needsContext ? undefined : props.videoReferenceIssue);
    const userId = useUserStore((state) => state.user?.id);
    const submitIssue = userId ? settingsError || modelOrReferenceIssue : undefined;
    const canSubmit = Boolean(props.prompt.trim()) && !interactionBusy && !submitIssue;
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const priceChannel = resolveModelChannel(props.config, props.model);
    // 实际提交单数与 index.tsx 的 taskCount 同样 clamp。
    const imageTaskCount = Math.max(1, Math.min(imageBatchLimit, Math.floor(Number(props.count)) || 1));
    // 服务端按单任务报价，图片按每单 1 张询价，显示时再乘实际单数。
    const quoteRequirements = useMemo(() => (props.mode === "image" ? { ...props.modelRequirements, options: { ...props.modelRequirements.options, count: 1 } } : props.modelRequirements), [props.mode, props.modelRequirements]);
    const quoteRequest = useMemo(() => {
        if (!userId || !creditsEnabled) return undefined;
        return modelQuoteRequest(props.config, props.model, props.mode, quoteRequirements);
    }, [userId, creditsEnabled, props.config, props.mode, props.model, quoteRequirements]);
    const contextRequest = useMemo(() => (userId && creditsEnabled && props.needsContext ? systemModelQuoteRequest(props.config, props.config.textModel, "text") : undefined), [userId, creditsEnabled, props.config, props.needsContext]);
    const quoteQuery = useCreationQuote(userId, quoteRequest);
    const contextQuery = useCreationQuote(userId, contextRequest);
    const contextQuote = contextQuery.data?.quote;
    const routeQuote = quoteQuery.data?.quote;
    const canOptimizePrompt = Boolean(props.promptOptimizerProvider) && (props.mode === "image" || props.mode === "video");
    const optimizerReferences = props.references.filter((reference) => reference.active && reference.kind !== "skill" && !reference.id.startsWith("history:"));
    const credits = requestCreditCost({
        channelMode: priceChannel.scope === "system" ? "remote" : "local",
        modelCosts: priceChannel.modelCosts,
        model: modelOptionName(props.model),
        count: props.mode === "image" ? imageTaskCount : 1,
        seconds: props.mode === "video" ? props.seconds : 1,
        capability: props.mode,
        config: props.config,
        requirements: props.modelRequirements,
    });
    const generationCredits = routeQuote ? batchQuoteTotal(routeQuote.amountMicrocredits, props.mode === "image" ? imageTaskCount : 1) : credits;
    const formattedCredits = userId && creditsEnabled && generationCredits != null ? formatCreditQuote(generationCredits, { roundUp: routeQuote?.billingMode === "image_usage" }) : undefined;
    const costPending = Boolean(quoteRequest) && quoteQuery.isPending && formattedCredits === undefined;
    const estimatedCredits = props.needsContext || routeQuote?.estimated;
    const cost = formattedCredits;
    const quoteDescription = routeQuote && cost !== undefined ? (props.mode === "image" && imageTaskCount > 1 ? `共 ${cost} 积分，单张报价：${modelQuoteDescription(routeQuote)}` : modelQuoteDescription(routeQuote)) : undefined;
    const showWorkingSpinner = interactionBusy || (props.generationActive && !canSubmit);
    const showWorkingGlow = props.generationActive && !canSubmit;
    const compactSubmitText = props.mode === "text" ? "发送" : "生成";
    const compactSubmitLabel = [compactSubmitText, costPending ? "正在查询积分" : cost && `${cost} 积分`].filter(Boolean).join("，");
    const submitLabel = cost !== undefined ? `Submit (${estimatedCredits ? "estimated " : ""}${formattedCredits} credits)` : "Submit";
    const actionLabel = props.referenceUploadBusy
        ? "Uploading references"
        : props.referenceDropBusy
          ? "Adding reference images"
          : props.referenceReplacementBusy
            ? "Replacing a reference image"
            : showWorkingSpinner
              ? "Generating"
              : costPending
                ? "Submit (loading credit quote)"
                : submitLabel;
    const placeholder = props.mode === "text" ? "描述你的故事、角色或想继续讨论的创意" : props.mode === "image" ? "描述画面、人物、场景、构图与风格" : "描述镜头内容、运动、光线与节奏";
    const emptyPlaceholder = "输入你的镜头、画面或故事。也可以添加参考图开始创作";
    const teamTextReferences = Boolean(workspaceTeamId && props.mode === "text");
    const imageReferencesSupported = props.imageProfile.references.maxImages > 0;
    const referencesSupported = props.mode === "image" ? imageReferencesSupported : props.mode !== "video" || props.maxReferences > 0;
    const canAddMoreReferences = referencesSupported && (teamTextReferences || props.attachments.length < props.maxReferences);
    const addReferenceLabel = interactionBusy ? (props.referenceReplacementBusy ? "正在替换参考图" : "生成中暂不能添加参考内容") : canAddMoreReferences ? "添加更多参考内容" : `已达到当前模型的参考内容上限（${props.maxReferences} 个）`;
    const handlePromptContentSizeChange = useCallback((naturalHeight: number) => {
        const nextHeight = clampCreationPromptHeight(naturalHeight);
        setPromptHeight((currentHeight) => (currentHeight === nextHeight ? currentHeight : nextHeight));
    }, []);
    const referenceCounts = useMemo(
        () =>
            props.attachments.reduce(
                (counts, attachment) => {
                    const kind = creationAttachmentKind(attachment);
                    counts[kind] += 1;
                    return counts;
                },
                { image: 0, video: 0, audio: 0, file: 0 },
            ),
        [props.attachments],
    );
    const visibleAttachments = useMemo(() => (referenceFilter === "all" ? props.attachments : props.attachments.filter((attachment) => creationAttachmentKind(attachment) === referenceFilter)), [props.attachments, referenceFilter]);
    const imageSettingsSupported = props.imageProfile.size.parameter !== "none" || props.imageProfile.resolution.supported || props.imageProfile.quality.supported || imageBatchLimit > 1;
    const updateTrackScrollState = useCallback(() => {
        const track = attachmentTrackRef.current;
        if (!track) return;
        setTrackState((current) => ({
            ...current,
            canScrollLeft: track.scrollLeft > 1,
            canScrollRight: track.scrollLeft + track.clientWidth < track.scrollWidth - 1,
        }));
    }, []);
    const setReferencePanelExpanded = useCallback((isExpanded: boolean) => {
        setTrackState((current) => ({ ...current, isExpanded }));
        if (!isExpanded) setReferenceFilter("all");
    }, []);
    useEffect(() => {
        const hadAttachments = previousAttachmentCountRef.current > 0;
        if (!props.attachments.length) setReferencePanelExpanded(false);
        else if (!hadAttachments) setReferencePanelExpanded(true);
        previousAttachmentCountRef.current = props.attachments.length;
        updateTrackScrollState();
    }, [props.attachments.length, setReferencePanelExpanded, updateTrackScrollState]);
    useEffect(() => {
        const query = window.matchMedia("(hover: hover) and (pointer: fine)");
        const update = () => setCanDragReferences(query.matches);
        update();
        query.addEventListener("change", update);
        return () => query.removeEventListener("change", update);
    }, []);
    useEffect(() => {
        const frame = window.requestAnimationFrame(updateTrackScrollState);
        return () => window.cancelAnimationFrame(frame);
    }, [referenceFilter, trackState.isExpanded, updateTrackScrollState, visibleAttachments.length]);
    const beginCardDrag = (event: PointerEvent<HTMLElement>) => {
        if (event.button !== 0 || interactionBusy || !trackState.isExpanded) return;
        if ((event.target as HTMLElement).closest(".creation-reference-card-remove")) return;
        cardDragRef.current = { startX: event.clientX, startY: event.clientY, moved: false };
    };
    const endCardDrag = (event: PointerEvent<HTMLElement>) => {
        const drag = cardDragRef.current;
        if (!drag) return;
        cardDragRef.current = null;
        if (drag.moved) {
            suppressAttachmentClickRef.current = true;
            window.setTimeout(() => {
                suppressAttachmentClickRef.current = false;
            }, 0);
        }
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        setTrackState((current) => ({ ...current, isDragging: false }));
    };
    const moveCardDrag = (event: PointerEvent<HTMLElement>) => {
        const drag = cardDragRef.current;
        if (!drag || drag.moved) return;
        if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <= 4) return;
        drag.moved = true;
        setTrackState((current) => ({ ...current, isDragging: true, isExpanded: true }));
    };
    const previewAttachment = (type: "image" | "video", url: string, storageKey?: string) => {
        if (suppressAttachmentClickRef.current || cardDragRef.current?.moved) return;
        setPreviewType(type);
        setPreviewStorageKey(storageKey);
        setPreviewUrl(url);
    };
    const reorderVisibleAttachments = useCallback(
        (next: CreationAttachment[]) => {
            if (referenceFilter === "all") {
                props.onReorderAttachments(next);
                return;
            }
            const visibleIds = new Set(visibleAttachments.map((attachment) => attachment.id));
            const reordered = [...next];
            props.onReorderAttachments(props.attachments.map((attachment) => (visibleIds.has(attachment.id) ? reordered.shift() || attachment : attachment)));
        },
        [props.attachments, props.onReorderAttachments, referenceFilter, visibleAttachments],
    );
    useEffect(() => {
        if (!canOptimizePrompt) setPromptOptimizerOpen(false);
    }, [canOptimizePrompt]);

    const scrollAttachmentTrack = (direction: -1 | 1) => {
        const track = attachmentTrackRef.current;
        if (!track) return;
        track.scrollBy({ left: direction * Math.max(track.clientWidth * 0.72, 120), behavior: "smooth" });
        window.setTimeout(updateTrackScrollState, 180);
    };
    const imageReferenceAtPoint = (x: number, y: number) => {
        for (const element of document.elementsFromPoint(x, y)) {
            const chip = element.closest<HTMLElement>("[data-mention-reference-id]");
            const referenceId = chip?.dataset.mentionReferenceId;
            const reference = referenceId ? props.references.find((item) => item.id === referenceId) : undefined;
            if (reference?.kind === "image" && reference.attachmentId) return reference;
        }
        return undefined;
    };
    const isHome = props.variant === "empty";
    const surface = (
        <SpotlightSurface
            className={`creation-chat-composer is-${props.variant}${referenceDragOver ? " is-reference-drag-over" : ""}`}
            contentClassName="contents"
            spotlightColor={isHome ? "transparent" : "color-mix(in srgb, var(--user-ink) 12%, transparent)"}
            spotlightRadius={280}
            onDragOver={(event) => {
                if (!hasCreationReferenceDrop(event.dataTransfer)) return;
                if (event.defaultPrevented) {
                    setReferenceDragOver(false);
                    return;
                }
                event.preventDefault();
                const allowed = !interactionBusy;
                event.dataTransfer.dropEffect = allowed ? "copy" : "none";
                setReferenceDragOver(allowed);
            }}
            onDragLeave={(event) => {
                if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setReferenceDragOver(false);
            }}
            onDrop={(event) => {
                setReferenceDragOver(false);
                // 引用标签已处理的文件替换不能再追加一遍。
                if (event.defaultPrevented || !hasCreationReferenceDrop(event.dataTransfer)) return;
                event.preventDefault();
                event.stopPropagation();
                if (interactionBusy) return;
                const drop = readCreationReferenceDrop(event.dataTransfer);
                if (drop) props.onReferenceDrop(drop);
            }}
        >
            {referenceDragOver || props.referenceDropBusy ? (
                <div className="creation-reference-drop-hint" role="status">
                    {props.referenceDropBusy ? "正在添加参考图…" : "松开添加参考图"}
                </div>
            ) : null}
            <div className="creation-chat-writing-surface">
                <div className="creation-chat-editor">
                    <div className="creation-chat-editor-input" style={props.variant === "empty" ? { height: promptHeight } : undefined}>
                        <CanvasResourceMentionTextarea
                            ref={props.composerFocusRef}
                            value={props.prompt}
                            references={props.references}
                            mentionMenuLabels={{ connected: "当前参考", search: "搜索本次对话、参考内容或技能" }}
                            mentionMenuWidth={400}
                            sendOnEnter
                            onFocus={props.onPromptFocus}
                            onChange={props.setPrompt}
                            onSubmit={() => {
                                if (canSubmit) props.onSubmit();
                            }}
                            onContentSizeChange={props.variant === "empty" ? handlePromptContentSizeChange : undefined}
                            containerClassName={`creation-chat-mention-container${props.variant === "empty" ? " h-full" : ""}`}
                            className="creation-chat-mention-editor"
                            style={{ color: "var(--creation-text)" }}
                            placeholder={props.placeholderOverride || (isHome && !teamTextReferences ? emptyPlaceholder : placeholder)}
                            aria-label="创作提示词，可使用 @ 引用当前对话、参考内容或技能；回车发送，Shift+回车换行"
                            spellCheck
                            disabled={interactionBusy}
                            activeDropReferenceId={dropTargetReferenceId}
                            onReferenceFilesDrop={(reference, files) => {
                                const target = props.references.find((item) => item.id === reference.id);
                                if (target?.attachmentId) props.onReplaceReferenceFiles(target.attachmentId, files);
                            }}
                        />
                    </div>
                    {props.attachments.length ? (
                        <div className={`creation-reference-panel${trackState.isExpanded ? " is-expanded" : ""}`} aria-busy={interactionBusy}>
                            {trackState.isExpanded ? (
                                <div className="creation-reference-panel-header">
                                    <div className="creation-reference-filter-tabs" role="group" aria-label="筛选参考内容">
                                        {(
                                            [
                                                { id: "all", label: "全部", count: props.attachments.length },
                                                { id: "image", label: "图片", count: referenceCounts.image },
                                                { id: "video", label: "视频", count: referenceCounts.video },
                                                { id: "audio", label: "音频", count: referenceCounts.audio },
                                                { id: "file", label: "文件", count: referenceCounts.file },
                                            ] as const
                                        ).map((filter) => (
                                            <button key={filter.id} type="button" aria-pressed={referenceFilter === filter.id} className={referenceFilter === filter.id ? "is-active" : undefined} onClick={() => setReferenceFilter(filter.id)}>
                                                {filter.label}
                                                {filter.count ? ` (${filter.count})` : ""}
                                            </button>
                                        ))}
                                    </div>
                                    <div className="creation-reference-panel-actions">
                                        {props.attachments.length ? (
                                            <button type="button" onClick={props.onClearAttachments} disabled={interactionBusy}>
                                                清空全部素材
                                            </button>
                                        ) : null}
                                        <Tooltip title="收起素材面板">
                                            <button type="button" className="creation-reference-panel-collapse" onClick={() => setReferencePanelExpanded(false)} aria-label="收起素材面板">
                                                <Minimize2 aria-hidden="true" />
                                            </button>
                                        </Tooltip>
                                    </div>
                                </div>
                            ) : null}
                            <div className="creation-reference-track-wrapper">
                                <div className="creation-reference-stack-shell">
                                    {trackState.canScrollLeft ? (
                                        <button type="button" className="creation-reference-track-button is-left" onClick={() => scrollAttachmentTrack(-1)} aria-label="向左浏览参考内容" title="向左浏览参考内容">
                                            <ChevronLeft aria-hidden="true" />
                                        </button>
                                    ) : null}
                                    <Reorder.Group<CreationAttachment[]>
                                        as="ul"
                                        ref={attachmentTrackRef}
                                        className={`creation-reference-track${trackState.isExpanded ? " is-expanded" : ""}${trackState.isDragging ? " is-dragging" : ""}${visibleAttachments.length ? "" : " is-empty"}`}
                                        axis="x"
                                        values={visibleAttachments}
                                        onReorder={reorderVisibleAttachments}
                                        layoutScroll
                                        role="list"
                                        aria-label="参考内容轨道"
                                        onScroll={updateTrackScrollState}
                                    >
                                        {visibleAttachments.map((item) => (
                                            <Reorder.Item<CreationAttachment>
                                                key={item.id}
                                                value={item}
                                                layout="position"
                                                drag={trackState.isExpanded && canDragReferences && !interactionBusy}
                                                className="creation-reference-stack-card"
                                                onPointerDown={beginCardDrag}
                                                onPointerMove={moveCardDrag}
                                                onPointerUp={endCardDrag}
                                                onPointerCancel={endCardDrag}
                                                onDragStart={() => {
                                                    setDropTargetReferenceId(null);
                                                    setTrackState((current) => ({ ...current, isDragging: true, isExpanded: true }));
                                                }}
                                                onDrag={(_, info) => {
                                                    if (creationAttachmentKind(item) !== "image") return;
                                                    const target = imageReferenceAtPoint(info.point.x, info.point.y);
                                                    setDropTargetReferenceId(target?.attachmentId !== item.id ? target?.id || null : null);
                                                }}
                                                onDragEnd={(_, info) => {
                                                    const target = creationAttachmentKind(item) === "image" ? imageReferenceAtPoint(info.point.x, info.point.y) : undefined;
                                                    setDropTargetReferenceId(null);
                                                    setTrackState((current) => ({ ...current, isDragging: false, isExpanded: true }));
                                                    if (target?.attachmentId && target.attachmentId !== item.id) props.onReplaceAttachment(target.attachmentId, item);
                                                }}
                                            >
                                                <CreationAttachmentThumbnail item={item} onPreview={previewAttachment} onRemove={props.onRemoveAttachment} />
                                                {props.pinnedIds.includes(item.id) || props.contextPlan?.ids.includes(item.id) ? (
                                                    <span className="pointer-events-none absolute left-1 top-1 rounded-[var(--r-sm)] bg-[var(--creation-surface)] px-1 text-xs text-[var(--creation-text)]">
                                                        {props.pinnedIds.includes(item.id) ? "固定" : "关联"}
                                                    </span>
                                                ) : null}
                                                {props.mode === "video" && trackState.isExpanded && creationAttachmentKind(item) === "image" ? (
                                                    <VideoImageRolePicker
                                                        profile={props.videoProfile}
                                                        className="absolute inset-x-0 bottom-0 z-10 flex items-center justify-center rounded-b-[var(--r-sm)] bg-[var(--creation-surface)] py-0.5 text-xs backdrop-blur-sm"
                                                        role={"role" in item ? item.role : undefined}
                                                        disabled={interactionBusy}
                                                        onChange={(role) => props.onReorderAttachments(props.attachments.map((attachment) => (attachment.id === item.id ? { ...attachment, role } : attachment)))}
                                                    />
                                                ) : null}
                                            </Reorder.Item>
                                        ))}
                                        {!visibleAttachments.length && props.attachments.length ? <li className="creation-reference-filter-empty">该类型暂无参考内容</li> : null}
                                        {referencesSupported && !props.compact ? (
                                            <li className="creation-reference-add-slot">
                                                <Tooltip title={addReferenceLabel}>
                                                    <button type="button" className="creation-reference-add-button" onClick={props.onOpenLibrary} disabled={interactionBusy || !canAddMoreReferences} aria-label={addReferenceLabel}>
                                                        <Plus aria-hidden="true" />
                                                        <span>参考内容</span>
                                                    </button>
                                                </Tooltip>
                                            </li>
                                        ) : null}
                                    </Reorder.Group>
                                    {trackState.canScrollRight ? (
                                        <button type="button" className="creation-reference-track-button is-right" onClick={() => scrollAttachmentTrack(1)} aria-label="向右浏览参考内容" title="向右浏览参考内容">
                                            <ChevronRight aria-hidden="true" />
                                        </button>
                                    ) : null}
                                    {!trackState.isExpanded && props.attachments.length ? (
                                        <Tooltip title="查看全部">
                                            <button type="button" className="creation-reference-panel-expand" onClick={() => setReferencePanelExpanded(true)} aria-label={`查看全部 ${props.attachments.length} 个参考内容`} aria-expanded="false">
                                                <Maximize2 aria-hidden="true" />
                                            </button>
                                        </Tooltip>
                                    ) : null}
                                </div>
                            </div>
                        </div>
                    ) : null}
                </div>
            </div>
            {props.contextPlan && !props.independent && props.mode !== "text" ? (
                <div className="flex items-center gap-2 px-3 py-1 text-xs text-muted-foreground">
                    <span className="shrink-0">{props.contextPlan.ids.length || props.contextPlan.note ? "沿用设定" : "未沿用历史"}</span>
                    <textarea
                        className="min-w-0 flex-1 resize-y rounded-[var(--r-sm)] bg-muted px-2 py-1 text-foreground"
                        aria-label="本次沿用的设定"
                        placeholder="补充设定"
                        rows={2}
                        maxLength={600}
                        value={props.contextPlan.note}
                        onChange={(event) => props.onContextNote(event.target.value)}
                        disabled={interactionBusy}
                    />
                </div>
            ) : null}
            {modelOrReferenceIssue ? (
                <p role="status" className="px-3 pb-2 text-[var(--fs-label)] text-muted-foreground">
                    {modelOrReferenceIssue}
                </p>
            ) : null}
            <footer className="creation-chat-dock">
                <div className="creation-chat-controls" inert={props.planning}>
                    {props.compact && referencesSupported ? (
                        <>
                            <input
                                ref={localReferenceInputRef}
                                type="file"
                                hidden
                                multiple
                                accept={teamTextReferences ? "image/*,video/*" : props.mode === "text" ? "image/*,video/*,audio/*" : creationUploadAccept(props.mode)}
                                disabled={interactionBusy || !canAddMoreReferences}
                                onChange={(event) => {
                                    const files = Array.from(event.currentTarget.files || []);
                                    event.currentTarget.value = "";
                                    if (files.length) props.onUploadReferences(files);
                                }}
                            />
                            <Dropdown
                                trigger={["click"]}
                                placement="bottomLeft"
                                autoFocus
                                open={referenceMenuOpen}
                                onOpenChange={setReferenceMenuOpen}
                                disabled={interactionBusy || !canAddMoreReferences}
                                classNames={{ root: "creation-mode-menu" }}
                                menu={{
                                    items: [
                                        { key: "upload", label: "本地上传", icon: <Upload aria-hidden="true" />, disabled: props.attachments.length >= props.maxReferences, onClick: () => localReferenceInputRef.current?.click() },
                                        { key: "library", label: "素材库", icon: <FolderOpen aria-hidden="true" />, onClick: props.onOpenLibrary },
                                    ],
                                    onClick: () => setReferenceMenuOpen(false),
                                }}
                            >
                                <button
                                    type="button"
                                    className="creation-chat-control creation-reference-trigger"
                                    disabled={interactionBusy || !canAddMoreReferences}
                                    aria-label={props.referenceUploadBusy ? "正在上传参考内容" : addReferenceLabel}
                                    aria-busy={props.referenceUploadBusy}
                                    aria-haspopup="menu"
                                    aria-expanded={referenceMenuOpen}
                                    title={addReferenceLabel}
                                >
                                    {props.referenceUploadBusy ? <LoaderCircle className="motion-safe:animate-spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}
                                </button>
                            </Dropdown>
                        </>
                    ) : null}
                    {props.modeControl}
                    {props.variant === "thread" ? <ModePicker mode={props.mode} onModeChange={props.onModeChange} /> : null}
                    {props.variant === "thread" ? (
                        <button type="button" className="creation-chat-control" aria-pressed={!props.independent} disabled={interactionBusy} onClick={props.onToggleContext} title={props.independent ? "启用自动上下文" : "切换为独立生成"}>
                            <History aria-hidden="true" />
                            <span>{props.independent ? "独立生成" : "自动上下文"}</span>
                        </button>
                    ) : null}
                    {!props.compact && referencesSupported && !props.attachments.length ? (
                        <Tooltip title={addReferenceLabel}>
                            <button type="button" className="creation-chat-control" onClick={props.onOpenLibrary} disabled={interactionBusy || !canAddMoreReferences} aria-label={addReferenceLabel}>
                                <Plus aria-hidden="true" />
                                <span>参考内容</span>
                            </button>
                        </Tooltip>
                    ) : null}
                    {!props.compact ? <VoiceRecordingButton className="creation-voice-trigger" disabled={interactionBusy} onTranscribed={(text) => props.setPrompt(props.prompt.trim() ? `${props.prompt} ${text}` : text)} /> : null}
                    {canOptimizePrompt ? (
                        <Tooltip title="用 AI 优化提示词">
                            <button type="button" className="creation-chat-control" onClick={() => setPromptOptimizerOpen(true)} aria-label="优化提示词" aria-expanded={promptOptimizerOpen} aria-haspopup="dialog">
                                <PenLine />
                                <span>优化</span>
                            </button>
                        </Tooltip>
                    ) : null}
                    <ModelPicker
                        config={props.config}
                        value={props.model}
                        onChange={props.onModelChange}
                        capability={props.mode}
                        onRestoreGuestCapability={(capability) => {
                            if (capability !== "audio") props.onModeChange(capability);
                        }}
                        requirements={props.modelRequirements}
                        matchCurrentRequirements={props.mode !== "video"}
                        className="creation-model-picker"
                        placeholder={`选择${modeLabels[props.mode]}模型`}
                        showSelectedPrice={false}
                        showOptionPrices
                        variant="creation"
                    />
                    {userId && props.mode === "video" ? (
                        <CanvasVideoSettingsPopover
                            config={props.config}
                            compact
                            placement="bottom"
                            onConfigChange={(key, value) => {
                                if (key === "size") props.setRatio(value);
                                else if (key === "vquality") props.setVideoQuality(value.replace(/p$/i, ""));
                            }}
                            renderTrigger={(triggerProps, summary) => (
                                <button type="button" className="creation-chat-control creation-chat-select" {...triggerProps}>
                                    <Settings2 aria-hidden="true" />
                                    <span>{summary}</span>
                                    <ChevronDown aria-hidden="true" />
                                </button>
                            )}
                        />
                    ) : userId && props.mode === "image" && imageSettingsSupported ? (
                        <ImageSettingsMenu {...props} />
                    ) : null}
                    {userId && props.mode === "video" ? <DurationMenu profile={props.videoProfile} seconds={props.seconds} onChange={props.setSeconds} /> : null}
                    {userId && props.mode === "text" ? (
                        <>
                            <Tooltip title={interactionBusy ? "生成中，此开关将在下次发送时生效" : props.textStreaming ? "流式输出已开启" : "流式输出已关闭"}>
                                <button type="button" className="creation-chat-control" aria-pressed={props.textStreaming} disabled={interactionBusy} onClick={() => props.setTextStreaming(!props.textStreaming)}>
                                    <Waves />
                                    <span>流式</span>
                                    {props.textStreaming ? <span className="size-1.5 rounded-full bg-blue-400 shrink-0 shadow-sm" /> : null}
                                </button>
                            </Tooltip>
                            <ThinkingControl levels={props.textThinkingLevels} value={props.textThinkingRequest} resolvedLevel={props.textThinkingLevel} onChange={props.setTextThinkingLevel} disabled={interactionBusy} />
                        </>
                    ) : null}
                    {props.prompt.trim() || props.attachments.length || props.references.some((reference) => reference.active && !reference.mentionGroup) ? (
                        <Tooltip title="清空提示词和参考内容">
                            <button type="button" className="creation-chat-control is-clear" onClick={props.onClearComposer} disabled={interactionBusy} aria-label="清空提示词和参考内容">
                                <Trash2 />
                                <span>清空</span>
                            </button>
                        </Tooltip>
                    ) : null}
                </div>
                <div className="creation-chat-submit-tools">
                    {props.compact ? <VoiceRecordingButton className="creation-voice-trigger" disabled={interactionBusy} onTranscribed={(text) => props.setPrompt(props.prompt.trim() ? `${props.prompt} ${text}` : text)} /> : null}
                    {props.planning ? (
                        <span role="status" className="text-xs text-muted-foreground">
                            正在关联上下文…
                        </span>
                    ) : props.needsContext && userId && creditsEnabled ? (
                        <span className="text-xs text-muted-foreground" title={contextQuote ? modelQuoteDescription(contextQuote) : undefined}>
                            {contextQuote ? `上下文约 ${formatMicrocreditQuote(contextQuote.amountMicrocredits)} 积分` : contextRequest && contextQuery.isPending ? "上下文询价中" : "上下文单独计费"}
                            {cost || costPending ? " · 生成预估" : ""}
                        </span>
                    ) : null}
                    <SubmitButton
                        className={props.compact ? "creation-home-submit" : undefined}
                        shape="default"
                        size="small"
                        cost={cost}
                        costPending={costPending}
                        costTitle={quoteDescription}
                        buttonOverlay={showWorkingGlow ? <WorkingGlow active color="var(--creation-text)" radius="var(--button-radius)" /> : null}
                        disabled={interactionBusy || !canSubmit}
                        loading={showWorkingSpinner}
                        onClick={props.onSubmit}
                        aria-busy={showWorkingSpinner || costPending}
                        label={props.compact && !showWorkingSpinner ? compactSubmitLabel : actionLabel}
                        title={submitIssue || (quoteDescription ?? (!canSubmit && !showWorkingSpinner ? "Enter a prompt to submit" : actionLabel))}
                    />
                </div>
            </footer>
            {props.mode === "image" || props.mode === "video" ? (
                <MediaSettingsNotice
                    config={{ ...props.config, model: props.model }}
                    capability={props.mode}
                    onChange={(field, value) => {
                        if (field === "size") props.setRatio(value);
                        else if (field === "quality") props.setQuality(value);
                        else if (field === "imageResolution") props.setImageResolution(value);
                        else if (field === "imageParameters") props.setImageParameters(value);
                        else if (field === "count") props.setCount(value);
                        else if (field === "videoSeconds") props.setSeconds(value);
                        else if (field === "vquality") props.setVideoQuality(value);
                    }}
                />
            ) : null}
            <CreationMediaPreviewModal
                url={previewUrl}
                storageKey={previewStorageKey}
                type={previewType}
                onClose={() => {
                    setPreviewUrl("");
                    setPreviewStorageKey(undefined);
                }}
            />
        </SpotlightSurface>
    );
    const composer = isHome ? (
        props.compact ? (
            <div className="creation-composer-shell">{surface}</div>
        ) : (
            surface
        )
    ) : (
        <HoverBorderGradient as="div" duration={2.2} containerClassName="creation-composer-shell" className="creation-composer-shell-inner">
            {surface}
        </HoverBorderGradient>
    );

    if (!promptOptimizerOpen) return composer;

    return (
        <Suspense fallback={composer}>
            <CanvasPromptOptimizerDrawer
                open={promptOptimizerOpen}
                prompt={props.prompt}
                generationMode={props.mode === "video" ? "video" : "image"}
                targetModel={modelOptionName(props.model) || props.model}
                targetProtocol={priceChannel.modelCosts?.find((item) => item.model === modelOptionName(props.model))?.protocol || priceChannel.interfaceType}
                config={props.config}
                optimizerModel={props.config.textModel}
                references={optimizerReferences}
                provider={props.promptOptimizerProvider}
                onClose={() => setPromptOptimizerOpen(false)}
                onApply={props.setPrompt}
            >
                {composer}
            </CanvasPromptOptimizerDrawer>
        </Suspense>
    );
}

const creationModeItems: { mode: CreationMode; icon: ReactNode; label: string }[] = [
    { mode: "video", icon: <Film />, label: "视频" },
    { mode: "image", icon: <ImageIcon />, label: "图片" },
    { mode: "text", icon: <MessageSquareText />, label: "文本" },
];

type CreationModeKey = CreationMode | "agent";

const homeModeOptions: { mode: CreationModeKey; icon: ReactNode; label: string }[] = [...creationModeItems, { mode: "agent", icon: <Orbit />, label: "Agent" }];

const folderTabLeadingSpring = { type: "spring", stiffness: 540, damping: 42, mass: 0.6 } as const;
const folderTabTrailingSpring = { type: "spring", stiffness: 280, damping: 32, mass: 0.8 } as const;

export function CreationModeCard({ mode, agentActive, onModeChange, onAgentSelect, children }: { mode: CreationMode; agentActive: boolean; onModeChange: (mode: CreationMode) => void; onAgentSelect: () => void; children: ReactNode }) {
    const reducedMotion = useReducedMotion();
    const activeKey: CreationModeKey = agentActive ? "agent" : mode;
    const activeIndex = homeModeOptions.findIndex((item) => item.mode === activeKey);
    const [slide, setSlide] = useState({ index: activeIndex, direction: 0 });
    if (slide.index !== activeIndex) setSlide({ index: activeIndex, direction: Math.sign(activeIndex - slide.index) });
    const step = 100 / homeModeOptions.length;
    const tabTransition: Transition = reducedMotion
        ? { duration: 0 }
        : {
              left: slide.direction < 0 ? folderTabLeadingSpring : folderTabTrailingSpring,
              right: slide.direction > 0 ? folderTabLeadingSpring : folderTabTrailingSpring,
          };
    return (
        <HoverBorderGradient as="div" duration={2.2} containerClassName="creation-mode-card" className="creation-mode-card-inner">
            <div className="creation-mode-folder" role="group" aria-label="创作模式" data-active-mode={activeKey} style={{ "--creation-mode-count": homeModeOptions.length } as CSSProperties}>
                <motion.span className="creation-mode-folder-tab" aria-hidden initial={false} animate={{ left: `${activeIndex * step}%`, right: `${(homeModeOptions.length - 1 - activeIndex) * step}%` }} transition={tabTransition}>
                    <CreationModeFolderWing side="start" />
                    <CreationModeFolderWing side="end" />
                </motion.span>
                {homeModeOptions.map(({ mode: next, icon, label }) => (
                    <button
                        key={next}
                        type="button"
                        className="creation-mode-folder-button"
                        data-mode={next}
                        aria-pressed={activeKey === next}
                        aria-label={next === "agent" ? label : `${label}生成`}
                        onClick={() => {
                            if (next === activeKey) return;
                            if (next === "agent") onAgentSelect();
                            else onModeChange(next);
                        }}
                    >
                        {icon}
                        <span>{label}</span>
                        {next === "agent" && <i className="creation-mode-spark" aria-hidden />}
                    </button>
                ))}
            </div>
            <div className="creation-mode-panel">{children}</div>
        </HoverBorderGradient>
    );
}

function CreationModeFolderWing({ side }: { side: "start" | "end" }) {
    return (
        <svg className={`creation-mode-folder-wing is-${side}`} viewBox="0 0 30 48" preserveAspectRatio="none" aria-hidden focusable="false">
            <path d="M30 0H28C14 0 14 48 0 48H30Z" />
        </svg>
    );
}

function CreationModeTabs({ mode, onModeChange, orientation = "horizontal" }: { mode: CreationMode; onModeChange: (mode: CreationMode) => void; orientation?: "horizontal" | "vertical" }) {
    const reducedMotion = useReducedMotion();
    const indicator = (pressed: boolean) => (pressed ? <motion.span layoutId={`creation-mode-indicator-${orientation}`} className="creation-mode-indicator" aria-hidden transition={reducedMotion ? { duration: 0 } : aceternityMotion.spring.dock} /> : null);
    return (
        <LayoutGroup id={`creation-mode-tabs-${orientation}`}>
            <div className="creation-mode-tabs" role="group" aria-label="创作模式" data-active-mode={mode} data-orientation={orientation} style={{ gridTemplateColumns: orientation === "vertical" ? "minmax(0, 1fr)" : "repeat(3, minmax(0, 1fr))" }}>
                {creationModeItems.map((item) => (
                    <button key={item.mode} type="button" className="creation-mode-button" data-mode={item.mode} aria-pressed={item.mode === mode} aria-label={`${item.label}生成`} onClick={() => onModeChange(item.mode)}>
                        {indicator(item.mode === mode)}
                        {item.icon}
                        <span>{item.label}</span>
                    </button>
                ))}
            </div>
        </LayoutGroup>
    );
}

function ModePicker({ mode, onModeChange }: { mode: CreationMode; onModeChange: (mode: CreationMode) => void }) {
    return <CreationModeTabs mode={mode} onModeChange={onModeChange} />;
}

function ImageSettingsMenu(props: ComposerProps) {
    const [open, setOpen] = useState(false);
    const imageBatchLimit = Math.min(15, useGenerationBatchLimit());
    const activeQualityOptions = props.imageProfile.quality.values.map((value) => qualityOptions.find((item) => item.value === value) || { value, label: imageQualityLabel(value), description: "模型支持的质量/分辨率" });
    const qualityLabel = activeQualityOptions.find((item) => item.value === props.quality)?.label || qualityOptions.find((item) => item.value === props.quality)?.label || props.quality || "自动";
    const imageSettings = { ...props.config, model: props.model, size: props.ratio, quality: props.quality, imageResolution: props.imageResolution, imageParameters: props.imageParameters, count: props.count };
    const declaredImageSettings = props.imageProfile.parameters ? preserveImageSettings(props.imageProfile, imageSettings) : undefined;
    const imageSize = declaredImageSettings?.size ?? props.ratio;
    const imageResolution = declaredImageSettings?.imageResolution ?? props.imageResolution;
    const imageResolutionSupported = props.imageProfile.resolution.supported;
    // 尺寸/比例/分辨率选项取同显示名分组内全部模型的并集，路由模型只决定发送参数。
    const mergedProfile = mergedImageCapabilityConfig(props.config, props.model || props.config.imageModel);
    const pixelPresets = imagePixelSizeDisplayPresets(props.imageProfile);
    const usesImageResolutionPicker = !imageResolutionSupported && supportsImageResolutionPresets(mergedProfile.size);
    const imageResolutionOptions = pixelPresets.length ? pixelPresets : usesImageResolutionPicker ? buildImageResolutionOptions(mergedProfile.size.values) : [];
    const referenceImageSize = mergedProfile.size.allowCustom ? props.referenceImageSize : undefined;
    const referenceImageSizeValue = referenceImageSize ? String(referenceImageSize.width) + "x" + String(referenceImageSize.height) : "";
    const referenceImageSizeLabel = referenceImageSize ? String(referenceImageSize.width) + " × " + String(referenceImageSize.height) : "";
    const referenceImageSizeSelected = Boolean(referenceImageSizeValue && props.ratio === referenceImageSizeValue);
    const selectReferenceImageSize = () => {
        if (!referenceImageSizeValue) return;
        props.setRatio(referenceImageSizeValue);
    };
    const declaredAspectRatio = mergedProfile.size.parameter === "none" ? parseImageParameters(declaredImageSettings?.imageParameters ?? props.imageParameters).aspectRatio : undefined;
    const summarySize = mergedProfile.size.parameter !== "none" ? imageSize : typeof declaredAspectRatio === "string" ? declaredAspectRatio : "";
    const summary = [
        ...(summarySize ? [referenceImageSizeSelected ? referenceImageSizeLabel : imageResolutionOptions.length ? formatImageResolutionSize(summarySize, imageResolutionOptions) : (imageSizePresentation(summarySize)?.ratio ?? summarySize)] : []),
        ...(imageResolutionSupported ? [!imageResolution || imageResolution.toLowerCase() === "auto" ? "自动分辨率" : imageResolution.toUpperCase()] : []),
        ...(props.imageProfile.quality.supported ? [qualityLabel] : []),
        ...(imageBatchLimit > 1 ? [`${props.count} 张`] : []),
    ].join(" · ");
    const panel = props.imageProfile.parameters ? (
        <div className="creation-parameter-menu">
            <ImageParameterFields
                profile={props.imageProfile}
                countLimit={imageBatchLimit}
                config={imageSettings}
                showSizeAsRatio
                onChange={(key, value) => {
                    const setters = {
                        size: props.setRatio,
                        quality: props.setQuality,
                        imageResolution: props.setImageResolution,
                        imageParameters: props.setImageParameters,
                        count: props.setCount,
                        transparentBackground: props.setTransparentBackground,
                    };
                    setters[key](value);
                }}
            />
        </div>
    ) : (
        <div className="creation-parameter-menu">
            <ImageSizePicker
                profile={mergedProfile}
                size={props.ratio}
                quality={props.quality}
                imageResolution={props.imageResolution}
                onChange={(size, quality, resolution) => {
                    props.setRatio(size);
                    if (quality) props.setQuality(quality);
                    if (resolution) props.setImageResolution(resolution);
                }}
            />
            {referenceImageSizeValue ? (
                <button type="button" className="creation-custom-trigger" onClick={selectReferenceImageSize}>
                    使用参考图尺寸 · {referenceImageSizeLabel}
                </button>
            ) : null}
            {props.imageProfile.quality.supported && !imageResolutionUsesQuality(mergedProfile) ? (
                <SettingSection title={activeQualityOptions.some((item) => item.value === "1k" || item.value === "2k") ? "分辨率" : "图片质量"} value={qualityLabel}>
                    <div className="creation-choice-grid is-quality">
                        {activeQualityOptions.map((option) => (
                            <button key={option.value} type="button" aria-pressed={option.value === props.quality} className={option.value === props.quality ? "is-selected" : ""} onClick={() => props.setQuality(option.value)}>
                                <span>{option.label}</span>
                                <small>{option.description}</small>
                            </button>
                        ))}
                    </div>
                </SettingSection>
            ) : null}
            {imageBatchLimit > 1 ? (
                <SettingSection title="生成张数" value={`${props.count} 张`}>
                    <div className="creation-parameter-content">
                        <div className="creation-choice-grid is-count">
                            {countOptions
                                .filter((option) => Number(option) <= imageBatchLimit)
                                .map((option) => (
                                    <button key={option} type="button" aria-pressed={option === props.count} className={option === props.count ? "is-selected" : ""} onClick={() => props.setCount(option)}>
                                        {option}
                                    </button>
                                ))}
                        </div>
                        <label className="creation-custom-value">
                            <span>自定义</span>
                            <input
                                inputMode="numeric"
                                pattern="[0-9]*"
                                value={props.count}
                                onChange={(event) => props.setCount(String(Math.max(1, Math.min(imageBatchLimit, Number(event.target.value) || 1))))}
                                aria-label={`生成张数，范围 1 到 ${imageBatchLimit}`}
                            />
                            <em>张</em>
                        </label>
                    </div>
                </SettingSection>
            ) : null}
        </div>
    );
    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            trigger="click"
            placement="bottomLeft"
            align={{ offset: [0, 0], overflow: { adjustY: true, shiftX: true, shiftY: true } }}
            arrow={false}
            classNames={{
                root: "creation-control-popover is-image-settings",
                container: "creation-control-popover-surface",
                content: "creation-control-popover-content",
            }}
            content={
                <>
                    <h3 className="creation-image-settings-title">图片设置</h3>
                    {panel}
                </>
            }
        >
            <button type="button" className="creation-chat-control creation-chat-select" aria-label={`生成设置：${summary}`} aria-expanded={open}>
                <Settings2 aria-hidden="true" />
                <span>{summary}</span>
                <ChevronDown aria-hidden="true" />
            </button>
        </Popover>
    );
}

function SettingSection({ title, value, children }: { title: string; value?: string; children: ReactNode }) {
    return (
        <section className="creation-parameter-section">
            <header>
                <h3>{title}</h3>
                {value ? <span>{value}</span> : null}
            </header>
            {children}
        </section>
    );
}

// 首页与 Agent 共用离散档位滑条，保留模型默认意图，不把它提前固化为某个档位。
function ThinkingControl({ levels, value, resolvedLevel, onChange, disabled }: { levels: ThinkingLevel[]; value: ThinkingRequest; resolvedLevel: ThinkingLevel | ""; onChange: (value: ThinkingRequest) => void; disabled: boolean }) {
    if (!levels.length) return null;
    return (
        <div className="creation-thinking-inline">
            <ThinkingLevelSlider levels={levels} value={value} resolvedLevel={resolvedLevel} onChange={onChange} disabled={disabled} />
        </div>
    );
}

function DurationMenu({ profile, seconds, onChange, protocol }: { profile: VideoCapabilityConfig; seconds: string; onChange: (value: string) => void; protocol?: string }) {
    const [open, setOpen] = useState(false);
    const value = Number(normalizeVideoValue(profile, { seconds }, protocol).seconds);
    const presets = profile.duration.selection === "enum" ? videoDurationOptions(profile) : [];
    const fallbackPreset = presets.length ? presets : [profile.duration.default];
    const min = profile.duration.selection === "range" ? profile.duration.min || 1 : Math.min(...fallbackPreset);
    const max = profile.duration.selection === "range" ? Math.max(min, profile.duration.max || min) : Math.max(...fallbackPreset);
    const step = Math.max(1, profile.duration.step || 1);
    const durationControl =
        profile.duration.selection === "range" ? (
            <>
                <input className="h-8 w-full" style={{ accentColor: "var(--creation-text)" }} type="range" min={min} max={max} step={step} value={value} aria-label="视频时长（秒）" onChange={(event) => onChange(event.target.value)} />
                <div className="flex justify-between px-0.5 text-[var(--fs-tiny)] text-[var(--creation-muted)]">
                    <span>{min}s</span>
                    <span>{max}s</span>
                </div>
                <label className="creation-custom-value is-duration">
                    <span>自定义时长</span>
                    <span className="creation-duration-custom-field">
                        <input
                            type="number"
                            min={min}
                            max={max}
                            step={step}
                            inputMode="numeric"
                            value={seconds}
                            onFocus={(event) => event.currentTarget.select()}
                            onBlur={() => onChange(String(value))}
                            onChange={(event) => onChange(event.target.value)}
                            aria-label="自定义视频时长，单位秒"
                        />
                        <em>秒</em>
                    </span>
                </label>
            </>
        ) : (
            <div className="creation-duration-choices">
                {presets.map((item) => (
                    <button key={item} type="button" className={item === value ? "is-selected" : ""} onClick={() => onChange(String(item))}>
                        {item}s
                    </button>
                ))}
            </div>
        );
    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            trigger="click"
            placement="bottom"
            arrow={false}
            classNames={{ root: "creation-control-popover", container: "creation-control-popover-surface", content: "creation-control-popover-content" }}
            content={
                <div className="creation-duration-menu">
                    <div className="creation-duration-heading">
                        <span>时长</span>
                        <strong>{value} 秒</strong>
                    </div>
                    {durationControl}
                </div>
            }
        >
            <button type="button" className="creation-chat-control creation-chat-select is-duration" aria-label={`视频时长：${value}秒`} aria-expanded={open}>
                <Clock3 aria-hidden="true" />
                <span>{value}s</span>
                <ChevronDown aria-hidden="true" />
            </button>
        </Popover>
    );
}
