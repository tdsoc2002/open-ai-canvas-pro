import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactElement } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronLeft, CircleHelp, ImageIcon, Music2, Video } from "@/components/ui/icons";
import { AntTooltip } from "@/components/ui/base/tooltip/ant-tooltip";
import { Popover } from "antd";
import { usePopoverAnchorAlign } from "@/hooks/use-popover-anchor-align";
import { observeMovablePopupAnchor } from "@/lib/movable-popup-anchor";

import { imageQualityLabel } from "@/lib/image-quality";
import { buildImagePriceTable } from "@/lib/image-price-table";
import { formatCreditQuote, formatMicrocreditQuote } from "@/lib/credit-format";
import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { modelCapabilityConfigFor, videoDraftCapabilityFor } from "@/lib/model-capabilities";
import { formatPriceRange, modelQuoteDescription, modelQuoteRequest, priceTierSummaryLabel, priceTiersForCurrentSelection, tokenPriceRuleDescription, videoPriceResolutionLabel, videoPriceTierSummaryLabel, type ModelPriceTier } from "@/lib/model-pricing";
import { compatibleModelInGroup, configuredModelDisplayName, modelCompatibilityError, resolveCompatibleModel, type DisplayModelGroup, type ModelRequirements } from "@/lib/model-selection";
import { groupAgentModelsByBrand, groupModelsForPicker, isDirectSystemModel, modelChannelLabel } from "@/lib/model-picker-groups";
import { isSeedanceVideoModel } from "@/lib/seedance-video";
import { compareVideoResolutions, formatVideoResolutionLabel, videoResolutionComparisonKey } from "@/lib/video-generation-options";
import { cn } from "@/lib/utils";
import { modelDisplayName, modelIcon, modelOptionName, resolveModelChannel, selectableModelsByCapability, type AiConfig, type ModelCapability } from "@/stores/use-config-store";
import { useActiveTheme } from "@/stores/use-theme-store";
import { useUserStore } from "@/stores/use-user-store";
import { useModelCatalogStore } from "@/stores/use-model-catalog-store";
import { ModelLogo } from "@/components/model-logo";
import { ModelTags } from "@/components/model-tags";
import { referenceCapabilityTag } from "@/lib/model-tags";
import { quoteModel, type LogicalModelQuote, type ModelQuoteRequest } from "@/services/api/logical-models";

type ModelPickerProps = {
    config: AiConfig;
    value?: string;
    onChange: (model: string) => void;
    capability?: ModelCapability;
    className?: string;
    popoverClassName?: string;
    fullWidth?: boolean;
    placeholder?: string;
    onMissingConfig?: () => void;
    showSelectedPrice?: boolean;
    showOptionPrices?: boolean;
    variant?: "default" | "creation";
    layout?: "agent-compact";
    groupWorkbenchImages?: boolean;
    requirements?: ModelRequirements;
    /** 该入口允许选中模型后修改创作模式，选项可用性由 modelDisabledReason 提供。 */
    matchCurrentRequirements?: boolean;
    showConfiguredModelName?: boolean;
    modelFilter?: (model: string) => boolean;
    /** 独立编辑或预览配置不读取当前会话的系统目录状态。 */
    catalogSource?: "session" | "provided";
    /** 调用方额外的不可选原因（例如短剧只能用平台模型）；返回非空串时选项置灰并显示原因。 */
    modelDisabledReason?: (model: string) => string;
    /** 窄宽度时渐进收纳触发器文案（全量→只留分组名→只留图标），由容器查询实现；仅画布 Agent 输入框启用。 */
    adaptiveTrigger?: boolean;
    /** 仅视频节点使用：插件声明支持 videoDrafts 时的样片→成片模式。 */
    videoDraftMode?: boolean;
    onVideoDraftModeChange?: (enabled: boolean) => void;
};

function videoDraftOptionLabel(modelLabel: string) {
    return `${modelLabel}（样片模式）`;
}

const MODEL_PICKER_MIN_DOWNWARD_SPACE = 240;
const MODEL_PICKER_POPOVER_GAP = 8;
const MODEL_PICKER_COMPACT_GAP = 6;
const MODEL_PICKER_COMPOSER_SELECTOR = ".canvas-node-composer, .creation-chat-composer, .wb-composer";

