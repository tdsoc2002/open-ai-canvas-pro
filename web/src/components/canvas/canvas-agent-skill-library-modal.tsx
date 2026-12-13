import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Input } from "antd";
import {
    AudioLines,
    Blocks,
    BookOpen,
    Eye,
    Film,
    Gem,
    Globe,
    Layers3,
    ListOrdered,
    LoaderCircle,
    Megaphone,
    MessageSquareText,
    Palette,
    PencilLine,
    Pin,
    Plus,
    Scissors,
    Search,
    ShoppingBag,
    UserRound,
    Users,
    Video,
    Wand2,
    Workflow,
    X,
    type IconComponent,
} from "@/components/ui/icons";
import { useTranslation } from "react-i18next";
import { currentLocale } from "@/i18n";

import { AppModal } from "@/components/ui/product/app-modal";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { Skill, SkillCategory, SkillLibraryCategory } from "@/services/api/skills";
import { curationIcon, matchesCuration, effectiveCurationRoot, type useSkillCuration } from "@/components/skills/skill-curation-browser";
import { AGENT_PINNED_SKILL_LIMIT } from "./canvas-cloud-agent-settings";

type SkillLibraryTab = "enabled" | "installed" | "market";
type SkillTone = "drama" | "ecommerce" | "creative" | "social" | "default";

type CanvasAgentSkillLibraryModalProps = {
    curationState: ReturnType<typeof useSkillCuration>;
    platformCategory: string;
    onPlatformCategoryChange: (value: string) => void;
    open: boolean;
    theme: CanvasTheme;
    installedSkills: Skill[];
    marketSkills: Skill[];
    selectedSkillIds: string[];
    categories: SkillCategory[];
    libraryCategories: SkillLibraryCategory[];
    category: string;
    search: string;
    loading: boolean;
    hasMore: boolean;
    presets?: ReactNode;
    onClose: () => void;
    onCategoryChange: (value: string) => void;
    onSearch: (value: string) => void;
    onToggle: (skillId: string) => void;
    onInstall: (skill: Skill) => Promise<void>;
    onLoadMore: () => Promise<void>;
    onRetryMarket?: () => void;
};

