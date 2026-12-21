import { afterEach, expect, spyOn, test } from "bun:test";
import { installAdminDom } from "../helpers/admin-dom";

installAdminDom("https://admin.example.test/admin/settings");

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createMemoryRouter, RouterProvider } = await import("react-router");
const { App, ConfigProvider } = await import("antd");
const { apiClient } = await import("@/services/api/request");
const { default: Email } = await import("@/pages/admin/components/email-settings-panel");
const { default: Access } = await import("@/pages/admin/components/access-settings-panel");
const { default: Ark } = await import("@/pages/admin/settings/ark-private-assets-settings-page");

const host = document.createElement("div");
document.body.append(host);
let root: ReturnType<typeof createRoot>;
let router: ReturnType<typeof createMemoryRouter>;
let request: ReturnType<typeof spyOn<typeof apiClient, "request">>;

async function renderSetting(page: React.ReactElement, name: string, setting: object) {
    const path = "/admin/settings/" + name;
    const writes: unknown[] = [];
    request = spyOn(apiClient, "request").mockImplementation((async (config) => {
        let data;
        if (config.url === path) {
            if (config.method === "patch") writes.push(config.data);
            data = { setting: { ...setting, ...config.data } };
        } else if (config.url === "/admin/settings/registration") data = { setting: { enabled: false } };
        else if (config.url === "/admin/settings/wechat") data = { setting: { enabled: false, appId: "", redirectUrl: "", hasAppSecret: false } };
        else if (config.url === "/admin/settings/auth-policy" || config.url === "/auth/settings") data = { emailRegistration: false, smsRegistration: false, smsAndEmailRegistration: false };
        else throw new Error("Unexpected request " + config.url);
        return { data: { code: 0, data, msg: "ok" }, status: 200, headers: {} };
    }) as typeof apiClient.request);
    root = createRoot(host);
    router = createMemoryRouter([{ path: "*", element: page }], { initialEntries: [path + "?tab=settings"] });
    await act(async () =>
        root.render(
            <ConfigProvider theme={{ token: { motion: false } }}>
                <App>
                    <RouterProvider router={router} />
                </App>
            </ConfigProvider>,
        ),
    );
    return writes;
}

afterEach(async () => {
    await act(async () => root.unmount());
    router.dispose();
    request.mockRestore();
});

async function clickButton(label: string) {
    const target = Array.from(host.querySelectorAll("button")).find((node) => !node.disabled && (node.getAttribute("aria-label") === label || node.textContent?.replace(/\s/g, "") === label));
    if (!target) throw new Error("Missing enabled button " + label);
    await act(async () => target.click());
}

test("关闭账户邮件保留 SMTP 连接、发件身份和白名单", async () => {
    const smtp = { host: "mail.example.test", port: 465, username: "sender", encryption: "tls", fromEmail: "sender@example.test", fromName: "测试发件人", registrationAllowedDomains: ["example.test"] };
    const writes = await renderSetting(<Email />, "email", { ...smtp, enabled: true, hasPassword: true, fromNameInherited: false });
    await clickButton("发送账户安全邮件");
    await clickButton("保存设置");
    expect(writes).toEqual([{ ...smtp, enabled: false, password: "" }]);
});

test("关闭 Linux.do 入口保留授权地址、客户端、范围和字段映射", async () => {
    const oauth = {
        clientId: "site",
        authorizationUrl: "https://example.test/authorize",
        tokenUrl: "https://example.test/exchange",
        userInfoUrl: "https://example.test/profile",
        redirectUrl: "https://example.test/return",
        scopes: ["profile"],
        clientAuthMethod: "client_secret_basic",
        subjectField: "uid",
        usernameField: "handle",
        displayNameField: "alias",
        emailField: "mail",
        avatarField: "photo",
    };
    const writes = await renderSetting(<Access />, "linuxdo", { ...oauth, enabled: true, hasClientSecret: true });
    await clickButton("在登录与注册页显示 Linux.do");
    await clickButton("保存并关闭");
    expect(writes).toEqual([{ ...oauth, enabled: false, clientSecret: "" }]);
});

test("未开通方舟同步时修改项目，保留隐藏的限额、审核和价格", async () => {
    const ark = {
        enabled: false,
        realEnabled: false,
        virtualEnabled: false,
        realGroupLimit: 11,
        virtualGroupLimit: 13,
        realAuthorizationDays: 39,
        realReviewRequired: true,
        virtualReviewRequired: true,
        billingEnabled: false,
        realGroupPriceMicrocredits: 8901234,
        virtualGroupPriceMicrocredits: 2250000,
        callbackBaseUrl: "",
        site: "volcengine",
        region: "",
        projectName: "",
        accessKeyId: "",
    };
    const writes = await renderSetting(<Ark />, "ark-private-assets", { ...ark, hasAccessKeySecret: false });
    const input = host.querySelector<HTMLInputElement>("#projectName")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
        setValue.call(input, "qa-project");
        input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await clickButton("保存修改");
    expect(writes).toEqual([{ ...ark, projectName: "qa-project", accessKeySecret: "" }]);
});
