import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { Window } from "happy-dom";

import type { BackendPlugin } from "@/services/api/plugins";

const dom = new Window({ url: "https://plugins.example.com/plugins" });
for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    location: dom.location,
    localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement,
    HTMLAnchorElement: dom.HTMLAnchorElement,
    HTMLBodyElement: dom.HTMLBodyElement,
    HTMLHtmlElement: dom.HTMLHtmlElement,
    Element: dom.Element,
    Node: dom.Node,
    SVGElement: dom.SVGElement,
    ShadowRoot: dom.ShadowRoot,
    Event: dom.Event,
    MouseEvent: dom.MouseEvent,
    ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
    cancelAnimationFrame: (handle: number) => clearTimeout(handle),
    matchMedia: () => ({ matches: false, media: "", onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }),
    IS_REACT_ACT_ENVIRONMENT: true,
})) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const memoryStorage = new Map<string, string>();
const storage = {
    getItem: async (name: string) => memoryStorage.get(name) ?? null,
    setItem: async (name: string, value: string) => {
        memoryStorage.set(name, value);
    },
    removeItem: async (name: string) => {
        memoryStorage.delete(name);
    },
};
mock.module("@/lib/localforage-storage", () => ({
    localForageStorage: storage,
    localForageStorageForScope: () => storage,
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router");
const { App, ConfigProvider } = await import("antd");
const { EAGLE_DEFAULT_BASE_URL, EAGLE_PLUGIN_ID } = await import("@/lib/plugins/builtin/eagle");
const { apiClient } = await import("@/services/api/request");
const { useUserStore } = await import("@/stores/use-user-store");
const { usePluginStore } = await import("@/stores/use-plugin-store");
const { default: PluginsPage } = await import("@/pages/plugins");
const { default: EagleLibraryPage } = await import("@/pages/plugins/eagle");
const { AdminPluginDetailModal } = await import("@/pages/admin/plugins/plugin-detail-modal");

const customProtocolWithNullPermissions = {
    manifest: {
        apiVersion: "yingce.plugin/v2",
        id: "custom-sample-video",
        name: "自定义视频请求协议",
        version: "1.0.0",
        description: "未显式声明 permissions 的自定义协议包",
        permissions: null,
        trusted: false,
        contributes: {
            providers: [
                {
                    id: "custom-sample-video",
                    label: "自定义视频请求协议",
                    capabilities: ["video"],
                    scopes: ["admin.system-channel"],
                    create: { method: "POST", path: "/v1/videos" },
                    response: {},
                },
            ],
        },
    },
    source: "uploaded",
    fileName: "custom-sample-video.yingce-plugin",
    package: "yingce-plugin/v1",
    sha256: "abc123",
    installedAt: "2026-11-24T00:00:00Z",
    updatedAt: "2026-11-24T00:00:00Z",
    status: "enabled",
    management: {
        origin: "uploaded",
        kind: "protocol",
        activationScope: "system",
        configurationScope: "system",
    },
} as unknown as BackendPlugin;

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let request: ReturnType<typeof spyOn<typeof apiClient, "request">>;

beforeEach(() => {
    memoryStorage.clear();
    useUserStore.setState({ hydrated: true, user: { id: "admin-1", username: "admin", displayName: "Admin", role: "admin", status: "active" } });
    usePluginStore.setState({ installations: [], pluginStates: {}, runtimeStatuses: {} });
    request = spyOn(apiClient, "request").mockImplementation((async (config) => {
        if (config.url === "/plugins") {
            return { data: { code: 0, data: { plugins: [customProtocolWithNullPermissions], states: {} }, msg: "ok" }, status: 200, headers: {} };
        }
        throw new Error(`Unexpected request: ${config.method} ${config.url}`);
    }) as typeof apiClient.request);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
});

afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    request.mockRestore();
    useUserStore.setState({ hydrated: false, user: null });
});

afterAll(() => {
    dom.happyDOM.abort();
});

async function renderUserPlugins(activate?: () => Promise<boolean>, readFolders?: () => Promise<unknown>) {
    useUserStore.setState({ user: { id: "creator", username: "creator", displayName: "Creator", role: "user", status: "active" } });
    const state = { pluginId: EAGLE_PLUGIN_ID, platformAvailable: true, userEnabled: false, userConfigured: true, effectiveEnabled: false, canToggle: true, canConfigure: true };
    request.mockImplementation((async (config) => {
        if (config.url === "/plugins") return { data: { code: 0, data: { plugins: [customProtocolWithNullPermissions], states: { [EAGLE_PLUGIN_ID]: state } }, msg: "ok" }, status: 200, headers: {} };
        if (config.url === "/plugins/eagle/library" && readFolders) return { data: { code: 0, data: await readFolders(), msg: "ok" }, status: 200, headers: {} };
        if (config.url === `/plugins/${EAGLE_PLUGIN_ID}/activation` && activate) {
            const enabled = await activate();
            return { data: { code: 0, data: { state: { ...state, userEnabled: enabled, effectiveEnabled: enabled } }, msg: "ok" }, status: 200, headers: {} };
        }
        throw new Error(`Unexpected request: ${config.method} ${config.url}`);
    }) as typeof apiClient.request);
    await act(async () =>
        root.render(
            <MemoryRouter>
                <ConfigProvider theme={{ token: { motion: false } }}>
                    <App>
                        <PluginsPage />
                    </App>
                </ConfigProvider>
            </MemoryRouter>,
        ),
    );
    expect(host.textContent).not.toContain("自定义视频请求协议");
}

test("启用请求进行中防止重复提交，收到服务端确认后才更新开关", async () => {
    const gate = Promise.withResolvers<boolean>();
    const activate = mock(() => gate.promise);
    await renderUserPlugins(activate);
    const toggle = host.querySelector<HTMLButtonElement>('button.plugin-state-switch[aria-label*="Eagle"]')!;
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => toggle.click());
    const refresh = host.querySelector<HTMLButtonElement>(".plugins-toolbar-actions button")!;
    expect(refresh.disabled).toBe(true);
    await act(async () => gate.resolve(true));
    expect(activate).toHaveBeenCalledTimes(1);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.disabled).toBe(false);
    expect(refresh.disabled).toBe(false);
});