export function CanvasAgentSkillLibraryModal({
    curationState,
    platformCategory,
    onPlatformCategoryChange,
    open,
    theme,
    installedSkills,
    marketSkills,
    selectedSkillIds,
    categories,
    libraryCategories,
    category,
    search,
    loading,
    hasMore,
    presets,
    onClose,
    onCategoryChange,
    onSearch,
    onToggle,
    onInstall,
    onLoadMore,
    onRetryMarket,
}: CanvasAgentSkillLibraryModalProps) {
    const { t } = useTranslation();
    const [tab, setTab] = useState<SkillLibraryTab>("market");
    const [libraryCategoryId, setLibraryCategoryId] = useState("all");
    const [activeSkillId, setActiveSkillId] = useState<string | null>(null);
    const [mobilePreviewOpen, setMobilePreviewOpen] = useState(false);
    const [installingIds, setInstallingIds] = useState<Set<string>>(() => new Set());
    const listRef = useRef<HTMLDivElement>(null);
    const loadMoreRef = useRef<HTMLDivElement>(null);
    const wasOpenRef = useRef(false);
    const selectedCount = selectedSkillIds.length;
    const retryMarket = tab === "market" ? onRetryMarket : undefined;

    useEffect(() => {
        if (open && !wasOpenRef.current) {
            setTab("market");
            setLibraryCategoryId("all");
            setMobilePreviewOpen(false);
            onCategoryChange("all");
        }
        wasOpenRef.current = open;
    }, [onCategoryChange, open]);

    useEffect(() => {
        listRef.current?.scrollTo({ top: 0 });
        setMobilePreviewOpen(false);
    }, [category, libraryCategoryId, platformCategory, search, tab]);

    useEffect(() => {
        const data = curationState.curation;
        const valid = platformCategory.startsWith("root:") ? data?.roots?.some((root) => root.id === platformCategory.slice(5)) : data?.categories.some((item) => item.id === platformCategory);
        if ((!data?.enabled || (platformCategory && platformCategory !== "__uncategorized__" && !valid)) && platformCategory) onPlatformCategoryChange("");
    }, [curationState.curation, onPlatformCategoryChange, platformCategory]);

    const librarySource = useMemo(() => (tab === "enabled" ? installedSkills.filter((skill) => selectedSkillIds.includes(skill.skillId)) : installedSkills), [installedSkills, selectedSkillIds, tab]);

    const libraryCategoryCounts = useMemo(() => {
        const counts = new Map<string, number>();
        librarySource.forEach((skill) => {
            const categoryId = skill.libraryCategoryId || "__uncategorized__";
            counts.set(categoryId, (counts.get(categoryId) || 0) + 1);
        });
        return counts;
    }, [librarySource]);

    const visibleSkills = useMemo(() => {
        const keyword = search.trim().toLocaleLowerCase("zh-CN");
        const source = tab === "market" ? marketSkills : librarySource;
        return source.filter((skill) => {
            if (!matchesCuration(skill, curationState.curation, platformCategory)) return false;
            if (tab === "market" && category !== "all" && skill.tag !== category) return false;
            if (tab !== "market") {
                if (libraryCategoryId === "__uncategorized__" && skill.libraryCategoryId) return false;
                if (libraryCategoryId !== "all" && libraryCategoryId !== "__uncategorized__" && skill.libraryCategoryId !== libraryCategoryId) return false;
            }
            if (!keyword) return true;
            return `${skill.skillName} ${skill.description || ""} ${skill.instruction || ""} ${skill.extraInfo || ""} ${skill.effectiveUser?.name || ""} ${categories.find((item) => item.value === skill.tag)?.label || ""}`
                .toLocaleLowerCase("zh-CN")
                .includes(keyword);
        });
    }, [categories, category, libraryCategoryId, librarySource, marketSkills, search, tab, curationState.curation, platformCategory]);

    useEffect(() => {
        if (!visibleSkills.length) {
            setActiveSkillId(null);
            return;
        }
        if (!activeSkillId || !visibleSkills.some((skill) => skill.skillId === activeSkillId)) {
            setActiveSkillId(visibleSkills[0].skillId);
        }
    }, [activeSkillId, visibleSkills]);

    useEffect(() => {
        const target = loadMoreRef.current;
        if (!open || tab !== "market" || !target || !hasMore || loading || onRetryMarket || typeof IntersectionObserver === "undefined") return;
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) void onLoadMore();
            },
            { root: listRef.current, rootMargin: "180px 0px" },
        );
        observer.observe(target);
        return () => observer.disconnect();
    }, [hasMore, loading, onLoadMore, onRetryMarket, open, tab, visibleSkills.length]);

    const categoryItems = useMemo(() => {
        const unique = new Map<string, SkillCategory>();
        categories.forEach((item) => {
            if (item.value && item.value !== "all" && item.label) unique.set(item.value, item);
        });
        return [...unique.values()];
    }, [categories]);

    const marketplaceCategoryTotal = useMemo(() => {
        const sum = categoryItems.reduce((total, item) => total + (item.count || 0), 0);
        return sum > 0 ? sum : marketSkills.length > 0 ? marketSkills.length : undefined;
    }, [categoryItems, marketSkills.length]);

    const resolveCategoryMeta = useCallback(
        (skill: Skill) => {
            const rootId = curationState.curation?.enabled ? effectiveCurationRoot(skill, curationState.curation) : undefined;
            const root = rootId ? curationState.curation?.roots?.find((item) => item.id === rootId) : undefined;
            const label = root?.name || categories.find((item) => item.value === skill.tag)?.label || t("canvasA.skillLibrary.other");
            const tone = resolveSkillTone(root?.id || skill.tag, root?.iconKey);
            return { label, tone };
        },
        [categories, curationState.curation, t],
    );

    const skillGroups = useMemo(() => {
        const shouldGroup = tab === "market" && category === "all" && !platformCategory && !search.trim() && visibleSkills.length > 0;
        if (!shouldGroup) return [{ key: "flat", label: "", tone: "default" as SkillTone, skills: visibleSkills }];

        const buckets = new Map<string, { key: string; label: string; tone: SkillTone; skills: Skill[] }>();
        if (curationState.curation?.enabled && curationState.curation.roots?.length) {
            curationState.curation.roots.forEach((root) => {
                if (root.enabled) buckets.set(root.id, { key: root.id, label: root.name, tone: resolveSkillTone(root.id, root.iconKey), skills: [] });
            });
            visibleSkills.forEach((skill) => {
                const rootId = effectiveCurationRoot(skill, curationState.curation!);
                const bucket = buckets.get(rootId) || buckets.get("__other__") || { key: "__other__", label: t("canvasA.skillLibrary.other"), tone: "default" as SkillTone, skills: [] };
                bucket.skills.push(skill);
                if (!buckets.has(bucket.key)) buckets.set(bucket.key, bucket);
            });
        } else {
            categoryItems.forEach((item) => {
                buckets.set(item.value, { key: item.value, label: item.label, tone: resolveSkillTone(item.value), skills: [] });
            });
            visibleSkills.forEach((skill) => {
                const bucket = buckets.get(skill.tag) || buckets.get("__other__") || { key: "__other__", label: t("canvasA.skillLibrary.other"), tone: resolveSkillTone(skill.tag), skills: [] };
                bucket.skills.push(skill);
                if (!buckets.has(bucket.key)) buckets.set(bucket.key, bucket);
            });
        }

        const nonEmpty = [...buckets.values()].filter((group) => group.skills.length > 0);
        return nonEmpty.length > 1 ? nonEmpty : [{ key: "flat", label: "", tone: "default" as SkillTone, skills: visibleSkills }];
    }, [category, categoryItems, curationState.curation, platformCategory, search, t, tab, visibleSkills]);

    const activeSkill = useMemo(() => visibleSkills.find((skill) => skill.skillId === activeSkillId) || visibleSkills[0] || null, [activeSkillId, visibleSkills]);

    const handleInstall = useCallback(
        async (skill: Skill) => {
            if (installingIds.has(skill.skillId)) return;
            setInstallingIds((current) => new Set(current).add(skill.skillId));
            try {
                await onInstall(skill);
            } finally {
                setInstallingIds((current) => {
                    const next = new Set(current);
                    next.delete(skill.skillId);
                    return next;
                });
            }
        },
        [installingIds, onInstall],
    );

    const emptyText = tab === "enabled" ? (selectedCount === 0 ? t("canvasA.skillLibrary.emptyPinned") : t("canvasA.skillLibrary.noPinnedMatch")) : tab === "installed" ? t("canvasA.skillLibrary.noInstalledMatch") : t("canvasA.skillLibrary.noMarketMatch");

    const changeTab = (value: SkillLibraryTab) => {
        setTab(value);
        setLibraryCategoryId("all");
        onCategoryChange("all");
        onPlatformCategoryChange("");
    };

    const selectMarketplaceCategory = (value: string) => {
        setTab("market");
        setLibraryCategoryId("all");
        onCategoryChange(value);
    };

    const selectLibraryCategory = (value: string) => {
        setTab((current) => (current === "enabled" ? "enabled" : "installed"));
        setLibraryCategoryId(value);
        onCategoryChange("all");
    };

    return (
        <AppModal
            rootClassName="canvas-agent-skill-library-modal"
            open={open}
            title={t("canvasA.skillLibrary.title")}
            classNames={{ header: "sr-only" }}
            footer={null}
            centered
            width="min(1080px, calc(100vw - 32px))"
            closable={false}
            onCancel={onClose}
            flush
        >
            <section className="canvas-agent-skill-library-shell" style={{ color: theme.node.text, background: theme.node.panel }} data-canvas-no-zoom data-canvas-wheel-scroll aria-label={t("canvasA.skillLibrary.label")}>
                <header className="canvas-agent-skill-library-header">
                    <h2>{t("canvasA.skillLibrary.title")}</h2>
                    <Input
                        allowClear
                        prefix={<Search className="size-4" style={{ color: theme.node.muted }} aria-hidden="true" />}
                        value={search}
                        onChange={(event) => onSearch(event.target.value)}
                        placeholder={t("canvasA.skillLibrary.searchPlaceholder")}
                        aria-label={t("canvasA.skillLibrary.searchLabel")}
                        className="canvas-agent-skill-library-search"
                    />
                    <button
                        type="button"
                        className="canvas-agent-skill-library-count"
                        onClick={() => changeTab(tab === "enabled" ? "market" : "enabled")}
                        aria-pressed={tab === "enabled"}
                        aria-label={t("canvasA.skillLibrary.pinnedCountLabel", { count: selectedCount, limit: AGENT_PINNED_SKILL_LIMIT })}
                    >
                        <Pin className="size-4" aria-hidden="true" />
                        <span>{t("canvasA.skillLibrary.pinned")}</span>
                        <span>
                            <strong>{selectedCount}</strong> / {AGENT_PINNED_SKILL_LIMIT}
                        </span>
                    </button>
                    <button type="button" className="canvas-agent-skill-library-close" aria-label={t("canvasA.skillLibrary.close")} onClick={onClose}>
                        <X className="size-5" aria-hidden="true" />
                    </button>
                </header>

                <nav className="canvas-agent-skill-library-sidebar thin-scrollbar" aria-label={t("canvasA.skillLibrary.navLabel")}>
                    {curationState.error ? <Alert type="warning" title={curationState.error} action={<Button onClick={curationState.retry}>{t("common.retry")}</Button>} /> : null}
                    <div className="canvas-agent-skill-library-category-group">
                        <div className="canvas-agent-skill-library-category-heading">{t("canvasA.skillLibrary.marketCategories")}</div>
                        <SkillTab active={tab === "market" && category === "all"} label={t("canvasA.skillLibrary.allSkills")} count={marketplaceCategoryTotal} onClick={() => changeTab("market")} />
                        {!curationState.curation?.enabled &&
                            categoryItems.map((item) => (
                                <SkillTab
                                    key={item.value}
                                    active={tab === "market" && category === item.value}
                                    tone={resolveSkillTone(item.value)}
                                    label={item.label}
                                    count={item.count && item.count > 0 ? item.count : undefined}
                                    onClick={() => selectMarketplaceCategory(item.value)}
                                />
                            ))}
                    </div>
                    {curationState.curation?.enabled ? (
                        <div className="canvas-agent-skill-library-category-group" role="group" aria-label={t("canvasA.skillLibrary.platformCategories")}>
                            <div className="canvas-agent-skill-library-category-heading">{t("canvasA.skillLibrary.platformCategories")}</div>
                            <SkillTab active={!platformCategory} label={t("canvasA.skillLibrary.allCategories")} onClick={() => onPlatformCategoryChange("")} />
                            <SkillTab active={platformCategory === "__uncategorized__"} label={t("canvasA.skillLibrary.unsubdivided")} onClick={() => onPlatformCategoryChange("__uncategorized__")} />
                            {(curationState.curation.roots || []).map((root) => {
                                const Icon = curationIcon(root.iconKey);
                                const children = curationState.curation?.categories.filter((item) => item.rootTag === root.id) || [];
                                return (
                                    <div key={root.id} className="canvas-agent-skill-library-platform-branch">
                                        <SkillTab active={platformCategory === `root:${root.id}`} icon={<Icon className="size-4" aria-hidden="true" />} label={root.name} onClick={() => onPlatformCategoryChange(`root:${root.id}`)} />
                                        {children.map((item) => (
                                            <SkillTab key={item.id} active={platformCategory === item.id} label={item.name} onClick={() => onPlatformCategoryChange(item.id)} />
                                        ))}
                                    </div>
                                );
                            })}
                            {(curationState.curation.categories || [])
                                .filter((item) => !(curationState.curation?.roots || []).some((root) => root.id === item.rootTag))
                                .map((item) => (
                                    <SkillTab key={item.id} active={platformCategory === item.id} label={item.name} onClick={() => onPlatformCategoryChange(item.id)} />
                                ))}
                        </div>
                    ) : null}
                    <div className="canvas-agent-skill-library-category-group">
                        <div className="canvas-agent-skill-library-category-heading">{t("canvasA.skillLibrary.myCategories")}</div>
                        <SkillTab active={tab !== "market" && libraryCategoryId === "all"} label={t("canvasA.skillLibrary.allCategories")} count={librarySource.length} onClick={() => selectLibraryCategory("all")} />
                        <SkillTab
                            active={tab !== "market" && libraryCategoryId === "__uncategorized__"}
                            label={t("canvasA.skillLibrary.uncategorized")}
                            count={libraryCategoryCounts.get("__uncategorized__") || 0}
                            onClick={() => selectLibraryCategory("__uncategorized__")}
                        />
                        {libraryCategories.map((item) => (
                            <SkillTab key={item.id} active={tab !== "market" && libraryCategoryId === item.id} label={item.name} count={libraryCategoryCounts.get(item.id) || 0} onClick={() => selectLibraryCategory(item.id)} />
                        ))}
                    </div>
                </nav>

                <div className="canvas-agent-skill-library-workspace">
                    <div className="canvas-agent-skill-library-content">
                        <div ref={listRef} className="canvas-agent-skill-library-list thin-scrollbar" aria-label={t("canvasA.skillLibrary.list")} aria-busy={loading}>
                            {presets}
                            {visibleSkills.length > 0 ? (
                                <div className="canvas-agent-skill-library-groups">
                                    {skillGroups.map((group) => (
                                        <section key={group.key} className="canvas-agent-skill-group">
                                            {group.label ? (
                                                <div className="canvas-agent-skill-group-heading">
                                                    <span className="canvas-agent-skill-tone-dot" data-tone={group.tone} aria-hidden="true" />
                                                    <span>{group.label}</span>
                                                </div>
                                            ) : null}
                                            <div className="canvas-agent-skill-library-rows">
                                                {group.skills.map((skill) => {
                                                    const { tone } = resolveCategoryMeta(skill);
                                                    return (
                                                        <SkillLibraryRow
                                                            key={skill.skillId}
                                                            skill={skill}
                                                            tone={tone}
                                                            active={activeSkill?.skillId === skill.skillId}
                                                            selected={selectedSkillIds.includes(skill.skillId)}
                                                            canSelect={selectedCount < AGENT_PINNED_SKILL_LIMIT || selectedSkillIds.includes(skill.skillId)}
                                                            installing={installingIds.has(skill.skillId)}
                                                            onHover={() => setActiveSkillId(skill.skillId)}
                                                            onSelect={() => {
                                                                setActiveSkillId(skill.skillId);
                                                                setMobilePreviewOpen(true);
                                                            }}
                                                            onToggle={() => onToggle(skill.skillId)}
                                                            onInstall={() => void handleInstall(skill)}
                                                        />
                                                    );
                                                })}
                                            </div>
                                        </section>
                                    ))}
                                    {tab === "market" && hasMore ? <div ref={loadMoreRef} className="h-px" aria-hidden="true" /> : null}
                                </div>
                            ) : loading ? (
                                <div className="canvas-agent-skill-library-state" style={{ color: theme.node.muted }}>
                                    <LoaderCircle className="size-5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                                    {t("canvasA.skillLibrary.loading")}
                                </div>
                            ) : (
                                <div className="canvas-agent-skill-library-state" style={{ color: theme.node.muted }}>
                                    <Blocks className="size-6" aria-hidden="true" />
                                    <span>{retryMarket ? t("errors.requestFailed") : emptyText}</span>
                                    {retryMarket ? (
                                        <Button size="small" onClick={retryMarket}>
                                            {t("common.retry")}
                                        </Button>
                                    ) : tab !== "market" ? (
                                        <Button size="small" onClick={() => changeTab("market")}>
                                            {t("canvasA.skillLibrary.browseMarket")}
                                        </Button>
                                    ) : null}
                                </div>
                            )}
                        </div>

                        <footer className="canvas-agent-skill-library-footer" style={{ color: theme.node.muted, borderColor: theme.node.stroke }}>
                            <span>
                                {tab === "enabled"
                                    ? t("canvasA.skillLibrary.footerPinned", { count: visibleSkills.length })
                                    : tab === "installed"
                                      ? t("canvasA.skillLibrary.footerInstalled", { count: visibleSkills.length })
                                      : retryMarket
                                        ? visibleSkills.length > 0 && t("errors.requestFailed")
                                        : loading && visibleSkills.length === 0
                                          ? t("canvasA.skillLibrary.loading")
                                          : t("canvasA.skillLibrary.footerMarket", { count: visibleSkills.length })}
                            </span>
                            {retryMarket ? (
                                visibleSkills.length > 0 ? (
                                    <Button size="small" disabled={loading} onClick={retryMarket}>
                                        {t("common.retry")}
                                    </Button>
                                ) : null
                            ) : tab === "market" && hasMore ? (
                                <Button size="small" disabled={loading} loading={loading} onClick={() => void onLoadMore()}>
                                    {loading ? t("canvasA.skillLibrary.loadingShort") : t("canvasA.toolPicker.loadMore")}
                                </Button>
                            ) : tab === "market" && loading && visibleSkills.length === 0 ? null : (
                                <span>{tab === "market" ? t("canvasA.skillLibrary.allLoaded") : t("canvasA.skillLibrary.pinLimit", { limit: AGENT_PINNED_SKILL_LIMIT })}</span>
                            )}
                        </footer>
                    </div>

                    <SkillLibraryPreview
                        skill={activeSkill}
                        categoryMeta={activeSkill ? resolveCategoryMeta(activeSkill) : undefined}
                        loading={loading}
                        mobileOpen={mobilePreviewOpen && Boolean(activeSkill)}
                        selected={activeSkill ? selectedSkillIds.includes(activeSkill.skillId) : false}
                        canSelect={activeSkill ? selectedCount < AGENT_PINNED_SKILL_LIMIT || selectedSkillIds.includes(activeSkill.skillId) : false}
                        installing={activeSkill ? installingIds.has(activeSkill.skillId) : false}
                        onCloseMobile={() => setMobilePreviewOpen(false)}
                        onToggle={() => {
                            if (activeSkill) onToggle(activeSkill.skillId);
                        }}
                        onInstall={() => {
                            if (activeSkill) void handleInstall(activeSkill);
                        }}
                    />
                </div>
            </section>
        </AppModal>
    );
}