export function ModelPicker({
    config,
    value,
    onChange,
    capability,
    className,
    popoverClassName,
    fullWidth = false,
    placeholder = "选择模型",
    onMissingConfig,
    showSelectedPrice = true,
    showOptionPrices = showSelectedPrice,
    variant = "creation",
    layout,
    groupWorkbenchImages = false,
    requirements,
    matchCurrentRequirements = true,
    showConfiguredModelName = false,
    modelFilter,
    catalogSource = "session",
    modelDisabledReason,
    adaptiveTrigger = false,
    videoDraftMode = false,
    onVideoDraftModeChange,
}: ModelPickerProps) {
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const userId = useUserStore((state) => state.user?.id);
    const catalogStatus = useModelCatalogStore((state) => state.status);
    const pickerId = useId();
    // 双保险：即使 store merge 写出非法 theme，这里也兜底到 dark，避免 "reading 'node'" 崩溃
    const rawTheme = useActiveTheme();
    const theme = (canvasThemes[rawTheme as keyof typeof canvasThemes] ?? canvasThemes.dark) as CanvasTheme;
    const [open, setOpen] = useState(false);
    const [optionPriceTime, setOptionPriceTime] = useState<Date>();
    const popoverRef = usePopoverAnchorAlign(open);
    const [availableHeight, setAvailableHeight] = useState(380);
    const [availableWidth, setAvailableWidth] = useState(0);
    const [preferBelow, setPreferBelow] = useState(true);
    const [popupOffsetY, setPopupOffsetY] = useState(MODEL_PICKER_POPOVER_GAP);
    const [activeGroupKey, setActiveGroupKey] = useState<string | null>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    // 画布编辑器里的弹窗要和节点面板同色；其余入口跟随工作台浮层表面。
    const [inSpatialWorkspace, setInSpatialWorkspace] = useState(false);
    useLayoutEffect(() => {
        setInSpatialWorkspace(Boolean(triggerRef.current?.closest(".app-spatial-workspace")));
    }, []);
    const options = useMemo(() => Array.from(new Set(selectableModelsByCapability(config, capability).filter((model) => Boolean(model) && (!modelFilter || modelFilter(model))))), [capability, config, modelFilter]);
    const usesSystemCatalog = catalogSource === "session" && (!config.channels.length || config.channels.some((channel) => channel.scope === "system"));
    const catalogRelevant = usesSystemCatalog && (!options.length || options.some((model) => resolveModelChannel(config, model).scope === "system"));
    const catalogPending = catalogRelevant && Boolean(userId) && catalogStatus !== "ready";
    const catalogMessage = catalogStatus === "loading" ? "正在加载模型…" : catalogStatus === "error" ? (options.length ? "模型列表刷新失败，仍可选择已加载模型。" : "模型列表加载失败，请重试。") : "模型列表尚未加载，请重试。";
    const retryCatalog = () => {
        // 按需加载，避免静态模型展示也初始化整个用户会话模块。
        void import("@/lib/user-session").then(({ refreshSystemChannels }) => refreshSystemChannels()).catch(() => {});
    };
    const workbenchImage = groupWorkbenchImages && capability === "image";
    const optionGroups = useMemo(() => groupModelsForPicker(config, options, workbenchImage ? "workbench-image" : undefined), [config, options, workbenchImage]);
    const compact = layout === "agent-compact";
    const showCurrentOptionPrices = compact && capability === "text" && showOptionPrices && creditsEnabled;
    const menuGroups = useMemo(() => (compact ? groupAgentModelsByBrand(config, optionGroups) : optionGroups), [compact, config, optionGroups]);
    const storedCurrent = value?.trim() || "";
    // 参数档位会在选中模型后由调用方归一到其能力配置，不能因为旧模型留下的参数而禁止切换。
    const selectionRequirements = matchCurrentRequirements && requirements ? { ...requirements, videoSeconds: undefined, imageSize: undefined, options: undefined } : undefined;
    const resolvedCurrent = isDirectSystemModel(config, storedCurrent) ? storedCurrent : resolveCompatibleModel(config, storedCurrent, selectionRequirements) || storedCurrent;
    // 旧画布可能保存过已下架或前端历史内置模型；它们不能重新进入当前可选目录。
    const current = options.includes(resolvedCurrent) ? resolvedCurrent : "";
    const currentPrice = modelMenuPrice(config, current, capability, false, requirements);
    const quoteRequest = useMemo(() => modelQuoteRequest(config, current, capability, requirements), [capability, config, current, requirements]);
    const [routeQuote, setRouteQuote] = useState<LogicalModelQuote | undefined>();
    const creationVariant = variant === "creation";
    const compactGroup = compact ? menuGroups.find((group) => group.key === activeGroupKey) : undefined;
    const selectedProduct = current ? optionGroups.find((group) => group.kind === "product" && group.models.some((item) => item.key === current)) : undefined;
    const selectedChannelLabel = selectedProduct?.models.find((item) => item.key === current)?.label;
    const selectedVideoDraft = videoDraftMode && current && videoDraftCapabilityFor(config, current);
    const selectedOptionName = selectedVideoDraft ? videoDraftOptionLabel(selectedChannelLabel ?? pickerModelDisplayName(config, current, showConfiguredModelName)) : selectedChannelLabel;
    const currentOptionLabel = selectedOptionName ?? (current ? pickerModelOptionLabel(config, current, showConfiguredModelName) : placeholder);
    const triggerLabel = selectedOptionName ?? (current && (compact || creationVariant) ? pickerModelDisplayName(config, current, showConfiguredModelName) : currentOptionLabel);

    const updateAvailableSpace = useCallback(() => {
        const trigger = triggerRef.current;
        if (!trigger) return;
        const { top, bottom, left } = trigger.getBoundingClientRect();
        const bounds = compact ? trigger.closest(".canvas-agent-panel")?.getBoundingClientRect() : undefined;
        const composerRect = !compact ? trigger.closest<HTMLElement>(MODEL_PICKER_COMPOSER_SELECTOR)?.getBoundingClientRect() : undefined;
        const topLimit = Math.max(0, bounds?.top ?? 0);
        const bottomLimit = bounds ? Math.min(bounds.bottom, window.innerHeight) : window.innerHeight;
        const anchorBottom = composerRect && composerRect.bottom >= bottom && composerRect.bottom - bottom <= 40 ? composerRect.bottom : bottom;
        const anchorTop = composerRect && top >= composerRect.top && composerRect.top - topLimit >= 180 ? composerRect.top : top;
        const spaceAbove = Math.max(0, anchorTop - topLimit);
        const spaceBelow = Math.max(0, bottomLimit - anchorBottom);
        const nextPreferBelow = spaceBelow >= MODEL_PICKER_MIN_DOWNWARD_SPACE || spaceBelow >= spaceAbove;
        const gap = compact ? MODEL_PICKER_COMPACT_GAP : MODEL_PICKER_POPOVER_GAP;
        const nextOffsetY = nextPreferBelow ? Math.round(anchorBottom - bottom + gap) : -Math.round(top - anchorTop + gap);
        setPreferBelow(nextPreferBelow);
        setPopupOffsetY(nextOffsetY);
        setAvailableHeight(Math.max(120, Math.floor(nextPreferBelow ? spaceBelow : spaceAbove)));
        if (compact) setAvailableWidth(Math.max(0, Math.min(bounds?.right ?? window.innerWidth, window.innerWidth) - left - 12));
    }, [compact]);
    // 触发器文案拆两段：primary 是模型显示名，secondary 是「· 渠道标签 /（渠道名）」。
    // 仅 adaptiveTrigger 入口使用（其余入口仍走原来的 pickerModelDisplayName/pickerModelOptionLabel 整串）。
    // 收纳本身由 canvas-cloud-agent.css 的容器查询完成，与同排「自动/技能/默认」控件同一套写法。
    const currentLabelParts = adaptiveTrigger && current && !selectedOptionName ? triggerLabelParts(config, current, creationVariant, showConfiguredModelName) : null;

    useLayoutEffect(() => {
        if (!open) return;
        const trigger = triggerRef.current;
        const panel = compact ? trigger?.closest(".canvas-agent-panel") : null;
        const composer = !compact ? trigger?.closest<HTMLElement>(MODEL_PICKER_COMPOSER_SELECTOR) : null;
        const syncSpace = () => {
            updateAvailableSpace();
            popoverRef.current?.forceAlign();
        };
        updateAvailableSpace();
        const observer = typeof ResizeObserver !== "undefined" && (panel || composer || (trigger && compact)) ? new ResizeObserver(syncSpace) : undefined;
        if (panel) observer?.observe(panel);
        if (composer) observer?.observe(composer);
        if (trigger && compact) observer?.observe(trigger);
        const disconnectAnchor = trigger ? observeMovablePopupAnchor(trigger, updateAvailableSpace) : undefined;
        window.addEventListener("resize", updateAvailableSpace);
        window.addEventListener("scroll", updateAvailableSpace, true);
        return () => {
            observer?.disconnect();
            disconnectAnchor?.();
            window.removeEventListener("resize", updateAvailableSpace);
            window.removeEventListener("scroll", updateAvailableSpace, true);
        };
    }, [compact, open, popoverRef, updateAvailableSpace]);

    useEffect(() => {
        if (!userId || !showSelectedPrice || !creditsEnabled || !quoteRequest) {
            setRouteQuote(undefined);
            return;
        }
        const controller = new AbortController();
        setRouteQuote(undefined);
        quoteModel(quoteRequest, controller.signal)
            .then((payload) => setRouteQuote(payload.quote))
            .catch(() => {
                if (!controller.signal.aborted) setRouteQuote(undefined);
            });
        return () => controller.abort();
    }, [creditsEnabled, quoteRequest, showSelectedPrice, userId]);

    useEffect(() => {
        const closeOtherPicker = (event: Event) => {
            if ((event as CustomEvent<string>).detail !== pickerId) setOpen(false);
        };
        window.addEventListener("model-picker-open", closeOtherPicker);
        return () => window.removeEventListener("model-picker-open", closeOtherPicker);
    }, [pickerId]);

    useEffect(() => {
        if (!open) return;
        // 画布拖拽从 pointerdown 开始，须在捕获阶段关闭 Portal 菜单，避免菜单与触发器分离。
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
            if (target instanceof Element && target.closest("[data-model-tariff-owner]")?.getAttribute("data-model-tariff-owner") === pickerId) return;
            setOpen(false);
        };
        window.addEventListener("pointerdown", closeOnOutsidePointer, true);
        return () => window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
    }, [open, pickerId]);

    useLayoutEffect(() => {
        if (!open) return;
        popoverRef.current?.forceAlign();
    }, [activeGroupKey, availableHeight, open, popupOffsetY, popoverRef, preferBelow]);

    useEffect(() => {
        if (!open || !showCurrentOptionPrices) return;
        let timer: number;
        const schedulePriceRefresh = () => {
            timer = window.setTimeout(
                () => {
                    setOptionPriceTime(new Date());
                    schedulePriceRefresh();
                },
                60_000 - (Date.now() % 60_000),
            );
        };
        setOptionPriceTime(new Date());
        schedulePriceRefresh();
        return () => window.clearTimeout(timer);
    }, [open, showCurrentOptionPrices]);

    const setPickerOpen = (nextOpen: boolean) => {
        if (nextOpen && !options.length && !catalogPending) onMissingConfig?.();
        if (nextOpen) window.dispatchEvent(new CustomEvent("model-picker-open", { detail: pickerId }));
        if (nextOpen) {
            updateAvailableSpace();
            const selectedGroup = compact ? undefined : optionGroups.find((group) => group.models.some((item) => item.models.includes(current)));
            setActiveGroupKey(selectedGroup?.key ?? null);
        }
        setOpen(nextOpen);
    };
    const focusMenuOption = (last = false, groupKey?: string) => {
        window.requestAnimationFrame(() => {
            const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("[data-model-picker-item]:not(:disabled)") ?? []);
            const groupButton = groupKey === undefined ? undefined : buttons.find((button) => button.dataset.modelPickerGroup === groupKey);
            const target = groupButton ?? buttons[last ? buttons.length - 1 : 0];
            if (target) focusPickerOption(target);
            else if (compact) menuRef.current?.focus({ preventScroll: true });
        });
    };
    const returnToGroups = () => {
        setActiveGroupKey(null);
        focusMenuOption(false, compactGroup?.key);
    };
    const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
        if (compact && open && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        setPickerOpen(true);
        focusMenuOption(event.key === "ArrowUp");
    };
    const closePickerAndRestoreFocus = () => {
        setOpen(false);
        window.requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
    };
    const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "Escape") {
            event.preventDefault();
            if (compact) {
                event.stopPropagation();
                closePickerAndRestoreFocus();
            } else {
                setOpen(false);
                triggerRef.current?.focus({ preventScroll: true });
            }
            return;
        }
        if (event.key === "ArrowLeft" && activeGroupKey !== null) {
            event.preventDefault();
            returnToGroups();
            return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-model-picker-item]:not(:disabled)"));
        if (!buttons.length) return;
        event.preventDefault();
        const activeIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : event.key === "ArrowUp" ? Math.max(0, activeIndex - 1) : Math.min(buttons.length - 1, activeIndex + 1);
        focusPickerOption(buttons[nextIndex]);
    };
    const renderModelOption = (modelGroup: DisplayModelGroup, label = modelGroup.label) => {
        const selected = modelGroup.models.includes(current);
        const usable = modelDisabledReason ? modelGroup.models.filter((item) => !modelDisabledReason(item)) : modelGroup.models;
        const model = usable.length ? compatibleModelInGroup(config, usable, selectionRequirements, selected ? current : undefined) : undefined;
        const displayModel = model || (selected ? current : modelGroup.models[0]);
        const disabledReason = model ? "" : usable.length ? modelCompatibilityError(config, usable[0], selectionRequirements) || "当前输入不符合该模型能力" : modelDisabledReason?.(modelGroup.models[0]) || "该模型不可用";
        const regularOption = (
            <ModelPickerOption
                key={modelGroup.key}
                config={config}
                model={displayModel}
                capability={capability}
                showConfiguredModelName={showConfiguredModelName}
                label={label}
                showTags={!compact}
                showPrice={showOptionPrices && creditsEnabled}
                priceAt={showCurrentOptionPrices ? optionPriceTime : undefined}
                quoteUserId={open && !catalogPending && model && (matchCurrentRequirements || model === current) ? userId : undefined}
                requirements={requirements}
                disabledReason={disabledReason}
                selected={selected && !selectedVideoDraft}
                owner={pickerId}
                popoverClassName={popoverClassName}
                onSelect={() => {
                    if (!model) return;
                    onChange(model);
                    onVideoDraftModeChange?.(false);
                    if (compact) closePickerAndRestoreFocus();
                }}
            />
        );
        if (capability !== "video" || !model || !videoDraftCapabilityFor(config, displayModel) || !onVideoDraftModeChange) return regularOption;
        return (
            <Fragment key={`${modelGroup.key}:draft`}>
                {regularOption}
                <ModelPickerOption
                    config={config}
                    model={displayModel}
                    capability={capability}
                    showConfiguredModelName={showConfiguredModelName}
                    label={videoDraftOptionLabel(label)}
                    showTags={!compact}
                    showPrice={showOptionPrices && creditsEnabled}
                    quoteUserId={open && !catalogPending && model && (matchCurrentRequirements || model === current) ? userId : undefined}
                    requirements={requirements}
                    disabledReason={disabledReason}
                    selected={selected && videoDraftMode}
                    owner={pickerId}
                    popoverClassName={popoverClassName}
                    onSelect={() => {
                        if (!model) return;
                        onChange(model);
                        onVideoDraftModeChange(true);
                        if (compact) closePickerAndRestoreFocus();
                    }}
                />
            </Fragment>
        );
    };
    const content = (
        <div
            ref={menuRef}
            data-canvas-no-zoom
            className={cn("canvas-model-picker-menu creation-model-picker-menu max-w-[calc(100vw-24px)]", compact ? "is-agent-compact" : activeGroupKey === null ? "is-brand-list" : "is-model-list")}
            style={{ "--canvas-model-picker-available-height": `${availableHeight}px`, ...(compact ? { width: availableWidth } : {}) } as CSSProperties}
            id={pickerId}
            role="dialog"
            tabIndex={compact ? -1 : undefined}
            aria-label={placeholder}
            onKeyDown={handleMenuKeyDown}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {options.length > 0 && catalogPending ? (
                <div className="canvas-model-picker-status" role="status">
                    <span>{catalogMessage}</span>
                    {catalogStatus !== "loading" ? (
                        <button type="button" onClick={retryCatalog}>
                            重新加载
                        </button>
                    ) : null}
                </div>
            ) : null}
            {menuGroups.length ? (
                compactGroup ? (
                    <>
                        <button type="button" data-model-picker-item className="canvas-model-picker-brand canvas-model-picker-compact-back" aria-label={`返回模型分类，当前分类：${compactGroup.label}`} onClick={returnToGroups}>
                            <ChevronLeft className="canvas-model-picker-chevron" aria-hidden="true" />
                            <span className="canvas-model-picker-brand-copy">
                                <strong title={compactGroup.label}>{compactGroup.label}</strong>
                            </span>
                        </button>
                        <section aria-label={`${compactGroup.label}模型列表`} className="canvas-model-picker-compact-list">
                            {compactGroup.models.map((modelGroup) => renderModelOption(modelGroup))}
                        </section>
                    </>
                ) : compact || activeGroupKey === null ? (
                    <div className={cn("canvas-model-picker-brands", compact && "canvas-model-picker-compact-list")} role={compact ? "group" : undefined} aria-label={compact ? "模型分类" : "选择产品模型"}>
                        {menuGroups.map((group) => {
                            const groupCurrent = group.models.some((item) => item.models.includes(current));
                            return (
                                <button
                                    key={group.key}
                                    type="button"
                                    data-model-picker-item
                                    data-model-picker-group={compact ? group.key : undefined}
                                    className={cn("canvas-model-picker-brand", groupCurrent && !compact && "is-active")}
                                    aria-current={compact && groupCurrent ? true : undefined}
                                    aria-pressed={compact ? undefined : groupCurrent}
                                    onClick={() => {
                                        setActiveGroupKey(group.key);
                                        focusMenuOption();
                                    }}
                                >
                                    <span className="canvas-model-picker-brand-icon">
                                        <ModelLogo icon={group.icon} size={20} />
                                    </span>
                                    <span className="canvas-model-picker-brand-copy">
                                        <span className="flex items-center gap-2 min-w-0">
                                            <strong className="truncate" title={group.label}>
                                                {group.label}
                                            </strong>
                                        </span>
                                    </span>
                                    {groupCurrent ? <span className="canvas-model-picker-brand-dot" aria-hidden="true" /> : null}
                                    <ChevronDown className="canvas-model-picker-brand-arrow" aria-hidden="true" />
                                </button>
                            );
                        })}
                    </div>
                ) : (
                    <div className="canvas-model-picker-two-pane">
                        <div className="canvas-model-picker-brand-rail" aria-label="产品模型">
                            {optionGroups.map((group) => {
                                const groupCurrent = group.models.some((item) => item.models.includes(current));
                                return (
                                    <button
                                        key={group.key}
                                        type="button"
                                        data-has-selected={groupCurrent || undefined}
                                        className={cn("canvas-model-picker-brand", activeGroupKey === group.key && "is-active")}
                                        aria-pressed={activeGroupKey === group.key}
                                        onClick={() => setActiveGroupKey(group.key)}
                                    >
                                        <span className="canvas-model-picker-brand-icon">
                                            <ModelLogo icon={group.icon} size={20} />
                                        </span>
                                        <span className="canvas-model-picker-brand-copy">
                                            <span className="flex items-center gap-2 min-w-0">
                                                <strong className="truncate" title={group.label}>
                                                    {group.label}
                                                </strong>
                                            </span>
                                        </span>
                                        {groupCurrent ? <span className="canvas-model-picker-brand-dot" aria-hidden="true" /> : null}
                                        <ChevronDown className="canvas-model-picker-brand-arrow" aria-hidden="true" />
                                    </button>
                                );
                            })}
                        </div>
                        {optionGroups
                            .filter((group) => group.key === activeGroupKey)
                            .map((group) => (
                                <section key={group.key} aria-label={group.label} className="canvas-model-picker-group canvas-model-picker-model-pane min-w-0">
                                    <div className="canvas-model-picker-options">{group.models.map((modelGroup) => renderModelOption(modelGroup, group.kind === "product" ? group.label : modelGroup.label))}</div>
                                </section>
                            ))}
                    </div>
                )
            ) : (
                <div className="canvas-model-picker-empty" style={{ color: theme.node.muted }}>
                    <span role={catalogPending ? "status" : undefined}>{catalogPending ? catalogMessage : emptyModelLabel(config, capability)}</span>
                    {catalogPending && catalogStatus !== "loading" ? (
                        <button type="button" className="canvas-model-picker-recovery" onClick={retryCatalog}>
                            重新加载
                        </button>
                    ) : null}
                </div>
            )}
        </div>
    );

    return (
        <div className={cn(fullWidth ? "w-full min-w-0" : "w-fit max-w-full")} onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
            <Popover
                ref={popoverRef}
                open={open}
                onOpenChange={(nextOpen) => {
                    setPickerOpen(nextOpen);
                    if (compact && nextOpen) focusMenuOption();
                }}
                trigger="click"
                placement={preferBelow ? "bottomLeft" : "topLeft"}
                align={{ offset: [0, popupOffsetY], overflow: { adjustX: true, adjustY: false, shiftX: true, shiftY: false } }}
                arrow={false}
                motion={{ motionName: "" }}
                content={content}
                classNames={{
                    root: cn("canvas-model-picker-popover", "creation-model-picker-popover", popoverClassName),
                    container: cn("canvas-composer-popover-surface", "creation-model-picker-surface"),
                    content: "canvas-composer-popover-content",
                }}
                // 弹窗与发起它的输入框同一表面：画布入口取节点面板色，工作台入口回退到 --user-surface-raised（model-picker.css）。
                styles={{
                    container: (!inSpatialWorkspace
                        ? {}
                        : {
                              "--model-picker-surface": theme.node.panel,
                              "--model-picker-ink": theme.node.text,
                              "--model-picker-edge": theme.toolbar.border,
                          }) as CSSProperties,
                }}
            >
                <button
                    ref={triggerRef}
                    type="button"
                    className={cn("canvas-composer-model-picker", fullWidth ? "w-full" : "min-w-36 max-w-full", className)}
                    aria-haspopup="dialog"
                    aria-controls={open ? pickerId : undefined}
                    aria-expanded={open}
                    aria-label={placeholder}
                    title={compact ? triggerLabel : currentOptionLabel}
                    onKeyDown={handleTriggerKeyDown}
                >
                    <span className="canvas-model-picker-label flex min-w-0 items-center">
                        <span className="canvas-model-picker-trigger-icon">
                            <ModelLogo icon={current ? modelIcon(config, current) : undefined} size={20} />
                        </span>
                        <span className="canvas-model-picker-trigger-text min-w-0 flex-1 truncate">
                            {currentLabelParts ? (
                                <>
                                    <span className="canvas-model-picker-trigger-primary">{currentLabelParts.primary}</span>
                                    {currentLabelParts.secondary ? <span className="canvas-model-picker-trigger-secondary">{` · ${currentLabelParts.secondary}`}</span> : null}
                                </>
                            ) : (
                                triggerLabel
                            )}
                        </span>
                        {showSelectedPrice && creditsEnabled ? <ModelPrice price={currentPrice} quote={userId ? routeQuote : undefined} /> : null}
                    </span>
                    <ChevronDown className={cn("canvas-model-picker-chevron", open && "is-open")} aria-hidden="true" />
                </button>
            </Popover>
        </div>
    );
}

