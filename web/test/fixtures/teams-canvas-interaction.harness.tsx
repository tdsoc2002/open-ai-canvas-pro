import { afterAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { TeamInvitation, TeamLedgerEntry, TeamMember, TeamSummary, TeamWallet } from "@/services/api/teams";

const dom = new Window({ url: "http://localhost/teams/team-a/canvas/canvas-a" });
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
    HTMLTextAreaElement: dom.HTMLTextAreaElement,
    Document: dom.Document,
    DocumentFragment: dom.DocumentFragment,
    Event: dom.Event,
    MouseEvent: dom.MouseEvent,
    KeyboardEvent: dom.KeyboardEvent,
    Element: dom.Element,
    Node: dom.Node,
    ShadowRoot: dom.ShadowRoot,
    SVGElement: dom.SVGElement,
    ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
})) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { App } = await import("antd");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router");
const { apiClient } = await import("@/services/api/request");
const { AssetsBatchBar } = await import("@/pages/assets/asset-library-panels");
const { TeamMembersPane } = await import("@/pages/teams/members");
const { TeamWalletPane } = await import("@/pages/teams/wallet");
const { default: TeamConsumptionPage } = await import("@/pages/teams/consumption");
const { teamKeys } = await import("@/lib/team-query-keys");
const { PersonalSpaceCreditOverview, TeamSpaceDirectoryHost, openSpaceDirectory } = await import("@/components/layout/team-space-directory");
const { useUserStore, defaultFeatureAvailability } = await import("@/stores/use-user-store");
const originalAdapter = apiClient.defaults.adapter;
afterAll(() => {
    apiClient.defaults.adapter = originalAdapter;
    dom.happyDOM.abort();
    for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
    }
});

test("personal overview distinguishes assigned and pooled funds, filters same-name groups and switches by ID", async () => {
    const original = useUserStore.getState();
    const user = { id: "viewer", username: "viewer", displayName: "成员", role: "user" as const, status: "active" as const };
    useUserStore.setState({ user, features: defaultFeatureAvailability });
    const requests: string[] = [];
    apiClient.defaults.adapter = async (config) => {
        requests.push(config.url!);
        const spaces = [
            { teamId: "a", name: "星河" },
            { teamId: "b", name: "南岸" },
            { teamId: "ag", name: "剪辑组", parentId: "a", parentName: "星河" },
            { teamId: "bg", name: "剪辑组", parentId: "b", parentName: "南岸" },
        ].map((space) => ({ ...space, role: "member", availableMicrocredits: space.teamId === "ag" ? 300_000_000 : 0, reservedMicrocredits: 20_000_000, poolAvailableMicrocredits: 70_000_000 }));
        return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data: { personal: { availableMicrocredits: 0, reservedMicrocredits: 80_000_000 }, spaces } } };
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Home() {
        const enabled = useUserStore((state) => state.features.teamsEnabled);
        return (
            <>
                <PersonalSpaceCreditOverview />
                {enabled && <TeamSpaceDirectoryHost userId={user.id} />}
            </>
        );
    }
    const router = createMemoryRouter([
        { path: "/", element: <Home /> },
        { path: "/teams/:id", element: <div>当前小组</div> },
    ]);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const settle = () =>
        act(async () => {
            await Bun.sleep(35);
        });
    try {
        await act(async () =>
            root.render(
                <QueryClientProvider client={client}>
                    <App>
                        <RouterProvider router={router} />
                    </App>
                </QueryClientProvider>,
            ),
        );
        expect(requests).toEqual([]);
        expect(host.querySelector("section")).toBeNull();
        await act(async () => useUserStore.getState().setFeatures({ ...defaultFeatureAvailability, teamsEnabled: true }));
        await settle();
        const rows = host.querySelectorAll("li button");
        expect(rows).toHaveLength(5);
        expect(rows[0]?.textContent).toContain("0.00 积分");
        expect(rows[2]?.textContent).toContain("星河 · 小组 · 成员300.00 积分公共待分配 70.00");
        await act(async () => {
            openSpaceDirectory();
        });
        await settle();
        const dialog = document.querySelector('[role="dialog"]')!;
        expect(dialog.querySelector('[aria-current="location"]')?.textContent).toContain("个人空间");
        const search = dialog.querySelector<HTMLInputElement>('input[aria-label="搜索空间"]')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(search, "星河");
            search.dispatchEvent(new dom.Event("input", { bubbles: true }));
        });
        const filtered = dialog.querySelectorAll<HTMLButtonElement>("li button");
        expect(filtered).toHaveLength(2);
        expect(filtered[1]?.textContent).toContain("剪辑组");
        await act(async () => filtered[1]!.click());
        expect(router.state.location.pathname).toBe("/teams/ag");
        expect(new Set(requests)).toEqual(new Set(["/teams/credit-overview"]));
    } finally {
        await act(async () => root.unmount());
        router.dispose();
        client.clear();
        host.remove();
        useUserStore.setState(original);
    }
});

