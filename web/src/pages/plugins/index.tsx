import { CollectionToolbar } from "@/components/layout/collection-toolbar";
import { App, Button, Input, Typography } from "antd";
import { Switch } from "@/components/ui/base/switch";
import { AppModal } from "@/components/ui/product/app-modal";
import { CalendarDays, CheckCircle2, Clock3, ExternalLink, FolderOpen, PlugZap, RefreshCw, Search, Settings2, ShieldCheck, SlidersHorizontal } from "@/components/ui/icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";

import { EmptyState } from "@/components/ui/product/empty-state";
import { PageHeader } from "@/components/layout/workspace-page";
import { listRegisteredPlugins } from "@/lib/plugins/plugin-registry";
import { pluginMatchesSearch } from "@/lib/plugins/plugin-search";
import "@/lib/plugins/builtin";
import { EAGLE_DEFAULT_BASE_URL, EAGLE_PLUGIN_ID } from "@/lib/plugins/builtin/eagle";
import { PROMPT_OPTIMIZER_PLUGIN_ID } from "@/lib/plugins/builtin/prompt-optimizer";
import { isOfficialApplicationPluginId } from "@/lib/plugins/official-applications";
import type { PluginManifest, RegisteredPlugin } from "@/lib/plugins/plugin-types";
import { getEagleLibrary, type EagleFolder } from "@/services/api/eagle";
import { fetchPlugins, setUserPluginEnabled, type BackendPlugin } from "@/services/api/plugins";
import { usePluginStore } from "@/stores/use-plugin-store";
import { useUserStore } from "@/stores/use-user-store";

import { PluginDetailsModal } from "./plugin-documentation-modals";
import "./plugins.css";
import { Select } from "@/components/ui/base/select";

const categoryLabels: Record<string, string> = {
    provider: "模型渠道",
    "canvas-node": "画布节点",
    workflow: "工作流",
    transform: "媒体转换",
    "asset-source": "素材来源",
    "ai-capability": "AI 能力",
    "usage-observer": "用量观察",
    agent: "智能体",
    "import-export": "导入导出",
};

const surfaceLabels: Record<string, string> = {
    node: "画布节点",
    fullscreen: "全屏工作台",
    hybrid: "混合接入",
    "asset-source": "素材库",
};

const permissionLabels: Record<string, string> = {
    "canvas.read": "读取画布",
    "canvas.write": "修改画布",
    "asset.read": "读取素材",
    "asset.search": "搜索素材",
    "asset.import": "导入素材",
    "asset.upload": "上传素材",
    "generation.run": "调用生成",
    "ai.text": "调用已配置的文本/视觉理解模型",
    "media.read": "读取输入媒体",
    "external.open": "打开外部详情",
};

const pluginDateFormatter = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "short", day: "numeric" });