test("启用被拒绝后维持原设置并可重试", async () => {
    await renderUserPlugins(async () => {
        throw new Error("插件启用失败");
    });
    const toggle = host.querySelector<HTMLButtonElement>('button.plugin-state-switch[aria-label*="Eagle"]')!;
    await act(async () => toggle.click());
    expect(document.body.textContent).toContain("插件启用失败");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.disabled).toBe(false);
});

test("取消 Eagle 设置后重开使用已保存值，没有保存过时使用插件声明的默认地址", async () => {
    await renderUserPlugins();
    const settings = host.querySelector<HTMLButtonElement>(".plugin-settings-button")!;
    await act(async () => settings.click());
    await act(async () => document.querySelector<HTMLButtonElement>("#eagle-auto-upload-generated")!.click());
    expect(document.getElementById("eagle-auto-upload-generated")?.getAttribute("aria-checked")).toBe("true");
    await act(async () => document.querySelector<HTMLButtonElement>(".plugin-settings-modal .ant-modal-close")!.click());
    await act(async () => settings.click());
    expect(document.getElementById("eagle-auto-upload-generated")?.getAttribute("aria-checked")).toBe("false");
    expect(document.querySelector<HTMLInputElement>("#eagle-base-url")?.value).toBe(EAGLE_DEFAULT_BASE_URL);
});

test("旧的文件夹请求失败不影响重开的 Eagle 设置", async () => {
    const gate = Promise.withResolvers<unknown>();
    const readFolders = mock(() => gate.promise);
    await renderUserPlugins(undefined, readFolders);
    const settings = host.querySelector<HTMLButtonElement>(".plugin-settings-button")!;
    await act(async () => settings.click());
    const load = Array.from(document.querySelectorAll<HTMLButtonElement>(".plugin-settings-modal button")).find((button) => button.textContent?.includes("读取文件夹"))!;
    await act(async () => load.click());
    expect(readFolders).toHaveBeenCalledTimes(1);
    await act(async () => document.querySelector<HTMLButtonElement>(".plugin-settings-modal .ant-modal-close")!.click());
    await act(async () => settings.click());
    await act(async () => gate.reject(new Error("旧的文件夹请求失败")));
    expect(document.body.textContent).not.toContain("旧的文件夹请求失败");
});

