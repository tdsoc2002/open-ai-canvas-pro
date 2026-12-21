import { useEffect, useMemo, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { BookOpenCheck, Brush, FileText, Image as ImageIcon, Music2, Video } from "@/components/ui/icons";

import type { CanvasNodeRenderLOD } from "@/lib/canvas/canvas-node-lod";
import type { VideoPlaybackRequest } from "@/components/video-player";
import { canvasRichTextHTML } from "@/lib/canvas/canvas-rich-text";
import { isMarkdownText } from "@/lib/canvas/canvas-text-format";
import { canvasTextFontSize } from "@/lib/canvas/canvas-text-scale";
import { loadCanvasDrawingPreview } from "@/lib/canvas/canvas-drawing-storage";
import { producedModelLabel } from "@/lib/canvas/produced-model";
import { useConfigStore } from "@/stores/use-config-store";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { formatBytes } from "@/lib/image-utils";
import { mediaDimensions } from "@/lib/canvas/canvas-media-versions";
import { translate } from "@/i18n";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { isResourceUrl } from "@/services/api/resources";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { ART_CRITIQUE_NODE_TYPE } from "@/lib/art-critique/contracts";
import { splitMentionText } from "./canvas-mention-editable";
import { CanvasResourceMentionTextarea } from "./canvas-resource-mention-textarea";
import { CanvasFileUploadContent } from "./canvas-file-upload-content";
import { MarkdownTextPreview } from "./canvas-markdown-text-preview";
import { ColorGradeNodeContent } from "./nodes/color-grade-node";
import { PanoramaNodeContent } from "./nodes/panorama-node";
import { ArtCritiqueNodeContent } from "./nodes/ai-art-critique-node";
import { MediaConversionNodeContent } from "./nodes/media-conversion-node";
import { MEDIA_CONVERSION_NODE_TYPE } from "@/lib/media-conversion/contracts";
import { AudioNodeContent, EmptyImageContent, EmptyMediaIcon, EmptyVideoContent, ImageNodeContent, VideoNodeContent } from "./canvas-node-media-content";
import { ErrorContent, LoadingContent, UnknownNodeContent } from "./canvas-node-status-content";

export type CanvasNodeContentProps = {
    node: CanvasNodeData;
    draftPrompt?: string;
    theme: CanvasTheme;
    renderLOD?: CanvasNodeRenderLOD;
    isEditingContent: boolean;
    contentReadOnly?: boolean;
    textareaRef: RefObject<HTMLTextAreaElement | null>;
    isBatchRoot: boolean;
    batchCount: number;
    batchPreviewNodes?: CanvasNodeData[];
    batchExpanded: boolean;
    batchOpening: boolean;
    batchRecovering: boolean;
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    drawingProjectId?: string;
    isSelected?: boolean;
    isHovered?: boolean;
    onOpenDrawing?: (node: CanvasNodeData) => void;
    onContentChange: (nodeId: string, content: string) => void;
    onStopEditing: () => void;
    mentionReferences: CanvasResourceReference[];
    onRetry?: (node: CanvasNodeData) => void;
    onReloadResource?: (node: CanvasNodeData) => void;
    onOpenTaskDetails?: (node: CanvasNodeData) => void;
    onToggleBatch?: () => void;
    disableMediaEffects?: boolean;
    mediaPlayback?: VideoPlaybackRequest;
};

/** 由页面 renderNodeContent 渲染的节点；CanvasNode 的 memo 只对这些节点比较该回调。 */
export function canvasNodeUsesCustomContent(node: CanvasNodeData, isEditingContent = false) {
    return (
        node.type === CanvasNodeType.Script ||
        node.type === CanvasNodeType.BatchTable ||
        Boolean(node.metadata?.previsSceneId) ||
        (node.metadata?.workflowKind === "character" && Boolean(node.metadata.characterAssetId || node.metadata.officialAssetId || node.metadata.sharedCharacter)) ||
        (node.metadata?.workflowKind === "story_input" && !isEditingContent) ||
        (node.metadata?.workflowKind === "styleboard" && !node.metadata.content)
    );
}

/**
 * 内容区是否自己展示“生成中 / 失败”状态（与下方 CanvasNodeContent 的分支保持一致）。
 * 自己展示时节点外层不再叠加同义的状态徽章，避免同一状态出现两遍。
 */
export function canvasNodeRendersStatusContent(node: CanvasNodeData, options: { isBatchRoot: boolean; isEditingContent: boolean; hasCustomRenderer: boolean }) {
    const status = node.metadata?.status;
    if (status !== "loading" && status !== "error") return false;
    if (node.metadata?.fileUpload) return false;
    if (options.hasCustomRenderer && node.type === CanvasNodeType.Script) return true;
    if (options.hasCustomRenderer && canvasNodeUsesCustomContent(node, options.isEditingContent)) return false;
    if (node.type === ART_CRITIQUE_NODE_TYPE || node.type === MEDIA_CONVERSION_NODE_TYPE) return false;
    if (options.isBatchRoot) return !node.metadata?.content && !node.metadata?.storageKey;
    return true;
}

export function CanvasNodeContent(props: CanvasNodeContentProps) {
    if (props.node.metadata?.fileUpload) return <CanvasFileUploadContent node={props.node} theme={props.theme} reduceMotion={props.disableMediaEffects} />;
    if (props.renderLOD === "shell") return <CanvasNodeShellContent node={props.node} theme={props.theme} />;
    // 预览与完整节点直接返回同一媒体组件，缩放时不重挂图片、视频封面或播放器。
    if (props.node.type === CanvasNodeType.Image && props.renderLOD !== "full" && (props.node.metadata?.content || props.node.metadata?.storageKey)) {
        return <ImageNodeContent {...props} />;
    }
    if (props.renderLOD === "preview") {
        const { node, theme } = props;
        if (node.type === CanvasNodeType.Video && node.metadata?.status === "loading") return <LoadingContent node={node} theme={theme} />;
        if (node.type === CanvasNodeType.Video && (node.metadata?.content || node.metadata?.storageKey) && node.metadata?.status !== "error") return <VideoNodeContent {...props} />;
        return <CanvasNodeShellContent node={node} theme={theme} />;
    }
    const hasCustomContent = canvasNodeUsesCustomContent(props.node, props.isEditingContent);
    if (hasCustomContent && props.renderNodeContent) return props.renderNodeContent(props.node);
    if (props.node.type === ART_CRITIQUE_NODE_TYPE) return <ArtCritiqueNodeContent node={props.node} />;
    if (props.node.type === MEDIA_CONVERSION_NODE_TYPE) return <MediaConversionNodeContent node={props.node} theme={props.theme} />;
    if (props.isBatchRoot) return <ImageNodeContent {...props} />;
    if (props.node.metadata?.status === "loading") return <LoadingContent node={props.node} theme={props.theme} />;
    if (props.node.metadata?.status === "error") return <ErrorContent node={props.node} theme={props.theme} onRetry={props.onRetry} onReloadResource={props.onReloadResource} onOpenTaskDetails={props.onOpenTaskDetails} />;

    const pluginDefinition = getNodeDefinition(props.node.type)?.plugin;
    if (pluginDefinition) return <PluginCanvasNodeContent {...props} renderer={pluginDefinition.renderer} schema={pluginDefinition.schema} />;
    const Renderer = nodeContentRenderers[props.node.type];
    return Renderer ? <Renderer {...props} /> : <UnknownNodeContent theme={props.theme} />;
}

function CanvasNodeShellContent({ node, theme }: { node: CanvasNodeData; theme: CanvasTheme }) {
    const isEmptyIdle = !node.metadata?.content && !node.metadata?.storageKey && node.metadata?.status !== "loading" && node.metadata?.status !== "error";
    if (isEmptyIdle) {
        if (node.type === CanvasNodeType.Video) return <EmptyVideoContent theme={theme} />;
        if (node.type === CanvasNodeType.Image) return <EmptyMediaIcon icon="image" label="空图片节点" theme={theme} />;
        if (node.type === CanvasNodeType.Audio) return <EmptyMediaIcon icon="audio" label="空音频节点" theme={theme} iconWidth={32} />;
        if (node.type === CanvasNodeType.Text && !node.metadata?.richText && !node.metadata?.prompt && !node.metadata?.composerContent) {
            return <EmptyMediaIcon icon="text" label="空文本节点" theme={theme} iconWidth={40} />;
        }
    }
    const Icon = node.type === CanvasNodeType.Video ? Video : node.type === CanvasNodeType.Audio ? Music2 : node.type === CanvasNodeType.Image ? ImageIcon : node.type === CanvasNodeType.Drawing ? Brush : FileText;
    return (
        <div className="flex size-full flex-col items-center justify-center gap-2 rounded-[var(--node-radius)] px-3 text-center" style={{ background: theme.node.fill, color: theme.node.muted }}>
            <Icon className="size-6 opacity-40" />
            <span className="max-w-full truncate text-xs font-medium" title={node.title}>
                {node.title || "画布节点"}
            </span>
        </div>
    );
}

function PluginCanvasNodeContent({ node, theme, renderer, schema }: CanvasNodeContentProps & { renderer: "declarative" | "sandbox"; schema: Record<string, unknown> }) {
    if (renderer === "sandbox") {
        return (
            <div className="flex h-full w-full items-center justify-center p-4 text-center text-xs" style={{ color: theme.node.placeholder }}>
                插件节点等待隔离运行时
            </div>
        );
    }
    const data = node.metadata?.pluginData || {};
    const fields = Object.keys(schema.properties && typeof schema.properties === "object" ? (schema.properties as Record<string, unknown>) : schema);
    return (
        <div className="flex h-full w-full flex-col gap-3 overflow-auto p-4 pt-10 text-xs" style={{ color: theme.node.text }}>
            {fields.length ? (
                fields.map((field) => (
                    <div key={field} className="flex flex-col gap-1">
                        <span className="font-medium opacity-60">{field}</span>
                        <span className="whitespace-pre-wrap break-words opacity-90">{formatPluginValue(data[field] ?? (field === "content" ? node.metadata?.content : undefined))}</span>
                    </div>
                ))
            ) : (
                <span className="whitespace-pre-wrap break-words">{node.metadata?.content || "插件节点"}</span>
            )}
        </div>
    );
}

function formatPluginValue(value: unknown) {
    if (value === undefined || value === null || value === "") return "未设置";
    return typeof value === "string" ? value : JSON.stringify(value);
}

const nodeContentRenderers: Partial<Record<string, (props: CanvasNodeContentProps) => ReactNode>> = {
    [CanvasNodeType.Text]: TextContent,
    [CanvasNodeType.Script]: UnknownNodeContent,
    [CanvasNodeType.Skill]: SkillContent,
    [CanvasNodeType.Image]: ImageNodeContent,
    [CanvasNodeType.Video]: VideoNodeContent,
    [CanvasNodeType.Audio]: AudioNodeContent,
    [CanvasNodeType.Drawing]: DrawingContent,
    [CanvasNodeType.Frame]: UnknownNodeContent,
    [CanvasNodeType.Panorama]: PanoramaNodeContent,
    [CanvasNodeType.ColorGrade]: ColorGradeNodeContent,
};

function DrawingContent({ node, theme, drawingProjectId, isSelected = false, isHovered = false, onOpenDrawing }: CanvasNodeContentProps) {
    const shapeCount = node.metadata?.drawingShapeCount || 0;
    const pageCount = node.metadata?.drawingPageCount || 1;
    const [previewUrl, setPreviewUrl] = useState(node.metadata?.drawingPreviewUrl || "");

    useEffect(() => {
        const drawingId = node.metadata?.drawingId;
        const fallbackPreview = node.metadata?.drawingPreviewUrl || "";
        setPreviewUrl(fallbackPreview);
        if (!drawingProjectId || !drawingId) return;
        let active = true;
        let objectUrl = "";
        void loadCanvasDrawingPreview(drawingProjectId, drawingId)
            .then((preview) => {
                if (!active) return;
                if (!preview) {
                    setPreviewUrl(fallbackPreview);
                    return;
                }
                objectUrl = URL.createObjectURL(preview);
                setPreviewUrl(objectUrl);
            })
            .catch((error) => console.warn("读取绘图节点预览失败", error));
        return () => {
            active = false;
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [drawingProjectId, node.metadata?.drawingId, node.metadata?.drawingPreviewUrl, node.metadata?.drawingRevision]);

    const statsLabel = shapeCount > 0 ? (pageCount > 1 ? `${shapeCount} 个图形 · ${pageCount} 页` : `${shapeCount} 个图形`) : "";
    const buttonStyle = {
        "--drawing-btn-bg": `color-mix(in srgb, ${theme.node.text} 7%, ${theme.node.fill})`,
        "--drawing-btn-hover": `color-mix(in srgb, ${theme.node.text} 13%, ${theme.node.fill})`,
        "--drawing-btn-border": `color-mix(in srgb, ${theme.node.text} 14%, transparent)`,
        "--drawing-btn-border-hover": `color-mix(in srgb, ${theme.node.text} 24%, transparent)`,
        color: theme.node.text,
        outlineColor: theme.accent.primary,
    } as CSSProperties;

    if (!previewUrl) {
        return (
            <div className="flex size-full flex-col items-center justify-center gap-3.5 overflow-hidden px-4" style={{ background: theme.node.fill, color: theme.node.text }}>
                <Brush className="pointer-events-none size-10 shrink-0" strokeWidth={1.5} style={{ color: `color-mix(in srgb, ${theme.node.muted} 72%, ${theme.node.fill})` }} aria-hidden="true" />
                {statsLabel ? (
                    <span className="pointer-events-none text-[var(--fs-tiny)] tabular-nums" style={{ color: theme.node.muted }}>
                        {statsLabel}
                    </span>
                ) : null}
                {onOpenDrawing ? (
                    <button
                        type="button"
                        data-canvas-no-zoom
                        className="canvas-node-tool-button inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--drawing-btn-border)] bg-[var(--drawing-btn-bg)] px-3.5 text-xs font-medium hover:border-[var(--drawing-btn-border-hover)] hover:bg-[var(--drawing-btn-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                        style={buttonStyle}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        onDoubleClick={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            onOpenDrawing(node);
                        }}
                    >
                        打开绘图
                    </button>
                ) : null}
            </div>
        );
    }

    return (
        <div className="relative size-full overflow-hidden bg-white" style={{ color: theme.node.text }}>
            <img src={previewUrl} alt="绘图预览" className="pointer-events-none absolute inset-0 size-full select-none object-contain p-2" draggable={false} />
            {statsLabel ? (
                <span
                    className="pointer-events-none absolute bottom-2.5 left-2.5 rounded-md border px-2 py-1 text-[var(--fs-tiny)] font-medium leading-none tabular-nums backdrop-blur-md"
                    style={{
                        background: theme.toolbar.panel,
                        borderColor: theme.toolbar.border,
                        color: theme.node.muted,
                    }}
                >
                    {statsLabel}
                </span>
            ) : null}
            {onOpenDrawing ? (
                <div
                    className={`absolute bottom-3 left-1/2 z-[var(--node-z-overlay)] -translate-x-1/2 motion-safe:transition motion-safe:duration-200 ${isSelected || isHovered ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-2 opacity-0"}`}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                >
                    <button
                        type="button"
                        data-canvas-no-zoom
                        className="canvas-node-tool-button inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--drawing-btn-border)] bg-[var(--drawing-btn-bg)] px-3.5 text-xs font-medium shadow-[var(--elevation-card)] hover:border-[var(--drawing-btn-border-hover)] hover:bg-[var(--drawing-btn-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                        style={buttonStyle}
                        onClick={(event) => {
                            event.stopPropagation();
                            onOpenDrawing(node);
                        }}
                    >
                        <Brush className="size-3.5 shrink-0" />
                        打开绘图
                    </button>
                </div>
            ) : null}
        </div>
    );
}

// 大文件按完整行分块，浏览器只对滚动窗口附近的正文排版。保留原始换行，选中复制与编辑共享同一份文本。
function PlainTextPreview({ text }: { text: string }) {
    return useMemo(() => {
        const linesPerBlock = 1024;
        if (text.length < linesPerBlock) return text;
        const blocks: ReactNode[] = [];
        let start = 0;
        let lines = 0;
        for (let pos = text.indexOf("\n"); pos >= 0; pos = text.indexOf("\n", pos + 1)) {
            if (++lines < linesPerBlock) continue;
            blocks.push(
                <span key={start} className="inline-block w-full align-top" style={{ contentVisibility: "auto", containIntrinsicBlockSize: `auto ${lines}lh` }}>
                    {text.slice(start, pos + 1)}
                </span>,
            );
            lines = 0;
            start = pos + 1;
        }
        if (!blocks.length) return text;
        if (start < text.length) blocks.push(text.slice(start));
        return blocks;
    }, [text]);
}

function TextContent({ node, theme, draftPrompt = "", isEditingContent, contentReadOnly, textareaRef, mentionReferences, onContentChange, onStopEditing }: CanvasNodeContentProps) {
    const fontSize = canvasTextFontSize(node.width, node.height, node.metadata?.fontSize);
    const textStyle = { fontSize: `${fontSize}px`, lineHeight: `${Math.round(fontSize * 1.65)}px`, color: theme.node.text, boxSizing: "border-box" } as CSSProperties;
    const richTextHTML = useMemo(() => canvasRichTextHTML(node.metadata?.richText), [node.metadata?.richText]);
    const markdown = isMarkdownText(node);
    const rawContent = node.metadata?.content || "";
    const prompt = node.metadata?.prompt || "";
    // 兼容已经被旧同步逻辑写成资源 URL 的文本节点：上传文本时 prompt
    // 保存的是原文，可在远端修复完成前先恢复展示与编辑内容。
    const textContent = isResourceUrl(rawContent) && prompt && !isResourceUrl(prompt) ? prompt : rawContent;
    const draftPreview = draftPrompt.includes("@")
        ? splitMentionText(draftPrompt, mentionReferences)
              .map((part) => (part.type === "mention" ? `@${part.reference.displayLabel || part.reference.label}` : part.text))
              .join("")
        : draftPrompt;
    const isEmptyText = !textContent && !richTextHTML && !draftPreview;

    return (
        <div className={`flex h-full w-full flex-col overflow-hidden ${isEditingContent || !isEmptyText ? "pt-10" : ""}`}>
            {isEditingContent ? (
                <CanvasResourceMentionTextarea
                    ref={textareaRef}
                    className="canvas-node-composer-input thin-scrollbar m-0 block appearance-none whitespace-pre-wrap break-words px-4 pb-4 pt-0 font-mono select-text"
                    style={textStyle}
                    value={textContent}
                    readOnly={contentReadOnly}
                    references={mentionReferences}
                    highlightLabels={false}
                    onChange={(value) => onContentChange(node.id, value)}
                    onBlur={onStopEditing}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") onStopEditing();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                />
            ) : isEmptyText ? (
                <EmptyMediaIcon icon="text" label="空文本节点" theme={theme} iconWidth={40} />
            ) : draftPreview ? (
                <div className="thin-scrollbar h-full select-text overflow-y-auto whitespace-pre-wrap break-words px-4 pb-4 font-mono" style={textStyle} onWheel={(event) => event.stopPropagation()}>
                    <span className="mb-1 block text-xs" style={{ color: theme.node.muted }} title={contentReadOnly ? undefined : "双击编辑提示词"}>
                        提示词草稿
                    </span>
                    {draftPreview}
                </div>
            ) : markdown ? (
                <MarkdownTextPreview node={node} theme={theme} />
            ) : richTextHTML ? (
                <div
                    className="thin-scrollbar block h-full w-full select-text overflow-y-auto break-words bg-transparent px-4 pb-4 font-mono [&_a]:underline [&_blockquote]:my-2 [&_blockquote]:rounded-md [&_blockquote]:bg-foreground/5 [&_blockquote]:px-3 [&_blockquote]:py-2 [&_blockquote]:opacity-70 [&_code]:rounded [&_code]:bg-black/6 [&_code]:px-1 dark:[&_code]:bg-white/8 [&_h1]:my-2 [&_h1]:text-[1.55em] [&_h1]:font-semibold [&_h2]:my-2 [&_h2]:text-[1.3em] [&_h2]:font-semibold [&_h3]:my-2 [&_h3]:text-[1.12em] [&_h3]:font-semibold [&_hr]:my-3 [&_li]:my-0.5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-black/90 [&_pre]:p-2 [&_pre]:text-white [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5"
                    style={textStyle}
                    onWheel={(event) => event.stopPropagation()}
                    dangerouslySetInnerHTML={{ __html: richTextHTML }}
                />
            ) : (
                <div className="thin-scrollbar block h-full w-full select-text overflow-y-auto whitespace-pre-wrap break-words bg-transparent px-4 pb-4 pt-0 font-mono" style={textStyle} onWheel={(event) => event.stopPropagation()}>
                    <PlainTextPreview text={textContent} />
                </div>
            )}
        </div>
    );
}

function SkillContent({ node, theme }: CanvasNodeContentProps) {
    const skill = node.metadata?.skillSnapshot;
    const tags = skill?.tags?.slice(0, 4) || [];
    const template = skill?.template || node.metadata?.content || "";

    return (
        <div className="flex h-full w-full flex-col overflow-hidden p-4" style={{ color: theme.node.text }}>
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <span className="grid size-8 shrink-0 place-items-center rounded-[var(--r-md)]" style={{ background: `${theme.node.activeStroke}18`, color: theme.node.activeStroke }}>
                            <BookOpenCheck className="size-4" />
                        </span>
                        <div className="min-w-0">
                            <div className="truncate text-sm font-semibold" title={skill?.name || node.title || "技能"}>
                                {skill?.name || node.title || "技能"}
                            </div>
                            <div className="mt-0.5 flex items-center gap-2 text-[var(--fs-label)]" style={{ color: theme.node.muted }}>
                                <span>{skillCategoryLabel(skill?.category)}</span>
                                <span>·</span>
                                <span>{skillOutputModeLabel(skill?.outputMode)}</span>
                                {skill?.version ? (
                                    <>
                                        <span>·</span>
                                        <span>v{skill.version}</span>
                                    </>
                                ) : null}
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            {skill?.description ? (
                <div className="mt-3 line-clamp-2 text-xs leading-5" style={{ color: theme.node.muted }}>
                    {skill.description}
                </div>
            ) : null}
            <div className="thin-scrollbar mt-3 min-h-0 flex-1 overflow-hidden rounded-[var(--r-md)] px-3 py-2 text-xs leading-5" style={{ background: theme.node.panel, color: theme.node.text }}>
                <div className="mb-1 font-semibold opacity-55">模板</div>
                <div className="line-clamp-4 whitespace-pre-wrap break-words">{template || "未配置技能模板"}</div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
                {tags.length ? (
                    tags.map((tag) => (
                        <span key={tag} className="rounded-[var(--r-sm)] bg-black/5 px-2 py-0.5 text-[var(--fs-tiny)] dark:bg-white/6" style={{ color: theme.node.muted }}>
                            {tag}
                        </span>
                    ))
                ) : (
                    <span className="text-[var(--fs-label)]" style={{ color: theme.node.muted }}>
                        连接到图片、视频、音频或文本节点后生效
                    </span>
                )}
            </div>
        </div>
    );
}

function skillCategoryLabel(category?: string) {
    if (category === "writing") return "剧情";
    if (category === "storyboard") return "分镜";
    if (category === "image") return "生图";
    if (category === "video") return "视频";
    return "通用";
}

function skillOutputModeLabel(mode?: string) {
    if (mode === "json") return "JSON";
    if (mode === "image_prompt") return "生图提示词";
    if (mode === "workflow") return "工作流";
    return "文本";
}

export function CanvasNodeImageInfo({ node }: { node: CanvasNodeData }) {
    const dimensions = mediaDimensions(node);
    const label = dimensions?.requested ? translate("canvasPage.common.sizeMismatch", dimensions) : dimensions?.actual;
    const size = formatBytes(node.metadata?.bytes || 0);
    if (!label && !size) return null;
    return (
        <span title={label} className="ml-auto max-w-full shrink-0 truncate rounded-[var(--r-sm)] bg-black/55 px-2 py-1 text-[var(--fs-label)] font-medium leading-none text-white backdrop-blur-sm">
            {[label, size].filter(Boolean).join(" · ")}
        </span>
    );
}

export function CanvasNodeProducedModel({ stored }: { stored: string }) {
    // Keep catalog subscriptions off the CanvasNode shell and avoid normalizing config per node.
    const channels = useConfigStore((state) => state.config.channels);
    const label = producedModelLabel({ channels }, stored);
    return <span className="max-w-full min-w-0 truncate rounded-[var(--r-sm)] bg-black/55 px-2 py-1 text-[var(--fs-label)] font-medium leading-none text-white backdrop-blur-sm">{label}</span>;
}