export default function PluginsPage() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const user = useUserStore((state) => state.user);
    const installations = usePluginStore((state) => state.installations);
    const ensurePlugin = usePluginStore((state) => state.ensurePlugin);
    const setEnabled = usePluginStore((state) => state.setEnabled);
    const setPluginStates = usePluginStore((state) => state.setPluginStates);
    const pluginStates = usePluginStore((state) => state.pluginStates);
    const updateConfig = usePluginStore((state) => state.updateConfig);
    const builtinPlugins = useMemo(() => listRegisteredPlugins().filter((plugin) => isOfficialApplicationPluginId(plugin.manifest.id)), []);
    const [backendPlugins, setBackendPlugins] = useState<BackendPlugin[]>([]);
    const [backendPluginsLoading, setBackendPluginsLoading] = useState(false);
    const [changingPluginIds, setChangingPluginIds] = useState<string[]>([]);
    const [settingsPluginId, setSettingsPluginId] = useState<string | null>(null);
    const [detailsPluginId, setDetailsPluginId] = useState<string | null>(null);
    const [detailsRestoreFocus, setDetailsRestoreFocus] = useState(false);
    const [searchParams] = useSearchParams();
    const [search, setSearch] = useState(() => searchParams.get("search") ?? "");
    const [statusFilter, setStatusFilter] = useState<"all" | "enabled" | "disabled">("all");
    const [trustFilter, setTrustFilter] = useState<"all" | "trusted">("all");
    const [eagleBaseUrl, setEagleBaseUrl] = useState(EAGLE_DEFAULT_BASE_URL);
    const [eagleAutoUploadGenerated, setEagleAutoUploadGenerated] = useState(false);
    const [eagleGeneratedFolderId, setEagleGeneratedFolderId] = useState("");
    const [eagleFolders, setEagleFolders] = useState<EagleFolder[]>([]);
    const [eagleFoldersLoading, setEagleFoldersLoading] = useState(false);
    const [eagleFoldersError, setEagleFoldersError] = useState("");
    const folderRequest = useRef<AbortController | null>(null);

    useEffect(() => {
        for (const plugin of builtinPlugins) ensurePlugin(plugin.manifest);
    }, [builtinPlugins, ensurePlugin]);

    const reloadBackendPlugins = async () => {
        setBackendPluginsLoading(true);
        try {
            const result = await fetchPlugins();
            const plugins = Array.isArray(result.plugins) ? result.plugins : [];
            setBackendPlugins(user?.role === "admin" ? plugins : plugins.filter((plugin) => plugin.management.activationScope === "user" || plugin.management.kind === "application"));
            setPluginStates(result.states || {});
        } catch (error) {
            message.error(error instanceof Error ? error.message : "读取插件中心失败");
            setBackendPlugins([]);
        } finally {
            setBackendPluginsLoading(false);
        }
    };

    useEffect(() => {
        void reloadBackendPlugins();
    }, [user?.id]);

    const registeredPlugins = useMemo(() => {
        const byId = new Map(builtinPlugins.map((plugin) => [plugin.manifest.id, plugin]));
        for (const plugin of backendPlugins) byId.set(plugin.manifest.id, toRegisteredPlugin(plugin));
        return [...byId.values()];
    }, [backendPlugins, builtinPlugins]);
    const backendPluginById = useMemo(() => new Map(backendPlugins.map((plugin) => [plugin.manifest.id, plugin])), [backendPlugins]);

    const eagle = installations.find((item) => item.manifest.id === EAGLE_PLUGIN_ID);

    useEffect(() => {
        if (settingsPluginId !== EAGLE_PLUGIN_ID) return;
        const configured = eagle?.config.baseUrl;
        setEagleBaseUrl(typeof configured === "string" && configured.trim() ? configured : EAGLE_DEFAULT_BASE_URL);
        const autoUpload = eagle?.config.autoUploadGenerated;
        setEagleAutoUploadGenerated(autoUpload === true || autoUpload === "true");
        const folderId = eagle?.config.generatedFolderId;
        setEagleGeneratedFolderId(typeof folderId === "string" ? folderId : "");
    }, [settingsPluginId, eagle?.config.baseUrl, eagle?.config.autoUploadGenerated, eagle?.config.generatedFolderId]);

    useEffect(() => {
        setEagleFolders([]);
        setEagleFoldersLoading(false);
        setEagleFoldersError("");
        return () => folderRequest.current?.abort();
    }, [settingsPluginId, eagleBaseUrl]);

    const filteredPlugins = useMemo(() => {
        const normalizedSearch = search.trim().toLocaleLowerCase();
        return registeredPlugins.filter((plugin) => {
            const state = pluginStates[plugin.manifest.id];
            const installation = installations.find((item) => item.manifest.id === plugin.manifest.id);
            const enabled = state?.effectiveEnabled ?? Boolean(installation?.enabled);
            const manifest = plugin.manifest;
            if (!pluginMatchesSearch(manifest, search) && !contributionKindsFor(manifest).some((kind) => (categoryLabels[kind] ?? kind).toLocaleLowerCase().includes(normalizedSearch))) return false;
            if (trustFilter === "trusted" && !manifest.trusted) return false;
            if (statusFilter === "enabled" && !enabled) return false;
            if (statusFilter === "disabled" && enabled) return false;
            return true;
        });
    }, [installations, pluginStates, registeredPlugins, search, statusFilter, trustFilter]);

    const settingsPlugin = settingsPluginId ? registeredPlugins.find((plugin) => plugin.manifest.id === settingsPluginId) : undefined;
    const settingsInstallation = settingsPlugin ? installations.find((item) => item.manifest.id === settingsPlugin.manifest.id) : undefined;
    const settingsEnabled = settingsPlugin ? (pluginStates[settingsPlugin.manifest.id]?.effectiveEnabled ?? Boolean(settingsInstallation?.enabled)) : false;
    const detailsPlugin = detailsPluginId ? registeredPlugins.find((plugin) => plugin.manifest.id === detailsPluginId) : undefined;

    const hasPluginConfiguration = (plugin: RegisteredPlugin) => Boolean(plugin.manifest.configuration?.fields?.length);
    const canConfigurePlugin = (plugin: RegisteredPlugin) => Boolean(pluginStates[plugin.manifest.id]?.canConfigure) && hasPluginConfiguration(plugin);

    const isPluginEnabled = (plugin: RegisteredPlugin, installation = installations.find((item) => item.manifest.id === plugin.manifest.id)) => pluginStates[plugin.manifest.id]?.effectiveEnabled ?? Boolean(installation?.enabled);

    const togglePlugin = async (plugin: RegisteredPlugin, enabled: boolean) => {
        const id = plugin.manifest.id;
        setChangingPluginIds((ids) => [...ids, id]);
        try {
            const next = await setUserPluginEnabled(id, enabled);
            setEnabled(id, next.userEnabled);
            setPluginStates({ ...usePluginStore.getState().pluginStates, [next.pluginId]: next });
            message.success(`${plugin.manifest.name}${enabled ? "已启用" : "已停用"}`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "更新插件状态失败");
        } finally {
            setChangingPluginIds((ids) => ids.filter((item) => item !== id));
        }
    };

    const loadEagleFolders = async () => {
        const controller = new AbortController();
        folderRequest.current = controller;
        setEagleFoldersLoading(true);
        setEagleFoldersError("");
        try {
            const result = await getEagleLibrary(eagleBaseUrl.trim().replace(/\/$/, ""), controller.signal);
            if (controller.signal.aborted) return;
            setEagleFolders(result.library.folders || []);
        } catch (reason) {
            if (controller.signal.aborted) return;
            setEagleFoldersError(reason instanceof Error ? reason.message : "读取 Eagle 文件夹失败");
            setEagleFolders([]);
        } finally {
            if (!controller.signal.aborted) setEagleFoldersLoading(false);
        }
    };

    const saveEagleConfig = () => {
        const baseUrl = eagleBaseUrl.trim().replace(/\/$/, "");
        if (!/^https?:\/\//i.test(baseUrl)) {
            message.error("Eagle 地址必须以 http:// 或 https:// 开头");
            return;
        }
        updateConfig(EAGLE_PLUGIN_ID, { baseUrl, autoUploadGenerated: eagleAutoUploadGenerated, generatedFolderId: eagleGeneratedFolderId });
        message.success("Eagle 插件配置已保存");
    };

    return (
        <main className="app-workspace-page plugins-page flex h-full min-h-0 flex-col text-foreground">
            <div className="app-workspace-scroll min-h-0 flex-1 overflow-y-auto">
                <div className="plugins-page-layout">
                    <div className="plugins-sidebar">
                        <div className="plugins-sidebar-heading">
                            <PageHeader title="应用插件" />
                        </div>
                    </div>
                    <div className="plugins-page-content">
                        <CollectionToolbar
                            label="插件筛选"
                            trailing={
                                <div className="plugins-toolbar-actions">
                                    <Button icon={<RefreshCw className="size-4" />} loading={backendPluginsLoading} disabled={changingPluginIds.length > 0} onClick={() => void reloadBackendPlugins()}>
                                        刷新插件
                                    </Button>
                                </div>
                            }
                        >
                            <Input
                                className="plugins-search"
                                prefix={<Search className="size-4 text-foreground/38" aria-hidden="true" />}
                                value={search}
                                allowClear
                                placeholder="搜索应用名称、简介或能力"
                                onChange={(event) => setSearch(event.target.value)}
                            />
                            <Select
                                className="plugins-filter"
                                value={statusFilter}
                                options={[
                                    { value: "all", label: "全部状态" },
                                    { value: "enabled", label: "已启用" },
                                    { value: "disabled", label: "已停用" },
                                ]}
                                onChange={(value) => setStatusFilter(value as "all" | "enabled" | "disabled")}
                                aria-label="按状态筛选"
                            />
                            <Select
                                className="plugins-filter"
                                value={trustFilter}
                                options={[
                                    { value: "all", label: "全部来源" },
                                    { value: "trusted", label: "可信插件" },
                                ]}
                                onChange={(value) => setTrustFilter(value as "all" | "trusted")}
                                aria-label="按来源筛选"
                            />
                        </CollectionToolbar>

                        {filteredPlugins.length ? (
                            <div className="plugins-grid">
                                {filteredPlugins.map((plugin) => {
                                    const installation = installations.find((item) => item.manifest.id === plugin.manifest.id);
                                    const remote = backendPluginById.get(plugin.manifest.id);
                                    const enabled = isPluginEnabled(plugin, installation);
                                    const trusted = Boolean(plugin.manifest.trusted);
                                    const state = pluginStates[plugin.manifest.id];
                                    const canConfigure = canConfigurePlugin(plugin);
                                    return (
                                        <section key={plugin.manifest.id} className={`product-collection-card plugin-card library-card-surface${trusted ? " is-trusted" : ""}`}>
                                            <button
                                                type="button"
                                                className="plugin-card-main"
                                                aria-label={`查看${plugin.manifest.name}文档`}
                                                onClick={(event) => {
                                                    const openedByKeyboard = event.detail === 0;
                                                    setDetailsRestoreFocus(openedByKeyboard);
                                                    setDetailsPluginId(plugin.manifest.id);
                                                    if (!openedByKeyboard) event.currentTarget.blur();
                                                }}
                                            >
                                                <div className="plugin-card-heading">
                                                    <span className={`plugin-icon-tile${trusted ? " is-trusted" : ""}`} aria-hidden="true">
                                                        <PlugZap className="size-5" />
                                                    </span>
                                                    <div className="min-w-0 flex-1">
                                                        <div className="plugin-card-title-row">
                                                            <h3>{plugin.manifest.name}</h3>
                                                            <span className="plugin-version">v{plugin.manifest.version}</span>
                                                        </div>
                                                        <div className="plugin-card-labels">
                                                            <span className="plugin-source-label">官方应用</span>
                                                            {trusted ? (
                                                                <span className="plugin-trust-label">
                                                                    <ShieldCheck className="size-3.5" />
                                                                    可信插件
                                                                </span>
                                                            ) : null}
                                                            <span className="plugin-category-label">
                                                                {contributionKindsFor(plugin.manifest)
                                                                    .map((kind) => categoryLabels[kind] ?? kind)
                                                                    .join(" · ")}
                                                            </span>
                                                        </div>
                                                    </div>
                                                </div>

                                                <p className="plugin-card-description">{plugin.manifest.description}</p>

                                                <div className="plugin-card-meta">
                                                    <span>
                                                        <CalendarDays className="size-3.5" />
                                                        发布 {formatPluginDate(plugin.manifest.publishedAt)}
                                                    </span>
                                                    <span>
                                                        <Clock3 className="size-3.5" />
                                                        更新 {formatPluginDate(plugin.manifest.updatedAt)}
                                                    </span>
                                                </div>

                                                <div className="plugin-card-tags">
                                                    {(plugin.manifest.surfaces || []).map((surface) => (
                                                        <span key={surface}>{surfaceLabels[surface] ?? surface}</span>
                                                    ))}
                                                    {providerCapabilitiesFor(plugin.manifest).map((capability) => (
                                                        <span key={capability}>{capabilityLabel(capability)}</span>
                                                    ))}
                                                    {plugin.manifest.contributes.providers?.some((provider) => provider.poll) ? <span>异步轮询</span> : null}
                                                    <span>{plugin.manifest.permissions.length} 项能力</span>
                                                </div>
                                            </button>

                                            <div className="plugin-card-actions">
                                                <span role="status" className={`settings-channel-status ${enabled ? "is-ready" : ""}`}>
                                                    <i aria-hidden="true" />
                                                    {!state?.platformAvailable && state?.blockedReason ? state.blockedReason : enabled ? "已启用" : "已停用"}
                                                </span>
                                                <Switch
                                                    className="plugin-state-switch"
                                                    disabled={!state?.canToggle || backendPluginsLoading || changingPluginIds.includes(plugin.manifest.id)}
                                                    checked={enabled}
                                                    aria-label={`${plugin.manifest.name}，当前${enabled ? "已启用，点击停用" : "已停用，点击启用"}`}
                                                    title={state?.blockedReason}
                                                    onChange={(checked) => void togglePlugin(plugin, checked)}
                                                />
                                                {canConfigure ? (
                                                    <Button
                                                        className="plugin-settings-button"
                                                        icon={<Settings2 className="size-4" />}
                                                        aria-expanded={settingsPluginId === plugin.manifest.id}
                                                        aria-haspopup="dialog"
                                                        onClick={() => setSettingsPluginId(plugin.manifest.id)}
                                                    >
                                                        设置
                                                    </Button>
                                                ) : null}
                                            </div>

                                            {installation?.lastError || remote?.error ? (
                                                <Typography.Text type="danger" className="plugin-error" role="alert">
                                                    {installation?.lastError || remote?.error}
                                                </Typography.Text>
                                            ) : null}
                                        </section>
                                    );
                                })}
                            </div>
                        ) : (
                            <EmptyState
                                className="min-h-[260px] rounded-[var(--plugins-card-radius)] bg-foreground/[0.03]"
                                icon={SlidersHorizontal}
                                title="没有匹配的插件"
                                action={
                                    <Button
                                        onClick={() => {
                                            setSearch("");
                                            setStatusFilter("all");
                                            setTrustFilter("all");
                                        }}
                                    >
                                        清除筛选
                                    </Button>
                                }
                            />
                        )}

                        <AppModal
                            className="workspace-modal workspace-modal-wide plugin-settings-modal"
                            title={settingsPlugin ? `${settingsPlugin.manifest.name} 设置` : null}
                            open={Boolean(settingsPlugin)}
                            centered
                            footer={null}
                            destroyOnHidden
                            onCancel={() => setSettingsPluginId(null)}
                            styles={{ body: { maxHeight: "min(72vh, 760px)", overflowY: "auto", overscrollBehavior: "contain" } }}
                        >
                            {settingsPlugin ? (
                                <div className="plugin-settings-panel plugin-settings-modal-panel">
                                    <div className="plugin-settings-heading">
                                        {settingsPlugin.manifest.trusted ? (
                                            <span className="plugin-trust-label">
                                                <ShieldCheck className="size-3.5" />
                                                可信插件
                                            </span>
                                        ) : (
                                            <span className="plugin-category-label">第三方插件</span>
                                        )}
                                    </div>

                                    {settingsPlugin.manifest.id === EAGLE_PLUGIN_ID ? (
                                        <>
                                            <div className="plugin-settings-fields">
                                                <div className="min-w-0">
                                                    <label htmlFor="eagle-base-url">Eagle 本地 API 地址</label>
                                                    <Input
                                                        id="eagle-base-url"
                                                        aria-label="Eagle 本地 API 地址"
                                                        value={eagleBaseUrl}
                                                        onChange={(event) => {
                                                            setEagleBaseUrl(event.target.value);
                                                            setEagleGeneratedFolderId("");
                                                        }}
                                                        placeholder={EAGLE_DEFAULT_BASE_URL}
                                                    />
                                                </div>
                                                <div className="min-w-0">
                                                    <div className="plugin-setting-label-row">
                                                        <label htmlFor="eagle-auto-upload-generated">自动归档生成结果</label>
                                                        <Switch id="eagle-auto-upload-generated" checked={eagleAutoUploadGenerated} onChange={setEagleAutoUploadGenerated} aria-label="自动归档生成结果到 Eagle" />
                                                    </div>
                                                </div>
                                                <div className="min-w-0">
                                                    <div className="plugin-setting-label-row">
                                                        <label htmlFor="eagle-generated-folder">生成结果写入文件夹</label>
                                                        <Button type="link" size="small" loading={eagleFoldersLoading} onClick={() => void loadEagleFolders()}>
                                                            读取文件夹
                                                        </Button>
                                                    </div>
                                                    <Select
                                                        id="eagle-generated-folder"
                                                        appearance="field"
                                                        aria-label="生成结果写入文件夹"
                                                        showSearch
                                                        allowClear
                                                        value={eagleGeneratedFolderId || undefined}
                                                        placeholder="Eagle 根目录"
                                                        optionFilterProp="label"
                                                        options={[{ value: "__root__", label: "Eagle 根目录" }, ...eagleFolderOptions(eagleFolders)]}
                                                        onChange={(value) => setEagleGeneratedFolderId(value === "__root__" || !value ? "" : value)}
                                                    />
                                                    {eagleFoldersError ? <p>{eagleFoldersError}</p> : null}
                                                </div>
                                            </div>
                                            <div className="plugin-settings-actions">
                                                <Button type="primary" icon={<CheckCircle2 className="size-4" />} onClick={saveEagleConfig}>
                                                    保存配置
                                                </Button>
                                                <Button icon={<FolderOpen className="size-4" />} disabled={!settingsEnabled} onClick={() => navigate("/plugins/eagle")}>
                                                    打开 Eagle 素材库
                                                </Button>
                                                <Button icon={<ExternalLink className="size-4" />} href="https://api.eagle.cool/" target="_blank">
                                                    查看 API
                                                </Button>
                                            </div>
                                        </>
                                    ) : settingsPlugin.manifest.id === PROMPT_OPTIMIZER_PLUGIN_ID ? (
                                        <div className="rounded-[var(--r-lg)] bg-foreground/4 px-3.5 py-3 text-[var(--fs-body)] leading-6 text-foreground/75 inset-ring inset-ring-foreground/8">
                                            <p>在创作页或图片、视频节点的提示词编辑器中使用“优化”按钮，即可让当前文本模型整理提示词。</p>
                                            <p className="mt-2 text-[var(--fs-micro)] text-muted-foreground">插件不会自动覆盖原提示词，只有点击“采用”后才会回填到当前输入框。</p>
                                        </div>
                                    ) : (
                                        <div className="plugin-settings-empty">
                                            {`贡献能力：${
                                                contributionKindsFor(settingsPlugin.manifest)
                                                    .map((kind) => categoryLabels[kind] || kind)
                                                    .join("、") || "未声明"
                                            }。当前接入位置和权限会根据插件清单自动生效。`}
                                        </div>
                                    )}

                                    <div className="plugin-permissions">
                                        <div>
                                            <span>接入位置</span>
                                            {(settingsPlugin.manifest.surfaces || []).map((surface) => surfaceLabels[surface] ?? surface).join("、") || "由贡献点决定"}
                                        </div>
                                        <div>
                                            <span>插件能力</span>
                                            {(settingsPlugin.manifest.permissions || []).map((permission) => permissionLabels[permission] ?? permission).join("、") || "未声明"}
                                        </div>
                                    </div>
                                </div>
                            ) : null}
                        </AppModal>
                        <PluginDetailsModal plugin={detailsPlugin} restoreFocus={detailsRestoreFocus} onClose={() => setDetailsPluginId(null)} />
                    </div>
                </div>
            </div>
        </main>
    );
}