async function renderEagle(total: number) {
    useUserStore.setState({ user: { id: "creator", username: "creator", displayName: "Creator", role: "user", status: "active" } });
    usePluginStore.setState({ hydrated: true, runtimeStatuses: { [EAGLE_PLUGIN_ID]: "enabled" } });
    const records = Array.from({ length: total }, (_, i) => ({ id: String(i + 1), name: "飞船" + (i + 1), extension: "png", size: 30, tags: [], folderIds: ["folder"] }));
    const offsets: number[] = [];
    let folderName = "角色";
    request.mockImplementation((async (config) => {
        if (config.url === "/plugins/eagle/library") return { data: { code: 0, data: { library: { folders: [{ id: "folder", name: folderName }] } }, msg: "ok" }, status: 200, headers: {} };
        if (config.url === "/plugins/eagle/items") {
            const { limit, offset } = config.params;
            offsets.push(offset);
            return { data: { code: 0, data: { items: records.slice(offset, offset + limit) }, msg: "ok" }, status: 200, headers: {} };
        }
        throw new Error("Unexpected request " + config.url);
    }) as typeof apiClient.request);
    await act(async () =>
        root.render(
            <MemoryRouter>
                <ConfigProvider theme={{ token: { motion: false } }}>
                    <App>
                        <EagleLibraryPage />
                    </App>
                </ConfigProvider>
            </MemoryRouter>,
        ),
    );
    const deadline = performance.now() + 2000;
    while (!host.textContent?.includes("飞船1") && performance.now() < deadline) {
        await act(async () => {
            await Bun.sleep(10);
        });
    }
    expect(host.textContent).toContain("飞船1");
    folderName = "场景";
    return offsets;
}

test("刷新 Eagle 文件夹可以看到外部改名", async () => {
    await renderEagle(1);
    expect(host.querySelector(".eagle-folder-sidebar")?.textContent).toContain("角色");
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="刷新 Eagle 文件夹"]')!.click());
    expect(host.querySelector(".eagle-folder-sidebar")?.textContent).toContain("场景");
    expect(host.querySelectorAll('button[aria-label*="加载更多"]')).toHaveLength(0);
});
test("Eagle 素材库超过 100 条时可以继续翻页查看最后一条", async () => {
    const offsets = await renderEagle(101);
    const more = host.querySelector<HTMLButtonElement>('button[aria-label="加载更多 Eagle 素材"]');
    expect(Boolean(more)).toBe(true);
    await act(async () => more!.click());
    expect(offsets).toEqual([0, 100]);
    expect(host.textContent).toContain("飞船101");
    expect(host.querySelectorAll('button[aria-label*="加载更多"]')).toHaveLength(0);
});

test("插件中心收到 permissions 为 null 的后端插件时正常渲染列表与详情文档", async () => {
    await act(async () =>
        root.render(
            <MemoryRouter>
                <App>
                    <PluginsPage />
                </App>
            </MemoryRouter>,
        ),
    );

    expect(host.textContent).toContain("自定义视频请求协议");
    expect(host.textContent).toContain("0 项能力");

    const openDetails = host.querySelector<HTMLButtonElement>('button[aria-label="查看自定义视频请求协议文档"]');
    expect(openDetails).not.toBeNull();
    await act(async () => openDetails!.click());
    expect(document.body.textContent).toContain("能力：未声明");
});

test("管理后台插件详情弹窗在 permissions 为 null 时显示未声明权限而不崩溃", async () => {
    await act(async () =>
        root.render(
            <App>
                <AdminPluginDetailModal plugin={customProtocolWithNullPermissions} typeLabel="自定义插件" onClose={() => {}} />
            </App>,
        ),
    );

    expect(document.body.textContent).toContain("自定义视频请求协议");
    expect(document.body.textContent).toContain("未声明权限");
});
