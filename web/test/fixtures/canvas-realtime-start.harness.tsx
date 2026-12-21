import { expect, test, mock } from "bun:test";
import { installAdminDom } from "../helpers/admin-dom";
import type { CanvasOperationsRequest } from "@/services/api/user-data";

const team = process.env.CANVAS_MOCK_TEAM === "1";
const prefix = team ? "/teams/studio" : "";
const route = prefix + "/canvas/board";
installAdminDom("https://canvas.example.test" + route);
Reflect.deleteProperty(window.Element.prototype, "animate");
const sockets: string[] = [];
let closed = 0;
class TestSocket {
    readyState = 1;
    constructor(url: string) {
        sockets.push(new URL(url).pathname);
    }
    close() {
        this.readyState = 3;
        closed++;
    }
    send() {}
}
Object.assign(globalThis, {
    WebSocket: TestSocket,
    Document: window.Document,
    NodeFilter: window.NodeFilter,
    DocumentFragment: window.DocumentFragment,
    CustomEvent: window.CustomEvent,
    HTMLCanvasElement: window.HTMLCanvasElement,
    Image: window.Image,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    scrollX: 0,
    scrollY: 0,
    fetch: async () => {
        throw new Error("Unexpected fetch");
    },
});
const disk = new Map<string, unknown>();
const storage = {
    config() {},
    createInstance() {
        return storage;
    },
    getItem: async (key: string) => disk.get(key) ?? null,
    setItem: async (key: string, value: unknown) => {
        disk.set(key, value);
        return value;
    },
    removeItem: async (key: string) => {
        disk.delete(key);
    },
    keys: async () => [...disk.keys()],
};
mock.module("localforage", () => ({ default: storage }));
mock.module("@/components/canvas/canvas-leafer-graphics-layer", () => ({ CanvasLeaferGraphicsLayer: () => null }));
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { App, ConfigProvider } = await import("antd");
const { MemoryRouter, Routes, Route } = await import("react-router");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { apiClient } = await import("@/services/api/request");
const { bindWorkspaceMembership, setActiveUserScope } = await import("@/lib/user-scope");
const { useCanvasStore, flushCanvasStorePersistence, canvasDraftNavigationState } = await import("@/stores/canvas/use-canvas-store");
const { initializeRemoteUserDataSession, prepareCanvasForCloudAction, resetRemoteUserDataSync } = await import("@/services/user-data-sync");
const { useUserStore } = await import("@/stores/use-user-store");
const { default: CanvasPage } = await import("@/pages/canvas/project");
test((team ? "团队" : "个人") + "画布等待首个云端版本再建立实时连接", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const started = Promise.withResolvers<void>();
    const accepted = Promise.withResolvers<void>();
    const apiPath = (team ? "/teams/studio/workspace" : "") + "/canvas-projects/board";
    const operations: CanvasOperationsRequest[] = [];
    let syncStatusCalls = 0;
    apiClient.defaults.adapter = async (config) => {
        let data: unknown;
        if (config.url === apiPath + "/operations" && config.method === "patch") {
            const operation: CanvasOperationsRequest = JSON.parse(config.data);
            operations.push(operation);
            started.resolve();
            await accepted.promise;
            data = { project: { id: "board", revision: 1 }, mutationId: operation.mutationId };
        } else if (config.url === apiPath + "/sync-status") {
            syncStatusCalls++;
            data = { revision: 1, leases: [], serverTime: new Date().toISOString() };
        } else if (config.url === apiPath) data = { project: { ...store.openProject(id)!, revision: 1 } };
        else if (config.url === prefix + "/wallet") data = { myAccount: { availableMicrocredits: 0 }, account: { userId: "collaborator", availableMicrocredits: 0 } };
        else if (config.url === prefix + "/consumption") data = { groups: [] };
        else if (config.url?.endsWith("/skills/added")) data = { skills: [] };
        else if (config.url?.endsWith("/tasks")) data = [];
        else if (config.url?.endsWith("/tasks/active-summary")) data = { tasks: [], total: 0 };
        else throw Error("未设置请求 " + config.url);
        return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, msg: "ok", data } };
    };
    setActiveUserScope("collaborator");
    if (team) bindWorkspaceMembership("member");
    useUserStore.setState({ hydrated: true, user: { id: "collaborator", username: "mock", displayName: "Mock", role: "user", status: "active" } });
    useCanvasStore.setState({ hydrated: true, projects: [], drafts: {} });
    await initializeRemoteUserDataSession("collaborator");
    const store = useCanvasStore.getState();
    const id = store.createDraftProject("合作画布", "board");
    try {
        await act(async () =>
            root.render(
                <ConfigProvider theme={{ token: { motion: false } }}>
                    <App>
                        <QueryClientProvider client={client}>
                            <MemoryRouter initialEntries={[{ pathname: route, state: canvasDraftNavigationState(id) }]}>
                                <Routes>
                                    <Route path={prefix + "/canvas/:id"} element={<CanvasPage />} />
                                </Routes>
                            </MemoryRouter>
                        </QueryClientProvider>
                    </App>
                </ConfigProvider>,
            ),
        );
        expect(sockets).toHaveLength(0);
        Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
        await act(async () => {
            store.materializeDraft(id);
            store.renameProject(id, "离线草稿");
            await flushCanvasStorePersistence();
        });
        expect(store.openProject(id)?.revision).toBe(0);
        expect(store.openProject(id)?.title).toBe("离线草稿");
        expect(sockets).toHaveLength(0);
        Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
        let save!: Promise<void>;
        await act(async () => {
            save = prepareCanvasForCloudAction(id);
            await Promise.race([started.promise, save]);
        });
        expect(operations[0]?.operations).toContainEqual(expect.objectContaining({ type: "create_canvas", id }));
        expect(syncStatusCalls).toBe(0);
        expect(sockets).toHaveLength(0);
        expect(host.querySelectorAll("[data-canvas-collaboration]")).toHaveLength(0);
        await act(async () => {
            accepted.resolve();
            await save;
        });
        expect(store.openProject(id)?.revision).toBe(1);
        expect(operations).toHaveLength(1);
        expect(host.querySelectorAll("[data-canvas-collaboration]")).toHaveLength(1);
        expect(sockets).toEqual(["/api" + apiPath + "/realtime"]);
    } finally {
        accepted.resolve();
        await act(async () => root.unmount());
        resetRemoteUserDataSync();
        client.clear();
        host.remove();
    }
    expect(closed).toBe(1);
});