function focusPickerOption(target: HTMLButtonElement | null | undefined) {
    if (!target) return;
    target.focus({ preventScroll: true });
    // Only reveal the focused row inside its pane; scrolling portal ancestors moves the page.
    const pane = target.closest<HTMLElement>(".canvas-model-picker-compact-list, .canvas-model-picker-model-pane, .canvas-model-picker-menu");
    if (!pane) return;
    const row = target.getBoundingClientRect();
    const top = pane.getBoundingClientRect().top + pane.clientTop;
    const bottom = top + pane.clientHeight;
    const delta = row.top < top ? row.top - top : row.bottom > bottom ? row.bottom - bottom : 0;
    if (delta) pane.scrollTop += delta;
}

function emptyModelLabel(config: AiConfig, capability?: ModelCapability) {
    const label = capability === "image" ? "生图" : capability === "video" ? "视频" : capability === "text" ? "文本" : capability === "audio" ? "音频" : "";
    if (capability && config.models.length) return `暂无支持当前输入的${label}模型`;
    return config.models.length ? `暂无匹配的${label}模型` : "当前没有可用模型，请联系管理员或检查模型配置";
}

export function ModelPickerOption({
    config,
    model,
    capability,
    showConfiguredModelName = false,
    label,
    showTags = true,
    showPrice,
    priceAt,
    quoteUserId,
    requirements,
    disabledReason,
    selected = false,
    owner,
    popoverClassName,
    onSelect,
}: {
    config: AiConfig;
    model: string;
    capability?: ModelCapability;
    showConfiguredModelName?: boolean;
    label?: string;
    showTags?: boolean;
    showPrice?: boolean;
    priceAt?: Date;
    quoteUserId?: string;
    requirements?: ModelRequirements;
    disabledReason?: string;
    selected?: boolean;
    owner: string;
    popoverClassName?: string;
    onSelect: () => void;
}) {
    const channel = resolveModelChannel(config, model);
    const cost = channel.modelCosts?.find((item) => item.model === modelOptionName(model));
    const profiles = modelCapabilityConfigFor(config, model);
    const videoReferences = capability === "video" ? profiles.video?.references : undefined;
    const references = videoReferences ?? (capability === "text" ? profiles.text?.references : capability === "image" ? profiles.image?.references : undefined);
    const capabilityTag = referenceCapabilityTag(references);
    const capabilityItems = [
        { key: "image", label: "图片", count: references?.maxImages, Icon: ImageIcon },
        { key: "video", label: "视频", count: references && "maxVideos" in references ? references.maxVideos : undefined, Icon: Video },
        { key: "audio", label: "音频", count: references && "maxAudios" in references ? references.maxAudios : undefined, Icon: Music2 },
    ].filter((item): item is { key: string; label: string; count: number; Icon: typeof ImageIcon } => typeof item.count === "number" && Number.isFinite(item.count) && item.count > 0);
    const name = label || pickerModelDisplayName(config, model, showConfiguredModelName);
    const reason = disabledReason || (cost?.available === false ? "当前不可用" : "");
    const price = showPrice ? modelMenuPrice(config, model, capability, true, undefined, priceAt) : undefined;
    const tariffLabel = price === null ? "价格未配置" : price?.kind === "fixed" ? `${formatCreditQuote(price.value, { fixed: true })} 积分/${price.unit}` : price ? price.label || "按量预估" : undefined;
    const seedance = capability === "video" && channel.scope === "system" && [cost?.model, cost?.displayName, cost?.protocol].some((item) => item && isSeedanceVideoModel(item));
    const estimateRequest = quoteUserId && price && seedance && !reason ? modelQuoteRequest(config, model, capability, requirements) : undefined;
    const hasPrice = Boolean(estimateRequest || tariffLabel);
    const etaLabel = formatEstimatedGenerationTime(cost?.availability?.estimatedDurationMs);

    return (
        <div className="canvas-model-picker-option-row" data-selected={selected || undefined} data-has-help={price ? "" : undefined}>
            <button type="button" data-model-picker-item aria-pressed={selected} disabled={Boolean(disabledReason)} className="canvas-model-picker-option disabled:cursor-not-allowed disabled:opacity-45" onClick={onSelect}>
                <span className="canvas-model-picker-option-top">
                    <span className="canvas-model-picker-option-identity">
                        <span className="canvas-model-picker-option-name" title={name}>
                            {name}
                        </span>
                        {showTags ? <ModelTags tags={cost?.tags} /> : null}
                    </span>
                    {capabilityTag || selected ? (
                        <span className="canvas-model-picker-option-top-end">
                            {capabilityTag && capabilityItems.length ? (
                                <AntTooltip
                                    mouseEnterDelay={0.15}
                                    placement="topRight"
                                    arrow={false}
                                    classNames={{ root: "canvas-model-picker-capability-tooltip" }}
                                    title={
                                        <div className="canvas-model-picker-capability-card">
                                            <span className="canvas-model-picker-capability-heading">{capability === "text" ? "输入上限" : "参考上限"}</span>
                                            <span className="canvas-model-picker-capability-list">
                                                {capabilityItems.map(({ key, label: itemLabel, count, Icon }) => (
                                                    <span key={key} className="canvas-model-picker-capability-item">
                                                        <Icon aria-hidden="true" />
                                                        <span>{itemLabel}</span>
                                                        <strong>{count}</strong>
                                                    </span>
                                                ))}
                                            </span>
                                        </div>
                                    }
                                >
                                    <span className="canvas-model-picker-capability" aria-label={capabilityTag.text}>
                                        {capabilityItems.map(({ key, Icon }) => (
                                            <Icon key={key} aria-hidden="true" />
                                        ))}
                                    </span>
                                </AntTooltip>
                            ) : null}
                            {selected ? (
                                <span className="canvas-model-picker-selected-badge" aria-hidden="true">
                                    <Check />
                                    已选
                                </span>
                            ) : null}
                        </span>
                    ) : null}
                </span>
                {reason || hasPrice || etaLabel ? (
                    <span className="canvas-model-picker-option-meta">
                        {reason ? (
                            <span className="canvas-model-picker-description" title={reason}>
                                {reason}
                            </span>
                        ) : null}
                        {hasPrice ? (
                            <span className="canvas-model-picker-option-price">
                                {quoteUserId && estimateRequest ? (
                                    <SeedanceTariffRates userId={quoteUserId} request={estimateRequest} resolutions={profiles.video?.resolutions ?? []} />
                                ) : (
                                    <ModelTariffLabel label={tariffLabel} title={price && price.kind !== "fixed" ? price.title : undefined} wrapTiers />
                                )}
                            </span>
                        ) : null}
                        {etaLabel ? (
                            <span className="canvas-model-picker-option-eta" title="按近期已完成任务的实际生成耗时中位数估算">
                                {etaLabel}
                            </span>
                        ) : null}
                    </span>
                ) : null}
            </button>
            {price ? <ModelTariffHelp label={name} price={price} tiers={price.kind === "tiers" ? cost?.logicalPriceTiers : undefined} capability={capability} priceAt={priceAt} owner={owner} popoverClassName={popoverClassName} /> : null}
        </div>
    );
}

