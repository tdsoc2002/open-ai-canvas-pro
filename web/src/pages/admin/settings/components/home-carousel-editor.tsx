import { App, Button, Form, Input, Radio, Select } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";

import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Image as ImageIcon, Plus, Trash2, Upload } from "@/components/ui/icons";
import { AdminStatusBadge, SettingsSectionCard } from "@/pages/admin/components/admin-ui";
import { Switch } from "@/pages/admin/ui/controls";
import { homeCarouselImageURL, uploadAppearanceAsset, type HomeCarousel, type HomeCarouselSlide } from "@/services/api/appearance";

const CAROUSEL_ACCEPT = "image/png,image/jpeg,image/webp";
const CAROUSEL_MAX_BYTES = 10 << 20;
const CAROUSEL_MAX_SLIDES = 12;

const LINK_PRESETS = [
    { value: "", label: "仅展示（不跳转）" },
    { value: "action:new-canvas", label: "新建空白画布" },
    { value: "action:agent-canvas", label: "新建智能共创画布" },
    { value: "/canvas", label: "进入画布库 (/canvas)" },
    { value: "/projects", label: "进入短剧 (/projects)" },
    { value: "/projects/new", label: "新建短剧剧本 (/projects/new)" },
    { value: "/toolbox/image", label: "进入图片生成 (/toolbox/image)" },
    { value: "/toolbox/video", label: "进入视频生成 (/toolbox/video)" },
    { value: "/assets", label: "进入资产库 (/assets)" },
] as const;

const PRESET_LINK_VALUES = new Set<string>(LINK_PRESETS.map((item) => item.value));

function createSlideId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return `slide-${crypto.randomUUID().slice(0, 8)}`;
    }
    return `slide-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function slideHasOverlayText(slide: HomeCarouselSlide) {
    return Boolean(slide.eyebrow.trim() || slide.title.trim() || slide.subtitle.trim());
}

export function validateHomeCarouselDraft(value: HomeCarousel): string | null {
    if (value.slides.length > CAROUSEL_MAX_SLIDES) return `首页轮播最多配置 ${CAROUSEL_MAX_SLIDES} 张海报`;
    const enabledSlides = value.slides.filter((slide) => slide.enabled);
    if (value.enabled && enabledSlides.length === 0) {
        return "开启自定义首页轮播前，请至少添加并启用 1 张海报";
    }
    for (let index = 0; index < value.slides.length; index += 1) {
        const slide = value.slides[index];
        const label = `第 ${index + 1} 张轮播海报`;
        if (!slide.resourceId.trim()) return `${label}尚未上传图片`;
        if (Array.from(slide.eyebrow.trim()).length > 24) return `${label}角标不能超过 24 个字符`;
        if (Array.from(slide.title.trim()).length > 60) return `${label}标题不能超过 60 个字符`;
        if (Array.from(slide.subtitle.trim()).length > 100) return `${label}副标题不能超过 100 个字符`;
        const link = slide.link.trim();
        if (!link || PRESET_LINK_VALUES.has(link)) continue;
        if (link.startsWith("/") && !link.startsWith("//")) continue;
        try {
            const parsed = new URL(link);
            if (parsed.protocol === "https:" && parsed.host) continue;
        } catch {
            // Fall through to validation error below.
        }
        return `${label}的跳转地址须以 / 开头（站内路径）或使用 https:// 外部链接`;
    }
    return null;
}

