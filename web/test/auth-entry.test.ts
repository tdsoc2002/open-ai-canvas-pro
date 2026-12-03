import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { authDialogLanding, authPageURL, safeAuthNext } from "../src/lib/auth-entry";

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

describe("登录入口打开方式", () => {
    test("弹窗入口链接只携带站内 next，回首页时省略", () => {
        expect(authPageURL("login", "/")).toBe("/login");
        expect(authPageURL("login", null)).toBe("/login");
        expect(authPageURL("register", "/canvas/abc?tab=1")).toBe("/register?next=%2Fcanvas%2Fabc%3Ftab%3D1");
        expect(authPageURL("recovery", "/settings")).toBe("/forgot-password?next=%2Fsettings");
        // 外站和协议相对地址不能成为登录后的跳转目标。
        expect(authPageURL("login", "https://evil.example")).toBe("/login");
        expect(authPageURL("login", "//evil.example")).toBe("/login");
        expect(safeAuthNext("/projects")).toBe("/projects");
        expect(safeAuthNext("projects")).toBe("/");
    });

    test("直达 /login 时弹窗叠在可公开访问的页面上，受保护页面先回首页", () => {
        expect(authDialogLanding("/create")).toBe("/create");
        expect(authDialogLanding("/share/canvas/token?x=1")).toBe("/share/canvas/token?x=1");
        expect(authDialogLanding("/canvas/abc")).toBe("/");
        expect(authDialogLanding("//evil.example")).toBe("/");
    });

    test("站内入口统一经由登录入口分发，不再硬编码 /login", () => {
        const requireAuth = source("components/auth/require-auth.tsx");
        expect(requireAuth).toContain('authPageURL("login", location.pathname + location.search + location.hash)');
        for (const file of [
            "components/layout/workspace-account-menu.tsx",
            "components/layout/workspace-sidebar-nav.tsx",
            "components/layout/workspace-sidebar-footer.tsx",
            "pages/canvas/shared.tsx",
            "hooks/use-workspace-logout.ts",
            "pages/settings/profile-pane.tsx",
        ]) {
            expect(source(file), file).not.toMatch(/["`]\/login/);
        }
        expect(source("pages/create/index.tsx")).toContain("openAuth()");
        expect(source("application.tsx")).not.toContain("AuthDialogHost");
        expect(source("components/auth/auth-dialog.tsx")).toContain("useNavigate()");
    });

    test("全局登录弹窗挂在根路由内，表单可以读取路由上下文", () => {
        const router = source("router.tsx");
        expect(router).toContain("<Outlet />");
        expect(router).toContain("<AuthDialogHost />");
        expect(router).toMatch(/createBrowserRouter\(\[\s*\{\s*element: <RootLayout \/>,\s*children: routes\b/);
    });

    test("后台登录与注册页保留原有注册策略和微信设置", () => {
        const panel = source("pages/admin/components/access-settings-panel.tsx");
        expect(panel).toContain("<WechatSettingsSection");
        expect(panel).not.toContain("登录与注册的打开方式");
        expect(source("services/api/wallet.ts")).not.toContain("loginMode");
        expect(source("services/api/auth.ts")).not.toContain("loginMode");
    });

    test("认证直达链接通过站内弹窗处理推广码、回跳错误和微信补全", () => {
        const router = source("router.tsx");
        for (const [path, view] of [
            ["/login", "login"],
            ["/register", "register"],
            ["/forgot-password", "recovery"],
        ] as const) {
            expect(router).toContain(`{ path: "${path}", element: <AuthDialogRoute view="${view}" /> }`);
        }
        const route = source("pages/auth/auth-dialog-route.tsx");
        expect(route).toContain("rememberReferralCode(referralCode)");
        expect(route).toContain("message.error(oauthError)");
        expect(route).toContain("authDialogLanding(next)");
        expect(route).not.toContain("useAuthSettings");
        expect(route).toContain("state: { wechatRegistrationNext: next }");
        const host = source("components/auth/auth-dialog-host.tsx");
        expect(host).toContain('openDialog("wechat-registration", wechatRegistrationNext)');
    });
});