function SkillTab({ active, icon, tone, label, count, onClick }: { active: boolean; icon?: ReactNode; tone?: SkillTone; label: string; count?: number; onClick: () => void }) {
    return (
        <button type="button" aria-pressed={active} className={`canvas-agent-skill-library-tab${active ? " is-active" : ""}`} onClick={onClick}>
            {icon || (tone ? <span className="canvas-agent-skill-tone-dot" data-tone={tone} aria-hidden="true" /> : null)}
            <span className="canvas-agent-skill-library-tab-label">{label}</span>
            {typeof count === "number" ? <span className="canvas-agent-skill-library-tab-count">{count}</span> : null}
        </button>
    );
}

function SkillActionButton({ isAdded, selected, canSelect, installing, onToggle, onInstall }: { isAdded?: boolean; selected: boolean; canSelect: boolean; installing: boolean; onToggle: () => void; onInstall: () => void }) {
    const { t } = useTranslation();
    if (isAdded) {
        return (
            <Button
                size="small"
                type="default"
                className={`canvas-agent-skill-pin-btn${selected ? " is-selected" : ""}`}
                disabled={!canSelect}
                aria-pressed={selected}
                title={!canSelect ? t("canvasA.skillLibrary.pinLimitTitle", { limit: AGENT_PINNED_SKILL_LIMIT }) : t("canvasA.skillLibrary.pinHint")}
                onClick={(event) => {
                    event.stopPropagation();
                    onToggle();
                }}
            >
                {selected ? t("canvasA.skillLibrary.pinned") : t("canvasA.skillLibrary.pin")}
            </Button>
        );
    }
    return (
        <Button
            size="small"
            icon={<Plus className="size-3.5" />}
            loading={installing}
            disabled={installing}
            onClick={(event) => {
                event.stopPropagation();
                onInstall();
            }}
        >
            {t("canvasA.skillLibrary.add")}
        </Button>
    );
}

