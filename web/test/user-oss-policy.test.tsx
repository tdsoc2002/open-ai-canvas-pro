import { afterAll, afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";

const dom = new Window({ url: "https://site.example.com/settings" });
const globals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    location: dom.location,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    Event: dom.Event,
    CustomEvent: dom.CustomEvent,
    SVGElement: dom.SVGElement,
    ShadowRoot: dom.ShadowRoot,
    ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
})) {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { App } = await import("antd");
const { apiClient } = await import("../src/services/api/request");
const { useUserStore } = await import("../src/stores/use-user-store");
const { default: SettingsPage } = await import("../src/pages/settings");
const { MemoryRouter } = await import("react-router");
const { notifyManager, QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const originalAdapter = apiClient.defaults.adapter;
const originalUser = useUserStore.getState().user;
const originalFeatures = useUserStore.getState().features;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot> | undefined;

afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
    host?.remove();
    apiClient.defaults.adapter = originalAdapter;
    useUserStore.setState({ user: originalUser, features: originalFeatures });
});
afterAll(() => {
    dom.happyDOM.abort();
    for (const [key, value] of globals) {
        if (value) Object.defineProperty(globalThis, key, value);
        else Reflect.deleteProperty(globalThis, key);
    }
});

test("a legacy personal-storage link opens settings without loading a personal configuration", async () => {
    const requests: string[] = [];
    apiClient.defaults.adapter = async (config) => {
        requests.push(config.url ?? "");
        const data = { enabled: false, source: "system", channels: [], settings: { consumptionReportEnabled: false }, user: useUserStore.getState().user };
        return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data } };
    };
    useUserStore.setState({ user: { id: "storage-user", username: "storage-user", displayName: "Storage user", role: "user", status: "active" } });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    await act(async () =>
        root!.render(
            <App>
                <MemoryRouter initialEntries={["/settings?section=storage"]}>
                    <QueryClientProvider client={client}>
                        <SettingsPage />
                    </QueryClientProvider>
                </MemoryRouter>
            </App>,
        ),
    );
    // 等待已排队的查询通知，避免恢复全局 window 后仍有 React 更新。
    await act(async () => {
        await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
    const nav = host.querySelector("nav[aria-label='配置分类']");
    expect(nav?.querySelector("[aria-current='page']")?.textContent).toContain("个人信息");
    expect(nav?.textContent).not.toContain("我的对象存储");
    expect(requests.some((url) => url.startsWith("/settings/oss"))).toBe(false);
});