export function HomeCarouselEditor({
    value,
    onChange,
    disabled,
    onUploading,
}: {
    value: HomeCarousel;
    onChange: (next: HomeCarousel) => void;
    disabled: boolean;
    onUploading: (uploading: boolean) => void;
}) {
    const { message } = App.useApp();
    const addInputRef = useRef<HTMLInputElement>(null);
    const replaceInputRef = useRef<HTMLInputElement>(null);
    const replaceTargetIdRef = useRef<string>("");
    const [uploading, setUploading] = useState(false);
    const [previewIndex, setPreviewIndex] = useState(0);
    const [overlayModes, setOverlayModes] = useState<Record<string, boolean>>({});
    const [customLinkModes, setCustomLinkModes] = useState<Record<string, boolean>>({});

    const slides = value.slides || [];
    const enabledSlides = useMemo(() => slides.filter((slide) => slide.enabled && slide.resourceId), [slides]);

    useEffect(() => {
        if (previewIndex >= Math.max(1, enabledSlides.length)) setPreviewIndex(0);
    }, [enabledSlides.length, previewIndex]);

    const validateImageFile = (file: File) => {
        if (!CAROUSEL_ACCEPT.split(",").includes(file.type) || file.size <= 0 || file.size > CAROUSEL_MAX_BYTES) {
            message.error(`「${file.name}」须为 PNG、JPG 或 WebP 图片，且不超过 10MB`);
            return false;
        }
        return true;
    };

    const handleAddFiles = async (fileList: FileList | null) => {
        const picked = Array.from(fileList || []);
        if (addInputRef.current) addInputRef.current.value = "";
        if (!picked.length || uploading || disabled) return;
        const remaining = CAROUSEL_MAX_SLIDES - slides.length;
        if (remaining <= 0) {
            message.warning(`最多配置 ${CAROUSEL_MAX_SLIDES} 张轮播海报`);
            return;
        }
        const valid = picked.slice(0, remaining).filter(validateImageFile);
        if (!valid.length) return;
        setUploading(true);
        onUploading(true);
        try {
            const created: HomeCarouselSlide[] = [];
            for (const file of valid) {
                const resource = await uploadAppearanceAsset("carousel-image", file);
                created.push({
                    id: createSlideId(),
                    enabled: true,
                    resourceId: resource.id,
                    eyebrow: "",
                    title: "",
                    subtitle: "",
                    link: "",
                });
            }
            const nextSlides = [...slides, ...created];
            onChange({
                enabled: slides.length === 0 ? true : value.enabled,
                slides: nextSlides,
            });
            message.success(`已上传 ${created.length} 张海报，点击顶部“保存修改”后在首页生效`);
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : "上传轮播海报失败");
        } finally {
            setUploading(false);
            onUploading(false);
        }
    };

    const handleReplaceFile = async (file?: File) => {
        const targetId = replaceTargetIdRef.current;
        if (replaceInputRef.current) replaceInputRef.current.value = "";
        if (!file || !targetId || uploading || disabled) return;
        if (!validateImageFile(file)) return;
        setUploading(true);
        onUploading(true);
        try {
            const resource = await uploadAppearanceAsset("carousel-image", file);
            onChange({
                ...value,
                slides: slides.map((slide) => (slide.id === targetId ? { ...slide, resourceId: resource.id, imageUrl: undefined } : slide)),
            });
            message.success("海报图片已替换，保存后生效");
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : "替换海报失败");
        } finally {
            setUploading(false);
            onUploading(false);
        }
    };

    const updateSlide = (id: string, patch: Partial<HomeCarouselSlide>) => {
        onChange({
            ...value,
            slides: slides.map((slide) => (slide.id === id ? { ...slide, ...patch } : slide)),
        });
    };

    const moveSlide = (index: number, delta: -1 | 1) => {
        const target = index + delta;
        if (target < 0 || target >= slides.length) return;
        const next = [...slides];
        const [item] = next.splice(index, 1);
        next.splice(target, 0, item);
        onChange({ ...value, slides: next });
    };

    const removeSlide = (id: string) => {
        const nextSlides = slides.filter((slide) => slide.id !== id);
        onChange({
            enabled: nextSlides.some((slide) => slide.enabled) ? value.enabled : false,
            slides: nextSlides,
        });
    };

    const safePreviewIndex = enabledSlides.length ? previewIndex % enabledSlides.length : 0;
    const activePreview = enabledSlides[safePreviewIndex];
    const controlsDisabled = disabled || uploading;

    return (
        <SettingsSectionCard
            className="admin-appearance-section"
            icon={<ImageIcon className="size-4" aria-hidden="true" />}
            title="创作首页左侧轮播海报"
            description="支持直接上传美工设计好的 16:9 宣传海报（纯海报无遮罩），也可按需叠加角标、标题文案并配置点击跳转；关闭或无启用项时自动回退系统默认轮播。"
            status={<AdminStatusBadge label={value.enabled && enabledSlides.length > 0 ? `已启用 ${enabledSlides.length} 张` : "使用默认轮播"} tone={value.enabled && enabledSlides.length > 0 ? "success" : "neutral"} />}
        >
            <input ref={addInputRef} type="file" accept={CAROUSEL_ACCEPT} multiple hidden onChange={(event) => void handleAddFiles(event.target.files)} />
            <input ref={replaceInputRef} type="file" accept={CAROUSEL_ACCEPT} hidden onChange={(event) => void handleReplaceFile(event.target.files?.[0])} />

            <div className="admin-appearance-auth-layout">
                <div className="admin-appearance-auth-controls" style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
                    <div className="admin-appearance-logo-frame-option">
                        <div className="admin-appearance-logo-frame-copy">
                            <strong>启用自定义首页轮播</strong>
                            <p id="appearance-home-carousel-help">建议尺寸 16:9（如 1344×752 或 1920×1080），PNG / JPG / WebP 不超过 10MB，最多 {CAROUSEL_MAX_SLIDES} 张。</p>
                        </div>
                        <div className="admin-appearance-logo-frame-control">
                            <span>{value.enabled ? "已开启" : "已关闭"}</span>
                            <Switch
                                checked={value.enabled}
                                disabled={controlsDisabled}
                                aria-label="启用自定义首页轮播"
                                aria-describedby="appearance-home-carousel-help"
                                onChange={(checked) => {
                                    if (checked && slides.length === 0) {
                                        message.info("请先上传至少 1 张轮播海报");
                                        addInputRef.current?.click();
                                        return;
                                    }
                                    onChange({
                                        enabled: checked,
                                        slides: checked && !slides.some((item) => item.enabled) ? slides.map((item, idx) => (idx === 0 ? { ...item, enabled: true } : item)) : slides,
                                    });
                                }}
                            />
                        </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-3)", flexWrap: "wrap" }}>
                        <span style={{ fontSize: "var(--fs-caption)", color: "var(--muted-foreground)" }}>
                            已配置 {slides.length} / {CAROUSEL_MAX_SLIDES} 张海报
                        </span>
                        <Button type="primary" ghost icon={<Plus className="size-4" />} loading={uploading} disabled={controlsDisabled || slides.length >= CAROUSEL_MAX_SLIDES} onClick={() => addInputRef.current?.click()}>
                            上传轮播海报
                        </Button>
                    </div>

                    {slides.length === 0 ? (
                        <div
                            style={{
                                display: "flex",
                                flexDirection: "column",
                                alignItems: "center",
                                justifyContent: "center",
                                gap: "var(--space-2)",
                                padding: "var(--space-8) var(--space-4)",
                                border: "1px dashed var(--border)",
                                borderRadius: "var(--card-radius)",
                                background: "var(--muted)",
                                textAlign: "center",
                            }}
                        >
                            <ImageIcon className="size-6" style={{ color: "var(--muted-foreground)" }} aria-hidden="true" />
                            <strong style={{ fontSize: "var(--fs-body)" }}>暂未上传自定义轮播海报</strong>
                            <span style={{ fontSize: "var(--fs-caption)", color: "var(--muted-foreground)" }}>上传设计好的 16:9 横版海报后，可自由排序、配置纯海报展示或跳转动作。</span>
                            <Button icon={<Upload className="size-3.5" />} loading={uploading} disabled={controlsDisabled} onClick={() => addInputRef.current?.click()} style={{ marginTop: "var(--space-2)" }}>
                                选择海报图片
                            </Button>
                        </div>
                    ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                            {slides.map((slide, index) => {
                                const hasText = slideHasOverlayText(slide);
                                const showOverlayFields = overlayModes[slide.id] ?? hasText;
                                const isCustomLink = customLinkModes[slide.id] ?? Boolean(slide.link && !PRESET_LINK_VALUES.has(slide.link));
                                const selectLinkValue = isCustomLink ? "__custom__" : slide.link;
                                const previewSrc = homeCarouselImageURL(slide.resourceId, "admin");

                                return (
                                    <div
                                        key={slide.id}
                                        style={{
                                            display: "flex",
                                            flexDirection: "column",
                                            gap: "var(--space-3)",
                                            padding: "var(--space-4)",
                                            border: "1px solid var(--border)",
                                            borderRadius: "var(--card-radius)",
                                            background: "var(--card)",
                                            opacity: slide.enabled ? 1 : 0.68,
                                        }}
                                    >
                                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-2)", flexWrap: "wrap" }}>
                                            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                                                <strong style={{ fontSize: "var(--fs-body)" }}>海报 {String(index + 1).padStart(2, "0")}</strong>
                                                <AdminStatusBadge label={slide.enabled ? "展示中" : "已停用"} tone={slide.enabled ? "success" : "neutral"} />
                                            </div>
                                            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-1)" }}>
                                                <span style={{ fontSize: "var(--fs-caption)", color: "var(--muted-foreground)", marginRight: 4 }}>启用</span>
                                                <Switch checked={slide.enabled} disabled={controlsDisabled} aria-label={`启用海报 ${index + 1}`} onChange={(checked) => updateSlide(slide.id, { enabled: checked })} />
                                                <Button type="text" size="small" icon={<ArrowUp className="size-3.5" />} aria-label="上移" disabled={controlsDisabled || index === 0} onClick={() => moveSlide(index, -1)} />
                                                <Button type="text" size="small" icon={<ArrowDown className="size-3.5" />} aria-label="下移" disabled={controlsDisabled || index === slides.length - 1} onClick={() => moveSlide(index, 1)} />
                                                <Button type="text" size="small" danger icon={<Trash2 className="size-3.5" />} aria-label="删除海报" disabled={controlsDisabled} onClick={() => removeSlide(slide.id)} />
                                            </div>
                                        </div>

                                        <div style={{ display: "grid", gridTemplateColumns: "168px minmax(0, 1fr)", gap: "var(--space-4)", alignItems: "start" }}>
                                            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                                                <div
                                                    style={{
                                                        width: "100%",
                                                        aspectRatio: "16 / 9",
                                                        overflow: "hidden",
                                                        borderRadius: "var(--control-radius)",
                                                        border: "1px solid var(--border)",
                                                        background: "#12151c",
                                                    }}
                                                >
                                                    <img src={previewSrc} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                                                </div>
                                                <Button
                                                    size="small"
                                                    icon={<Upload className="size-3.5" />}
                                                    disabled={controlsDisabled}
                                                    onClick={() => {
                                                        replaceTargetIdRef.current = slide.id;
                                                        replaceInputRef.current?.click();
                                                    }}
                                                >
                                                    更换图片
                                                </Button>
                                            </div>

                                            <Form layout="vertical" requiredMark={false} disabled={controlsDisabled} style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                                                <Form.Item label="画面模式" style={{ marginBottom: 4 }}>
                                                    <Radio.Group
                                                        size="small"
                                                        value={showOverlayFields ? "overlay" : "poster"}
                                                        onChange={(event) => {
                                                            const nextOverlay = event.target.value === "overlay";
                                                            setOverlayModes((prev) => ({ ...prev, [slide.id]: nextOverlay }));
                                                            if (!nextOverlay) {
                                                                updateSlide(slide.id, { eyebrow: "", title: "", subtitle: "" });
                                                            }
                                                        }}
                                                    >
                                                        <Radio.Button value="poster">纯设计海报（无文字遮罩）</Radio.Button>
                                                        <Radio.Button value="overlay">叠加标题文案</Radio.Button>
                                                    </Radio.Group>
                                                </Form.Item>

                                                {showOverlayFields ? (
                                                    <div style={{ display: "grid", gridTemplateColumns: "120px minmax(0, 1fr)", gap: "var(--space-2)" }}>
                                                        <Form.Item label="角标（可选）" style={{ marginBottom: 4 }}>
                                                            <Input value={slide.eyebrow} maxLength={24} placeholder="如：新功能" onChange={(event) => updateSlide(slide.id, { eyebrow: event.target.value })} />
                                                        </Form.Item>
                                                        <Form.Item label="主标题" style={{ marginBottom: 4 }}>
                                                            <Input value={slide.title} maxLength={60} placeholder="输入海报主标题" onChange={(event) => updateSlide(slide.id, { title: event.target.value })} />
                                                        </Form.Item>
                                                        <Form.Item label="副标题（可选）" style={{ marginBottom: 4, gridColumn: "1 / -1" }}>
                                                            <Input value={slide.subtitle} maxLength={100} placeholder="建议 14 字以内，完整展示不截断" onChange={(event) => updateSlide(slide.id, { subtitle: event.target.value })} />
                                                        </Form.Item>
                                                    </div>
                                                ) : null}

                                                <Form.Item label="点击动作" style={{ marginBottom: 0 }}>
                                                    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                                                        <Select
                                                            value={selectLinkValue}
                                                            options={[...LINK_PRESETS, { value: "__custom__", label: "自定义站内路径或 HTTPS 外链" }]}
                                                            onChange={(selected) => {
                                                                if (selected === "__custom__") {
                                                                    setCustomLinkModes((prev) => ({ ...prev, [slide.id]: true }));
                                                                    if (PRESET_LINK_VALUES.has(slide.link)) updateSlide(slide.id, { link: "" });
                                                                } else {
                                                                    setCustomLinkModes((prev) => ({ ...prev, [slide.id]: false }));
                                                                    updateSlide(slide.id, { link: selected });
                                                                }
                                                            }}
                                                        />
                                                        {isCustomLink ? (
                                                            <Input
                                                                value={slide.link}
                                                                maxLength={500}
                                                                placeholder="站内路径如 /projects 或外链 https://example.com"
                                                                onChange={(event) => updateSlide(slide.id, { link: event.target.value })}
                                                            />
                                                        ) : null}
                                                    </div>
                                                </Form.Item>
                                            </Form>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>

                <div className="admin-appearance-preview" aria-label="首页轮播实时预览">
                    <div className="admin-appearance-preview-heading">
                        <div>
                            <span>创作首页左侧轮播预览（16:9）</span>
                            <strong>{value.enabled && activePreview ? `第 ${safePreviewIndex + 1} / ${enabledSlides.length} 张` : "未启用自定义轮播"}</strong>
                        </div>
                        <AdminStatusBadge label={value.enabled && activePreview ? (slideHasOverlayText(activePreview) ? "图文叠加" : "纯设计海报") : "回退默认"} tone={value.enabled && activePreview ? "info" : "neutral"} />
                    </div>

                    <div
                        style={{
                            position: "relative",
                            width: "100%",
                            aspectRatio: "336 / 188",
                            overflow: "hidden",
                            borderRadius: 16,
                            background: "#12151c",
                            border: "1px solid var(--border)",
                        }}
                    >
                        {activePreview ? (
                            <>
                                <img src={homeCarouselImageURL(activePreview.resourceId, "admin")} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                                {slideHasOverlayText(activePreview) ? (
                                    <>
                                        <span
                                            aria-hidden="true"
                                            style={{
                                                position: "absolute",
                                                inset: 0,
                                                background: "linear-gradient(180deg, rgba(10,12,18,0.08) 0%, rgba(10,12,18,0.28) 42%, rgba(10,12,18,0.86) 100%)",
                                            }}
                                        />
                                        <span
                                            style={{
                                                position: "absolute",
                                                left: 16,
                                                bottom: 14,
                                                right: 84,
                                                display: "flex",
                                                flexDirection: "column",
                                                gap: 3,
                                                color: "#ffffff",
                                            }}
                                        >
                                            {activePreview.eyebrow.trim() ? (
                                                <span
                                                    style={{
                                                        width: "fit-content",
                                                        padding: "2px 8px",
                                                        borderRadius: 999,
                                                        fontSize: 11,
                                                        background: "rgba(255,255,255,0.16)",
                                                        border: "1px solid rgba(255,255,255,0.18)",
                                                    }}
                                                >
                                                    {activePreview.eyebrow.trim()}
                                                </span>
                                            ) : null}
                                            {activePreview.title.trim() ? <strong style={{ fontSize: 16, lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{activePreview.title.trim()}</strong> : null}
                                            {activePreview.subtitle.trim() ? (
                                                <small style={{ fontSize: 12, color: "rgba(255,255,255,0.78)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{activePreview.subtitle.trim()}</small>
                                            ) : null}
                                        </span>
                                    </>
                                ) : null}
                                {enabledSlides.length > 1 ? (
                                    <>
                                        <div style={{ position: "absolute", top: 12, right: 12, display: "inline-flex", gap: 5 }}>
                                            {enabledSlides.map((slide, idx) => (
                                                <span
                                                    key={slide.id}
                                                    style={{
                                                        width: idx === safePreviewIndex ? 16 : 6,
                                                        height: 6,
                                                        borderRadius: 999,
                                                        background: idx === safePreviewIndex ? "rgba(255,255,255,0.95)" : "rgba(255,255,255,0.38)",
                                                        transition: "width 180ms ease",
                                                    }}
                                                />
                                            ))}
                                        </div>
                                        <div style={{ position: "absolute", right: 12, bottom: 12, display: "inline-flex", gap: 6 }}>
                                            <button
                                                type="button"
                                                aria-label="预览上一张"
                                                onClick={() => setPreviewIndex((idx) => (idx - 1 + enabledSlides.length) % enabledSlides.length)}
                                                style={{
                                                    display: "grid",
                                                    placeItems: "center",
                                                    width: 28,
                                                    height: 28,
                                                    borderRadius: 999,
                                                    border: "1px solid rgba(255,255,255,0.2)",
                                                    background: "rgba(15,18,26,0.52)",
                                                    color: "#fff",
                                                    cursor: "pointer",
                                                }}
                                            >
                                                <ChevronLeft className="size-3.5" />
                                            </button>
                                            <button
                                                type="button"
                                                aria-label="预览下一张"
                                                onClick={() => setPreviewIndex((idx) => (idx + 1) % enabledSlides.length)}
                                                style={{
                                                    display: "grid",
                                                    placeItems: "center",
                                                    width: 28,
                                                    height: 28,
                                                    borderRadius: 999,
                                                    border: "1px solid rgba(255,255,255,0.2)",
                                                    background: "rgba(15,18,26,0.52)",
                                                    color: "#fff",
                                                    cursor: "pointer",
                                                }}
                                            >
                                                <ChevronRight className="size-3.5" />
                                            </button>
                                        </div>
                                    </>
                                ) : null}
                            </>
                        ) : (
                            <div style={{ display: "grid", placeItems: "center", height: "100%", padding: "var(--space-4)", color: "rgba(255,255,255,0.65)", fontSize: "var(--fs-caption)", textAlign: "center" }}>
                                当前未启用自定义轮播海报，首页左侧将自动显示系统内置功能轮播。
                            </div>
                        )}
                    </div>
                    <p>纯设计海报模式下不会叠加黑底渐变遮罩，完整保留海报原始设计画面；多张海报时右上角与右下角保留轻量切换控件。</p>
                </div>
            </div>
        </SettingsSectionCard>
    );
}