function SkillLibraryRow({
    skill,
    tone,
    active,
    selected,
    canSelect,
    installing,
    onHover,
    onSelect,
    onToggle,
    onInstall,
}: {
    skill: Skill;
    tone: SkillTone;
    active: boolean;
    selected: boolean;
    canSelect: boolean;
    installing: boolean;
    onHover: () => void;
    onSelect: () => void;
    onToggle: () => void;
    onInstall: () => void;
}) {
    const { t } = useTranslation();
    const Icon = useMemo(() => resolveSkillIcon(skill.skillName, tone), [skill.skillName, tone]);
    const tagline = useMemo(() => summarizeSkillTagline(skill.description) || t("canvasA.skillLibrary.noDescription"), [skill.description, t]);

    return (
        <article className={`canvas-agent-skill-row-item${active ? " is-active" : ""}${selected ? " is-selected" : ""}`} data-tone={tone} onMouseEnter={onHover} onClick={onSelect}>
            <span className="canvas-agent-skill-icon" aria-hidden="true">
                <Icon />
            </span>
            <button type="button" className="canvas-agent-skill-row-main" onFocus={onHover}>
                <span className="canvas-agent-skill-row-title">{skill.skillName}</span>
                <span className="canvas-agent-skill-row-tagline">{tagline}</span>
            </button>
            <div className="canvas-agent-skill-row-action">
                <SkillActionButton isAdded={skill.isAdded} selected={selected} canSelect={canSelect} installing={installing} onToggle={onToggle} onInstall={onInstall} />
            </div>
        </article>
    );
}

