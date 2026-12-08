import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import "@/i18n";
import "@/themes/joysee-minimal";
import { WorkspaceSidebarNav } from "@/components/layout/workspace-sidebar-nav";
import { WorkspaceTopBar } from "@/components/layout/workspace-top-bar";
import type { WorkspaceNavFeatures } from "@/services/api/auth";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useUserStore } from "@/stores/use-user-store";
import { JOYSEE_MINIMAL_SKIN } from "@/themes/joysee-minimal/skin";

function renderNavigation(path: string, collapsed: boolean, generationEnabled: boolean, joysee = true, signedIn = false, publicFeatures?: WorkspaceNavFeatures) {
    const initialState = useUserStore.getInitialState();
    const { features, hydrated, user } = initialState;
    const initialAppearance = useAppearanceStore.getInitialState();
    const { appearance } = initialAppearance;
    initialState.features = { ...features, imageWorkbenchEnabled: generationEnabled, videoWorkbenchEnabled: generationEnabled, pluginCenterEnabled: true, teamsEnabled: false };
    initialState.hydrated = true;
    initialState.user = signedIn ? { id: "sidebar-user", username: "sidebar-user", displayName: "侧栏用户", role: "user", status: "active" } : null;
    if (joysee) initialAppearance.appearance = { ...appearance, skinId: JOYSEE_MINIMAL_SKIN.id, activeSkin: JOYSEE_MINIMAL_SKIN };
    const dom = new Window({ url: "https://site.example.com/" });
    const globals = new Map<string, PropertyDescriptor | undefined>();
    for (const [name, value] of Object.entries({
        window: dom,
        document: dom.document,
        Element: dom.Element,
        HTMLElement: dom.HTMLElement,
        Node: dom.Node,
        getComputedStyle: dom.getComputedStyle.bind(dom),
    })) {
        globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        Object.defineProperty(globalThis, name, { configurable: true, value });
    }
    const queryClient = new QueryClient();
    if (publicFeatures) queryClient.setQueryData(["public-workspace-features"], publicFeatures);
    try {
        const { document } = dom;
        document.body.innerHTML = renderToStaticMarkup(
            <QueryClientProvider client={queryClient}>
                <MemoryRouter initialEntries={[path]}>
                    <WorkspaceTopBar sidebarOpen={!collapsed} onNavigate={() => {}} onToggleSidebar={() => {}} />
                    <aside id="workspace-sidebar">
                        <WorkspaceSidebarNav collapsed={collapsed} onNavigate={() => {}} onOpenSearch={() => {}} />
                    </aside>
                </MemoryRouter>
            </QueryClientProvider>,
        );
        return document;
    } finally {
        initialState.features = features;
        initialState.hydrated = hydrated;
        initialState.user = user;
        initialAppearance.appearance = appearance;
        queryClient.clear();
        for (const [name, descriptor] of globals) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else Reflect.deleteProperty(globalThis, name);
        }
    }
}

test("乐见侧栏按默认分组和入口顺序展示，保留当前页标记", () => {
    const document = renderNavigation("/toolbox/video", false, true, true, true);
    const groups = [...document.querySelectorAll(".app-workspace-nav-group")];
    expect(groups.map((group) => group.getAttribute("data-nav-group-heading"))).toEqual(["创作", "生成"]);
    const links = groups.map((group) => [...group.querySelectorAll("a[data-nav-id]")].map((item) => [item.textContent, item.getAttribute("href")]));
    expect(links).toEqual([
        [
            ["创作", "/"],
            ["画布", "/canvas"],
            ["短剧", "/projects"],
            ["资产库", "/assets"],
            ["生成记录", "/tasks"],
        ],
        [
            ["图片生成", "/toolbox/image"],
            ["视频生成", "/toolbox/video"],
        ],
    ]);
    expect(document.querySelector('#workspace-sidebar [aria-current="page"]')?.getAttribute("href")).toBe("/toolbox/video");
});

test("展开侧栏时分组标题不是按钮，收起按钮位于全局顶栏", () => {
    const document = renderNavigation("/", false, true);
    const groups = [...document.querySelectorAll(".app-workspace-nav-group")];
    expect(groups.map((group) => group.querySelector("h2")?.textContent)).toEqual(["创作", "生成"]);
    expect(document.querySelector("#workspace-sidebar button[aria-expanded]")).toBeNull();
    expect(document.querySelector('.app-workspace-topbar button[aria-controls="workspace-sidebar"]')?.getAttribute("aria-expanded")).toBe("true");
});

test("禁用图片与视频生成时仍显示生成记录，客态收起后可展开及访问完整名称", () => {
    const document = renderNavigation("/", true, false);
    expect(document.querySelectorAll(".app-workspace-nav-group")).toHaveLength(1);
    expect(document.querySelector('[data-nav-id="plugins"]')).toBeNull();
    expect(document.querySelector('[data-nav-id="toolbox-image"]')).toBeNull();
    expect(document.querySelector('[data-nav-group-heading="创作"] [data-nav-id="tasks"]')?.getAttribute("href")).toBe("/tasks");
    expect(document.querySelector('[data-nav-id="canvas"]')?.getAttribute("aria-label")).toBe("画布");
    expect(document.querySelector(".app-workspace-nav-group h2")).toBeNull();
    expect(document.querySelector('.app-workspace-topbar button[aria-controls="workspace-sidebar"]')?.getAttribute("aria-expanded")).toBe("false");
});

test("游客侧栏在展开和收起时都不显示底部账户入口", () => {
    for (const collapsed of [false, true]) {
        const document = renderNavigation("/", collapsed, false);
        expect(document.querySelectorAll(".app-workspace-sidebar-footer")).toHaveLength(0);
        expect(document.querySelector('[data-nav-id="skills"]')).toBeNull();
    }
});

test.each([
    [true, false],
    [false, true],
])("游客侧栏独立应用灵感库 %s 和技能库 %s 开关", (inspirationLibraryNavVisible, skillLibraryNavVisible) => {
    const document = renderNavigation("/", false, false, true, false, {
        shortDramaEnabled: false,
        taskCenterEnabled: false,
        teamsEnabled: true,
        imageWorkbenchEnabled: true,
        videoWorkbenchEnabled: true,
        ecommerceEnabled: true,
        inspirationLibraryNavVisible,
        skillLibraryNavVisible,
    });
    for (const [id, href] of [
        ["toolbox-image", "/toolbox/image"],
        ["toolbox-video", "/toolbox/video"],
    ]) {
        expect(document.querySelector(`[data-nav-id="${id}"]`)?.getAttribute("href")).toBe(href);
    }
    expect(document.querySelector('[data-nav-id="projects"]')).toBeNull();
    expect(document.querySelector('[data-nav-id="tasks"]')).toBeNull();
    expect(document.querySelector('[data-nav-id="teams"]')).toBeNull();
    expect(document.querySelector('[data-nav-id="ecommerce"]')).toBeNull();
    const resources = document.querySelector('[data-nav-group-heading="资源"]');
    expect(resources?.querySelector('a[data-nav-id="inspirations"]')?.getAttribute("href")).toBe(inspirationLibraryNavVisible ? "/inspirations" : undefined);
    expect(resources?.querySelector('a[data-nav-id="skills"]')?.getAttribute("href")).toBe(skillLibraryNavVisible ? "/skills" : undefined);
});