function formatPluginDate(value?: string) {
    if (!value) return "未记录";
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? pluginDateFormatter.format(timestamp) : "未记录";
}

function toRegisteredPlugin(plugin: BackendPlugin): RegisteredPlugin {
    return {
        manifest: {
            ...plugin.manifest,
            permissions: Array.isArray(plugin.manifest?.permissions) ? plugin.manifest.permissions : [],
            contributes: plugin.manifest?.contributes || {},
        },
        source: plugin.source,
    };
}

function contributionKindsFor(manifest: PluginManifest): string[] {
    const contributions = manifest.contributes || {};
    const kinds: string[] = [];
    if (contributions.providers?.length) kinds.push("provider");
    if (contributions.workflows?.length) kinds.push("workflow");
    if (contributions.canvasNodes?.length) kinds.push("canvas-node");
    if (contributions.transforms?.length) kinds.push("transform");
    if (contributions.assetSources?.length) kinds.push("asset-source");
    if (contributions.aiCapabilities?.length) kinds.push("ai-capability");
    if (contributions.usageObservers?.length) kinds.push("usage-observer");
    if (contributions.agents?.length) kinds.push("agent");
    if (contributions.importExport?.length) kinds.push("import-export");
    return kinds;
}

function providerCapabilitiesFor(manifest: PluginManifest) {
    return [...new Set((manifest.contributes?.providers || []).flatMap((provider) => provider.capabilities || []))];
}

function capabilityLabel(value: string) {
    return ({ text: "文本", image: "图片", video: "视频", audio: "音频" } as Record<string, string>)[value] || value;
}

function eagleFolderOptions(folders: EagleFolder[]) {
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    const pathFor = (folder: EagleFolder) => {
        const path: string[] = [];
        const seen = new Set<string>();
        let current: EagleFolder | undefined = folder;
        while (current && !seen.has(current.id)) {
            seen.add(current.id);
            path.unshift(current.name);
            current = current.parentId ? byId.get(current.parentId) : undefined;
        }
        return path.join(" / ");
    };
    return folders.map((folder) => ({ value: folder.id, label: pathFor(folder) })).sort((left, right) => left.label.localeCompare(right.label, "zh-CN"));
}