function SkillLibraryPreview({
    skill,
    categoryMeta,
    loading,
    mobileOpen,
    selected,
    canSelect,
    installing,
    onCloseMobile,
    onToggle,
    onInstall,
}: {
    skill: Skill | null;
    categoryMeta?: { label: string; tone: SkillTone };
    loading: boolean;
    mobileOpen: boolean;
    selected: boolean;
    canSelect: boolean;
    installing: boolean;
    onCloseMobile: () => void;
    onToggle: () => void;
    onInstall: () => void;
}) {
    const { t } = useTranslation();
    if (!skill || !categoryMeta) {
        return (
            <aside className="canvas-agent-skill-library-preview is-placeholder" aria-busy={loading} aria-hidden={!loading}>
                <div className="canvas-agent-skill-preview-scroll thin-scrollbar">
                    {loading ? (
                        <div className="canvas-agent-skill-preview-skeleton">
                            <div className="canvas-agent-skill-preview-heading">
                                <span className="canvas-agent-skill-icon is-skeleton" />
                                <span className="canvas-agent-skill-skeleton-line is-title" />
                            </div>
                            <span className="canvas-agent-skill-skeleton-line is-meta" />
                            <span className="canvas-agent-skill-skeleton-line" />
                            <span className="canvas-agent-skill-skeleton-line" />
                            <span className="canvas-agent-skill-skeleton-line is-short" />
                        </div>
                    ) : null}
                </div>
                <div className="canvas-agent-skill-preview-footer" />
            </aside>
        );
    }

    const Icon = resolveSkillIcon(skill.skillName, categoryMeta.tone);
    const author = skill.effectiveUser?.name || t("canvasA.skillLibrary.defaultAuthor");
    const addedCount = formatSkillCount(skill.addedCount || 0);

    return (
        <>
            {mobileOpen ? <div className="canvas-agent-skill-preview-backdrop" aria-hidden="true" onClick={onCloseMobile} /> : null}
            <aside className={`canvas-agent-skill-library-preview${mobileOpen ? " is-mobile-open" : ""}`} data-tone={categoryMeta.tone} aria-label={skill.skillName}>
                <div className="canvas-agent-skill-preview-scroll thin-scrollbar">
                    <header className="canvas-agent-skill-preview-heading">
                        <span className="canvas-agent-skill-icon" aria-hidden="true">
                            <Icon />
                        </span>
                        <h3 className="canvas-agent-skill-preview-title">{skill.skillName}</h3>
                        <button type="button" className="canvas-agent-skill-preview-close" aria-label={t("common.close")} onClick={onCloseMobile}>
                            <X className="size-4" aria-hidden="true" />
                        </button>
                    </header>
                    <div className="canvas-agent-skill-preview-meta">
                        <span className="canvas-agent-skill-preview-category">{categoryMeta.label}</span>
                        <span aria-hidden="true">·</span>
                        <span className="min-w-0 truncate" title={author}>
                            {author}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
                            <Users className="size-3.5" aria-hidden="true" />
                            {addedCount}
                        </span>
                    </div>
                    <p className="canvas-agent-skill-preview-desc">{skill.description?.trim() || t("canvasA.skillLibrary.noDescription")}</p>
                </div>
                <div className="canvas-agent-skill-preview-footer">
                    <SkillActionButton isAdded={skill.isAdded} selected={selected} canSelect={canSelect} installing={installing} onToggle={onToggle} onInstall={onInstall} />
                </div>
            </aside>
        </>
    );
}