test("the actual personal asset batch toolbar exposes sharing for all selected items and disables it when busy", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    let clicked = 0;
    const render = (busy: boolean) => (
        <AssetsBatchBar
            count={43}
            allSelected={false}
            busy={busy}
            onSelectAll={() => {}}
            onClear={() => {}}
            onExport={() => {}}
            onDelete={() => {}}
            onShareTeam={() => {
                clicked++;
            }}
        />
    );
    try {
        await act(async () => root.render(render(false)));
        expect(host.textContent).toContain("43");
        let button = Array.from(host.querySelectorAll("button")).find((item) => item.textContent === "共享到公司或小组");
        expect(button).toBeDefined();
        await act(async () => button!.click());
        expect(clicked).toBe(1);
        await act(async () => root.render(render(true)));
        button = Array.from(host.querySelectorAll("button")).find((item) => item.textContent === "共享到公司或小组");
        expect(button?.disabled).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

test("team owners can switch lists without sharing or resetting the current page", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    const team: TeamSummary = { createdBy: "owner", canCreateTeam: false, id: "team-a", name: "星河", role: "owner", ownerUserId: "owner", membershipId: "member-1" };
    const prefix = teamKeys.space(useUserStore.getState().user?.id || "", team.id);
    client.setQueryData([...prefix, "groups"], []);
    client.setQueryData<TeamMember[]>(
        [...prefix, "members", team.role],
        Array.from({ length: 11 }, (_, index) => ({
            id: `member-${index + 1}`,
            userId: `user-${index + 1}`,
            teamId: team.id,
            username: `user-${index + 1}`,
            displayName: `成员 ${index + 1}`,
            canCreateTeam: false,
            role: index === 0 ? "owner" : "member",
        })),
    );
    client.setQueryData<TeamInvitation[]>(
        [...prefix, "invitations"],
        Array.from({ length: 11 }, (_, index) => ({
            id: `invite-${index + 1}`,
            teamId: team.id,
            teamName: team.name,
            inviterName: "成员 1",
            inviteeUserId: `invitee-${index + 1}`,
            inviteeName: `受邀人 ${index + 1}`,
            status: "pending",
            createdAt: "2026-11-24T00:00:00Z",
            expiresAt: "2026-12-01T00:00:00Z",
        })),
    );
    const router = createMemoryRouter([{ path: "/", element: <Outlet context={team} />, children: [{ index: true, element: <TeamMembersPane /> }] }]);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const activePanel = () => host.querySelector('[role="tabpanel"][aria-hidden="false"]')!;
    const rows = () => activePanel().querySelectorAll("tbody tr[data-row-key]");
    const goToSecondPage = () => act(async () => activePanel().querySelector<HTMLElement>('li[title="2"]')!.click());
    try {
        await act(async () =>
            root.render(
                <QueryClientProvider client={client}>
                    <App>
                        <RouterProvider router={router} />
                    </App>
                </QueryClientProvider>,
            ),
        );
        const [membersTab, invitationsTab] = host.querySelectorAll<HTMLElement>('[role="tab"]');
        expect(membersTab?.getAttribute("aria-selected")).toBe("true");
        expect(rows()).toHaveLength(10);
        await goToSecondPage();
        expect(rows()[0]?.textContent).toContain("成员 11");

        await act(async () => invitationsTab!.click());
        expect(rows()).toHaveLength(10);
        expect(rows()[0]?.textContent).toContain("受邀人 1");
        await goToSecondPage();
        expect(rows()[0]?.textContent).toContain("受邀人 11");

        await act(async () => membersTab!.click());
        expect(rows()[0]?.textContent).toContain("成员 11");
        await act(async () => invitationsTab!.click());
        expect(rows()[0]?.textContent).toContain("受邀人 11");
    } finally {
        await act(async () => root.unmount());
        router.dispose();
        client.clear();
        host.remove();
    }
});

test("team costs keep the same month, person, canvas and shot when drilling and exporting", async () => {
    const team: TeamSummary = { createdBy: "owner", canCreateTeam: false, id: "team-a", name: "星河", role: "owner", ownerUserId: "owner", membershipId: "membership" };
    const original = useUserStore.getState();
    useUserStore.setState({ user: { id: "owner", username: "owner", displayName: "团队负责人", role: "user", status: "active" } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter([{ path: "/", element: <Outlet context={team} />, children: [{ index: true, element: <TeamConsumptionPage /> }] }], { initialEntries: ["/?from=2026-12-01&to=2026-12-31&timeBasis=created&view=members"] });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const settle = () =>
        act(async () => {
            await Bun.sleep(40);
        });
    const click = async (label: string) => {
        const button = [...host.querySelectorAll("button")].find((b) => b.textContent?.replace(/\s/g, "") === label);
        expect(button?.disabled).toBe(false);
        await act(async () => button!.click());
        await settle();
    };
    let download = "";
    const originalClick = dom.HTMLAnchorElement.prototype.click;
    dom.HTMLAnchorElement.prototype.click = function () {
        download = this.download;
    };
    let query = new URLSearchParams();
    let path = "";
    apiClient.defaults.adapter = async (config) => {
        path = config.url!;
        query = new URLSearchParams(config.params);
        if (config.responseType === "blob") return { config, headers: {}, status: 200, statusText: "OK", data: new Blob(["test"], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }) };
        const summary = { orders: 1, charged: 640001, released: 359999, reserved: 1000000, held: 0, draws: 1, imageDraws: 1, videoDraws: 0, settledDraws: 1, images: 640001, videos: 0, texts: 0, audios: 0, refunds: 0, pending: 0 };
        if (query.get("canvasId") === "new-project") {
            const zero = Object.fromEntries(Object.keys(summary).map((key) => [key, 0]));
            return { config, headers: {}, status: 200, statusText: "OK", data: { code: 0, data: { summary: zero, groups: [], orders: [] } } };
        }
        const person = { userId: "member-a", member: "林一" };
        const canvas = { canvas: "预告片", canvasId: "project-a", teamId: team.id, teamName: team.name };
        const shot = { shotId: "code:S01", shot: "S01" };
        const view = query.get("view");
        const groups = view === "orders" ? [] : [{ ...summary, ...(view === "members" ? person : canvas), ...(view === "shots" ? shot : {}) }];
        const orders =
            view !== "orders"
                ? []
                : [{ ...summary, ...person, ...canvas, ...shot, canvasAvailable: true, id: "order-a", nodeId: "output-a", createdAt: "2026-12-31T15:59:00Z", settledAt: "2026-12-31T16:00:00Z", status: "settled", capability: "image", model: "测试模型" }];
        return { config, headers: {}, status: 200, statusText: "OK", data: { code: 0, data: { summary, groups, orders } } };
    };
    try {
        await act(async () =>
            root.render(
                <QueryClientProvider client={client}>
                    <App>
                        <RouterProvider router={router} />
                    </App>
                </QueryClientProvider>,
            ),
        );
        await settle();
        expect(host.textContent).toContain("林一");
        await click("画布");
        expect(query.get("userId")).toBe("member-a");
        expect(host.textContent).toContain("预告片");
        await click("镜头");
        expect(query.get("canvasId")).toBe("project-a");
        expect(host.textContent).toContain("0.640001");
        await click("订单");
        expect(query.get("shotId")).toBe("code:S01");
        expect(host.querySelector('a[href*="costNode"]')?.getAttribute("href")).toBe("/teams/team-a/canvas/project-a?costNode=output-a");
        await click("导出Excel账单");
        expect(path).toBe("/teams/team-a/consumption/export.xlsx");
        expect(Object.fromEntries(query)).toEqual({ from: "2026-12-01", to: "2026-12-31", timeBasis: "created", userId: "member-a", canvasId: "project-a", shotId: "code:S01" });
        expect(download).toContain("预告片-S01-林一-项目账单-下单日-2026-12-01至2026-12-31.xlsx");
        await click("清除分组筛选");
        expect(query.has("shotId")).toBe(false);
        expect(query.get("timeBasis")).toBe("created");
        await act(async () => {
            await router.navigate("/?period=all&canvasId=new-project");
        });
        await settle();
        expect(host.textContent).toContain("当前范围内没有生成订单");
        await click("下载镜头预算模板");
        expect(Object.fromEntries(query)).toEqual({ canvasId: "new-project" });
        expect(download).toContain("镜头预算模板");
    } finally {
        dom.HTMLAnchorElement.prototype.click = originalClick;
        await act(async () => root.unmount());
        router.dispose();
        client.clear();
        host.remove();
        useUserStore.setState(original, true);
        apiClient.defaults.adapter = originalAdapter;
    }
});

test("team wallet keeps member pagination independent from the server ledger page", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    const team: TeamSummary = { createdBy: "owner", canCreateTeam: false, id: "team-a", name: "星河", role: "owner", ownerUserId: "owner", membershipId: "owner-membership" };
    const prefix = teamKeys.space(useUserStore.getState().user?.id || "", team.id);
    const account = { id: "owner-account", kind: "member", availableMicrocredits: 0, reservedMicrocredits: 0, version: 1 };
    client.setQueryData<TeamWallet>([...prefix, "wallet", team.role], {
        myAccount: account,
        poolAvailableMicrocredits: 0,
        members: Array.from({ length: 11 }, (_, index) => ({ membershipId: `membership-${index + 1}`, userId: `user-${index + 1}`, account })),
    });
    client.setQueryData<TeamMember[]>([...prefix, "members", team.role], []);
    const ledgerEntry: TeamLedgerEntry = {
        id: "ledger-first",
        type: "reserve",
        userId: "owner",
        accountId: account.id,
        amountMicrocredits: 0,
        availableDeltaMicrocredits: 0,
        reservedDeltaMicrocredits: 0,
        availableAfterMicrocredits: 0,
        reservedAfterMicrocredits: 0,
        createdAt: "2026-11-24T00:00:00Z",
    };
    client.setQueryData([...prefix, "ledger", team.role, 1], { entries: Array.from({ length: 20 }, (_, index) => ({ ...ledgerEntry, id: `ledger-${index + 1}` })), total: 21, page: 1, limit: 20 });
    client.setQueryData([...prefix, "ledger", team.role, 2], { entries: [{ ...ledgerEntry, id: "ledger-21", type: "refund" }], total: 21, page: 2, limit: 20 });
    const router = createMemoryRouter([{ path: "/", element: <Outlet context={team} />, children: [{ index: true, element: <TeamWalletPane /> }] }]);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const activePanel = () => host.querySelector('[role="tabpanel"][aria-hidden="false"]')!;
    const rows = () => activePanel().querySelectorAll("tbody tr[data-row-key]");
    const goToSecondPage = () => act(async () => activePanel().querySelector<HTMLElement>('li[title="2"]')!.click());
    try {
        await act(async () =>
            root.render(
                <QueryClientProvider client={client}>
                    <App>
                        <RouterProvider router={router} />
                    </App>
                </QueryClientProvider>,
            ),
        );
        const [membersTab, ledgerTab] = host.querySelectorAll<HTMLElement>('[role="tab"]');
        expect(membersTab?.getAttribute("aria-selected")).toBe("true");
        expect(rows()).toHaveLength(10);
        await goToSecondPage();
        expect(rows()[0]?.textContent).toContain("user-11");

        await act(async () => ledgerTab!.click());
        expect(rows()).toHaveLength(20);
        await goToSecondPage();
        expect(rows()[0]?.textContent).toContain("任务退回");

        await act(async () => membersTab!.click());
        expect(rows()[0]?.textContent).toContain("user-11");
        await act(async () => ledgerTab!.click());
        expect(rows()[0]?.textContent).toContain("任务退回");
    } finally {
        await act(async () => root.unmount());
        router.dispose();
        client.clear();
        host.remove();
    }
});