function formatEstimatedGenerationTime(durationMs?: number) {
    if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) return undefined;
    const rawSeconds = Math.max(1, Math.round(durationMs / 1000));
    const roundedSeconds = rawSeconds >= 15 ? Math.round(rawSeconds / 5) * 5 : rawSeconds;
    if (roundedSeconds < 60) return `预计 ${roundedSeconds} 秒`;
    return `预计 ${Math.max(1, Math.round(rawSeconds / 60))} 分钟`;
}

type ModelMenuPrice = { kind: "tiers"; label: string; title: string } | { kind: "estimate"; label?: string; title?: string } | { kind: "fixed"; value: number; unit: "次" | "秒" };

function SeedanceTariffRates({ userId, request, resolutions }: { userId: string; request: ModelQuoteRequest; resolutions: string[] }) {
    const tiers = [...new Set(resolutions.map(videoResolutionComparisonKey).filter(Boolean))].sort(compareVideoResolutions);
    if (tiers.length < 2) return <SeedanceTariffRate userId={userId} request={request} resolution={tiers[0] ? formatVideoResolutionLabel(tiers[0]) : undefined} />;

    const quotes = tiers.map((resolution) => {
        const intent = { ...request.intent, options: { ...request.intent.options, vquality: resolution } };
        return <SeedanceTariffRate key={resolution} userId={userId} request={{ ...request, intent }} resolution={formatVideoResolutionLabel(resolution)} />;
    });
    return (
        <span className="model-picker-tariff-resolutions">
            <ModelTariffRows items={quotes} />
        </span>
    );
}