function resolveSkillTone(tag?: string, iconKey?: string): SkillTone {
    const key = `${tag || ""} ${iconKey || ""}`.toLowerCase();
    if (key.includes("drama") || key.includes("film") || key.includes("video") || key.includes("story")) return "drama";
    if (key.includes("ecommerce") || key.includes("commerce") || key.includes("shopping")) return "ecommerce";
    if (key.includes("creative") || key.includes("design") || key.includes("palette")) return "creative";
    if (key.includes("social") || key.includes("megaphone")) return "social";
    return "default";
}

function resolveSkillIcon(skillName: string, tone: SkillTone): IconComponent {
    const name = skillName.toLowerCase();
    if (/音频|配音|asmr|音乐/.test(name)) return AudioLines;
    if (/微表情|表演|演员|捏脸|人像/.test(name)) return Eye;
    if (/世界观|美术设定/.test(name)) return Globe;
    if (/角色|oc魅力|造型师|精灵图/.test(name)) return UserRound;
    if (/故事开发|故事结构|五阶段|弧光|实战手册|故事营销/.test(name)) return BookOpen;
    if (/剧本撰写|剧本工业|剧作工坊|散文|文案/.test(name)) return PencilLine;
    if (/对白|台词|相声|脱口秀|采访/.test(name)) return MessageSquareText;
    if (/三幕|喜剧|剧场/.test(name)) return ListOrdered;
    if (/一条龙|工作流|流水线|全链路|产线|路由/.test(name)) return Workflow;
    if (/剪辑|节奏|反转|一镜到底/.test(name)) return Scissors;
    if (/特效|变身|提示词|seedance|h3|freestyle|基调/.test(name)) return Wand2;
    if (/套图|系列|图层|上色|图片编辑|图片标注/.test(name)) return Layers3;
    if (/珠宝/.test(name)) return Gem;
    if (/一图成片|广告|发布片|成片|预告|电子产品/.test(name)) return Video;
    if (/分镜|镜头|视听|导演/.test(name)) return Film;
    if (/电商|商拍|带货|穿搭|试穿|消费心理|小红书|社媒/.test(name)) return ShoppingBag;

    const categoryIcons = { drama: Film, ecommerce: ShoppingBag, creative: Palette, social: Megaphone, default: Blocks };
    return categoryIcons[tone];
}

function summarizeSkillTagline(description?: string) {
    if (!description) return "";
    const normalized = description
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^(?:本技能(?:用于|旨在)?|通用[^。；\n]*?skill\s*(?:[（(][^）)]*[）)])?\s*[。，、：:\s]*)/i, "")
        .trim();
    const firstSentence = normalized.split(/[。！？；\n]/)[0]?.trim() || normalized;
    return firstSentence;
}

function formatSkillCount(value: number) {
    return new Intl.NumberFormat(currentLocale(), { notation: "compact", maximumFractionDigits: 1 }).format(value);
}