function ModelTariffRows({ items }: { items: ReactElement[] }) {
    if (items.length < 3) return items;

    const firstRowCount = Math.ceil(items.length / 2);
    return (
        <>
            <span className="model-picker-tariff-row">{items.slice(0, firstRowCount)}</span>
            <span className="model-picker-tariff-row">{items.slice(firstRowCount)}</span>
        </>
    );
}

function SeedanceTariffRate({ userId, request, resolution }: { userId: string; request: ModelQuoteRequest; resolution?: string }) {
    const { data, isPending, isFetching, isError } = useQuery({
        queryKey: ["model-picker-quote", userId, request],
        queryFn: ({ signal }) => quoteModel(request, signal),
        staleTime: 0,
        retry: false,
        refetchOnWindowFocus: false,
    });
    if (isPending || isFetching) return <ModelTariffLabel label={resolution ? `${resolution} …` : "加载单价…"} />;
    const quote = data?.quote;
    const fixed = quote?.billingMode === "fixed_request";
    const price = fixed ? quote.amountMicrocredits : quote?.videoUnitPriceMicrocredits;
    if (isError || price === undefined) return <ModelTariffLabel label={resolution ? `${resolution} 暂不可用` : "单价暂不可用"} />;

    const amount = formatMicrocreditQuote(price, { fixed: true });
    const unit = fixed ? "次" : "秒";
    return (
        <span className="model-picker-tariff" title={`${amount} 积分/${unit}`}>
            <span>
                {resolution ? `${resolution} ` : null}
                <strong>{amount}</strong>
                <span className="model-picker-tariff-unit">/{unit}</span>
            </span>
        </span>
    );
}

function ModelTariffLabel({ label, title, wrapTiers }: { label?: string; title?: string; wrapTiers?: boolean }) {
    if (!label) return null;
    const parts = label.split(" · ").map((text) => ({ text, price: /^(.+ )?(<?[\d,.]+(?:-<?[\d,.]+)?) (积分.*|\/M Token)$/.exec(text) }));
    const sharedUnit = parts.length > 1 && parts.every(({ price }) => price?.[1] && price[3] === "积分/秒");
    const items = parts.map(({ text, price }, index) =>
        price ? (
            <span key={index}>
                {price[1]}
                <strong>{price[2]}</strong>
                {sharedUnit ? index === parts.length - 1 ? <span className="model-picker-tariff-unit"> {price[3]}</span> : null : ` ${price[3]}`}
            </span>
        ) : (
            <span key={index}>{text}</span>
        ),
    );
    return (
        <span className="model-picker-tariff" data-shared-unit={sharedUnit || undefined} title={title}>
            {sharedUnit && wrapTiers ? <ModelTariffRows items={items} /> : items}
        </span>
    );
}

function ModelTariffHelp({ label, price, tiers, capability, priceAt, owner, popoverClassName }: { label: string; price: ModelMenuPrice; tiers?: ModelPriceTier[]; capability?: ModelCapability; priceAt?: Date; owner: string; popoverClassName?: string }) {
    const [open, setOpen] = useState(false);
    const imageTable = capability === "image" && tiers?.length ? buildImagePriceTable(tiers) : undefined;
    const otherTiers = imageTable?.remaining ?? tiers;
    const detailsId = useId();
    const helpRef = useRef<HTMLButtonElement>(null);
    const focusDetails = useCallback((element: HTMLDivElement | null) => element?.focus({ preventScroll: true }), []);
    const closeOnEscape = (event: KeyboardEvent) => {
        if (!open || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        helpRef.current?.focus({ preventScroll: true });
    };
    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            trigger="click"
            placement="bottomRight"
            destroyOnHidden
            classNames={{ root: popoverClassName }}
            content={
                <div id={detailsId} ref={focusDetails} data-model-tariff-owner={owner} className="model-picker-tariff-details" tabIndex={-1} role="region" aria-label="模型积分价目" onKeyDown={closeOnEscape}>
                    {imageTable?.rows.length ? (
                        <table className="model-picker-image-price-matrix" aria-label="画质与分辨率积分单价">
                            <thead>
                                <tr>
                                    <th scope="col">画质</th>
                                    {imageTable.resolutions.map((resolution) => (
                                        <th key={resolution} scope="col">
                                            {resolution}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {imageTable.rows.map((row) => (
                                    <tr key={row.key}>
                                        <th scope="row">{row.label}</th>
                                        {row.prices.map((amount, index) => (
                                            <td key={imageTable.resolutions[index]}>{amount}</td>
                                        ))}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : null}
                    {otherTiers?.length ? (
                        <table aria-label="积分价目">
                            <thead>
                                <tr>
                                    <th scope="col">规格</th>
                                    <th scope="col">价格</th>
                                </tr>
                            </thead>
                            <tbody>
                                {otherTiers.map((tier, index) => (
                                    <tr key={index}>
                                        <th scope="row">{tierSpecificationLabel(tier)}</th>
                                        <td>{priceTierSummaryLabel([tier], capability, false, priceAt)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : !imageTable?.rows.length ? (
                        <p>{price.kind === "fixed" ? `${formatCreditQuote(price.value, { fixed: true })} 积分/${price.unit}` : price.title || price.label || "按实际用量结算"}</p>
                    ) : null}
                </div>
            }
        >
            <button ref={helpRef} type="button" className="model-picker-tariff-help" aria-label={`查看${label}的积分价目`} aria-expanded={open} aria-controls={open ? detailsId : undefined} onKeyDown={closeOnEscape}>
                <CircleHelp aria-hidden="true" />
            </button>
        </Popover>
    );
}

function modelMenuPrice(config: AiConfig, model: string, capability?: ModelCapability, summary = false, requirements?: ModelRequirements, priceAt?: Date): ModelMenuPrice | null | undefined {
    if (!model) return undefined;
    const channel = resolveModelChannel(config, model);
    const cost = channel.modelCosts?.find((item) => item.model === modelOptionName(model));
    if (!cost) return channel.scope === "system" ? null : undefined;
    if (cost.pricePolicy === "channel") {
        const tiers = cost.logicalPriceTiers || [];
        if (!tiers.length) return null;
        const matched = summary ? tiers : priceTiersForCurrentSelection(tiers, capability, config, requirements);
        if (!summary && !matched.length) return { kind: "tiers", label: "当前规格无报价", title: "请调整参数，或选择支持当前规格的渠道" };
        const label = summary && capability === "video" ? videoPriceTierSummaryLabel(matched) : priceTierSummaryLabel(matched, capability, true, priceAt);
        return channelTierPriceSummary(label, tiers, capability, priceAt);
    }
    if (cost.billingMode === "image_usage") return { kind: "estimate", label: "按图片输入张数及实际输出像素计费" };
    if (cost.billingMode === "minimax_h3") return { kind: "estimate", label: "按 H3 视频与输入素材用量计费" };
    if (cost.billingMode === "token") {
        const rate = cost.outputTokenPriceMicrocredits;
        return capability === "video" && typeof rate === "number" && Number.isFinite(rate) && rate >= 0
            ? { kind: "estimate", label: formatPriceRange([rate / 1_000_000], "/M Token"), title: `${formatPriceRange([rate / 1_000_000], "积分/百万视频 Token")}；按视频 Token 单价预估，优先按有效上游用量结算；未返回用量时按视频公式结算` }
            : { kind: "estimate" };
    }
    return { kind: "fixed", value: cost.unitPriceMicrocredits / 1_000_000, unit: cost.billingMode === "per_second" ? "秒" : "次" };
}

function pickerModelDisplayName(config: AiConfig, model: string, showConfiguredModelName: boolean) {
    const name = showConfiguredModelName ? configuredModelDisplayName(config, model) : modelDisplayName(config, model);
    return isDirectSystemModel(config, model) ? `${name} · ${modelChannelLabel(config, model)}` : name;
}

function pickerModelOptionLabel(config: AiConfig, model: string, showConfiguredModelName: boolean) {
    const displayName = showConfiguredModelName ? configuredModelDisplayName(config, model) : modelDisplayName(config, model);
    const channel = resolveModelChannel(config, model);
    return channel.scope === "system" ? pickerModelDisplayName(config, model, showConfiguredModelName) : `${displayName}（${channel.name}）`;
}

// 非直连模型在窄面板中可收起次要渠道名称。
function triggerLabelParts(config: AiConfig, model: string, creationVariant: boolean, showConfiguredModelName: boolean): { primary: string; secondary: string } {
    const displayName = showConfiguredModelName ? configuredModelDisplayName(config, model) : modelDisplayName(config, model);
    let secondary = "";
    if (!creationVariant) {
        const channel = resolveModelChannel(config, model);
        if (channel.scope !== "system") secondary = `（${channel.name}）`;
    }
    return { primary: displayName, secondary: secondary && secondary !== displayName ? secondary : "" };
}

function channelTierPriceSummary(label: string, allTiers: ModelPriceTier[], capability?: ModelCapability, priceAt?: Date): Extract<ModelMenuPrice, { kind: "tiers" }> {
    const ruleNotes = priceAt ? [] : allTiers.flatMap((tier) => tier.tokenPriceRules || []).map(tokenPriceRuleDescription);
    return {
        kind: "tiers",
        label,
        title: `系统规格价格：${allTiers.map((tier) => `${tierSpecificationLabel(tier)} ${priceTierSummaryLabel([tier], capability, false, priceAt)}`).join("；")}${allTiers.some((tier) => tier.billingMode === "token") ? (capability === "video" ? "；优先按有效上游用量结算，未返回用量时按视频公式结算" : "；Token 费用为预估，最终按成功任务的实际用量结算") : ""}${ruleNotes.length ? `。分时与上下文价格（上海时间，任务创建时锁定时段，按实际输入 Token 选档，未命中按上述基础价）：${ruleNotes.join("；")}` : ""}`,
    };
}

function tierDurationLabel(seconds: number) {
    return seconds > 0 ? `${seconds} 秒` : "全部时长";
}

function tierSpecificationLabel(tier: NonNullable<NonNullable<AiConfig["channels"][number]["modelCosts"]>[number]["logicalPriceTiers"]>[number]) {
    const selector = tier.selector || {};
    const operationLabels: Record<string, string> = { text_to_image: "文生图", image_to_image: "图生图", text_to_video: "文生视频", image_to_video: "图生视频", video_to_video: "视频生视频" };
    const operation = selector.operation && selector.operation !== "*" ? operationLabels[selector.operation] || selector.operation : "";
    const details = [
        operation,
        selector.quality && selector.quality !== "*" ? `画质 ${imageQualityLabel(selector.quality)}` : "",
        selector.thinkingLevel && selector.thinkingLevel !== "*" ? `思考程度 ${imageQualityLabel(selector.thinkingLevel)}` : "",
        ...[
            ...new Set(
                [
                    selector.imageResolution?.toUpperCase(),
                    selector.resolution?.toUpperCase(),
                    selector.vquality && selector.vquality !== "*" ? videoPriceResolutionLabel(selector.vquality) : "",
                    tier.resolution && tier.resolution !== "*" && !selector.resolution && !selector.vquality && !selector.imageResolution ? videoPriceResolutionLabel(tier.resolution) : "",
                ].filter((value) => value && value !== "*"),
            ),
        ].map((value) => `分辨率 ${value}`),
        selector.size && selector.size !== "*" ? selector.size : "",
        selector.videoSeconds && selector.videoSeconds !== "*" ? `${selector.videoSeconds} 秒` : tier.videoSeconds ? tierDurationLabel(tier.videoSeconds) : "",
        selector.imageCount && selector.imageCount !== "*" ? `${selector.imageCount} 张参考图` : "",
        selector.videoGenerateAudio === "true" ? "有声" : selector.videoGenerateAudio === "false" ? "无声" : "",
        ...Object.entries(selector)
            .filter(([key, value]) => value && value !== "*" && !["operation", "quality", "thinkingLevel", "imageResolution", "resolution", "vquality", "size", "videoSeconds", "imageCount", "videoGenerateAudio"].includes(key))
            .map(([key, value]) => `${key}: ${value}`),
    ].filter(Boolean);
    return details.length ? details.join(" / ") : "默认规格";
}

function ModelPrice({ price, quote }: { price: ModelMenuPrice | null | undefined; quote?: LogicalModelQuote }) {
    if (quote) {
        const amount = formatMicrocreditQuote(quote.amountMicrocredits, { fixed: true, roundUp: quote.billingMode === "image_usage" });
        return (
            <span className="model-picker-tariff" aria-label={modelQuoteDescription(quote)}>
                {quote.estimated ? "预估 " : null}
                <strong>{amount}</strong>
            </span>
        );
    }
    const label = price?.kind === "fixed" ? `${formatCreditQuote(price.value, { fixed: true })} 积分/${price.unit}` : price ? price.label || "按量预估" : undefined;
    return <ModelTariffLabel label={label} />;
}

export function ModelIcon({ config, model, icon }: { config?: AiConfig; model?: string; icon?: string }) {
    return <ModelLogo icon={icon || (config && model ? modelIcon(config, model) : "")} size={14} />;
}
