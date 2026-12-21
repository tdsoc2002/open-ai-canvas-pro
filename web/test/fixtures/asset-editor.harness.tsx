import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { installAdminDom } from "../helpers/admin-dom";
import type { NewAsset, TextAsset } from "@/stores/use-asset-store";

installAdminDom("https://assets.example.test/assets");
Object.assign(globalThis, { innerWidth: window.innerWidth, innerHeight: window.innerHeight, scrollX: window.scrollX, scrollY: window.scrollY });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { App, ConfigProvider } = await import("antd");
const { MemoryRouter } = await import("react-router");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { useUserStore } = await import("@/stores/use-user-store");
const assets = await import("@/stores/use-asset-store");
const files = await import("@/services/file-storage");
const images = await import("@/lib/image-utils");
const transfers = await import("@/pages/assets/asset-transfer");
const sync = await import("@/services/user-data-sync");
const { apiClient } = await import("@/services/api/request");
const { translate } = await import("@/i18n");
const { default: AssetsPage } = await import("@/pages/assets");

const folder = { id: "folder-1", name: "常用分镜" };
const asset: TextAsset = { id: "asset-1", kind: "text", title: "片头", folderId: folder.id, data: { content: "片头字幕" }, coverUrl: "", tags: [], createdAt: "2026-12-10", updatedAt: "2026-12-10" };
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const add = mock((_value: NewAsset) => "new-id");
const update = mock(() => {});
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const click = async (selector: string) => {
    const node = document.querySelector<HTMLElement>(selector);
    if (!node) throw new Error("missing " + selector);
    await act(async () => node.click());
};
const fill = async (selector: string, value: string) => {
    const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
    });
};
beforeEach(async () => {
    useUserStore.setState({ user: { id: "user-1", username: "test", displayName: "测试", role: "user", status: "active" } });
    assets.withAssetStorePersistenceSuppressed(() => assets.useAssetStore.setState({ assets: [asset], addAsset: add, updateAsset: update }));
    spyOn(assets, "flushAssetStorePersistence").mockResolvedValue(undefined);
    spyOn(sync, "saveRemoteAssetNow").mockResolvedValue(undefined);
    spyOn(apiClient, "request").mockImplementation((async (config) => {
        let data: unknown;
        if (config.url === "/asset-folders") data = { folders: [folder] };
        else if (config.url === "/ark-portraits") data = { enabled: false, groups: [] };
        else if (config.url === "/assets") data = { assets: [asset], page: 1, pageSize: 40, total: 1, hasMore: false, kindCounts: { text: 1 }, categoryCounts: { other: 1 }, folderCounts: { [folder.id]: 1 } };
        else throw new Error("Unexpected request " + config.url);
        return { data: { code: 0, data, msg: "ok" }, status: 200, headers: {} };
    }) as typeof apiClient.request);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () =>
        root.render(
            <ConfigProvider theme={{ token: { motion: false } }}>
                <App>
                    <MemoryRouter initialEntries={["/assets"]}>
                        <QueryClientProvider client={client}>
                            <AssetsPage />
                        </QueryClientProvider>
                    </MemoryRouter>
                </App>
            </ConfigProvider>,
        ),
    );
    await act(async () => {
        await Bun.sleep(10);
    });
});
afterEach(async () => {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    add.mockClear();
    update.mockClear();
    mock.restore();
});
const save = () => click(".library-asset-editor .ant-modal-footer .ant-btn-primary");
const chooseFile = async (selector: string, file: File) => {
    const input = document.querySelector<HTMLInputElement>(selector)!;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
    });
};
const uploadModel = () => chooseFile('input[accept*=".glb"]', new File(["model"], "飞船.glb", { type: "model/gltf-binary" }));
const chooseCover = () => chooseFile('.library-asset-editor input[type="file"]', new File(["image"], "封面.png", { type: "image/png" }));
const importZip = () => chooseFile('input[accept*=".zip"]', new File(["zip"], "导入.zip", { type: "application/zip" }));
test("导入素材等待同步结果，离线时只提示保存在本地", async () => {
    spyOn(transfers, "readAssetPackage").mockResolvedValue([asset]);
    const gate = Promise.withResolvers<void>();
    const confirm = spyOn(sync, "saveRemoteUserDataNow").mockReturnValue(gate.promise);
    await importZip();
    expect(add).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith([]);
    expect(document.querySelectorAll(".ant-message-success")).toHaveLength(0);
    await act(async () => gate.reject(new Error("网络不可用")));
    expect(document.body.textContent).toContain(translate("library.assets.savedLocal"));
    expect(document.querySelectorAll(".ant-message-success")).toHaveLength(0);
});
test("导入完成后刷新服务端列表并显示成功数量", async () => {
    spyOn(transfers, "readAssetPackage").mockResolvedValue([asset]);
    spyOn(sync, "saveRemoteUserDataNow").mockResolvedValue(undefined);
    const refresh = spyOn(client, "invalidateQueries");
    await importZip();
    expect(refresh).toHaveBeenCalled();
    expect(document.body.textContent).toContain(translate("library.assets.imported", { count: 1 }));
});
test("导入素材需要等本地写入完成，缓存失败显示错误", async () => {
    spyOn(transfers, "readAssetPackage").mockResolvedValue([asset]);
    spyOn(assets, "flushAssetStorePersistence").mockRejectedValue(new Error("素材缓存空间不足"));
    await importZip();
    expect(document.querySelectorAll(".ant-message-success")).toHaveLength(0);
    expect(document.body.textContent).toContain("素材缓存空间不足");
});
test("封面文件读取失败显示错误，允许重新选择", async () => {
    await createText("星空", "星空夜景");
    spyOn(images, "readFileAsDataUrl").mockRejectedValue(new Error("封面不可读"));
    await chooseCover();
    expect(document.body.textContent).toContain("封面不可读");
    expect(document.querySelector<HTMLButtonElement>(".library-asset-editor .ant-modal-footer .ant-btn-primary")?.disabled).toBe(false);
});
test("旧弹窗读完的封面不能覆盖新素材", async () => {
    await createText("星空", "星空夜景");
    const gate = Promise.withResolvers<string>();
    spyOn(images, "readFileAsDataUrl").mockReturnValue(gate.promise);
    await chooseCover();
    expect(document.querySelector<HTMLButtonElement>(".library-asset-editor .ant-modal-footer .ant-btn-primary")?.disabled).toBe(true);
    await click(".library-asset-editor .ant-modal-close");
    await createText("雨天", "窗台");
    await act(async () => gate.resolve("data:image/png;base64,b2xk"));
    await save();
    expect(add.mock.calls[0]?.[0]).toMatchObject({ title: "雨天", coverUrl: "" });
});
test("读完封面后可以保存当前选择", async () => {
    await createText("雨天", "窗台");
    await chooseCover();
    await save();
    expect(add.mock.calls[0]?.[0]).toMatchObject({ coverUrl: "data:image/png;base64,aW1hZ2U=" });
});
const model = { storageKey: "model-1", url: "/files/model-1", bytes: 5, mimeType: "model/gltf-binary" };
test("在指定分组上传模型，服务端未确认入库时仅提示本地保存", async () => {
    spyOn(files, "uploadMediaFile").mockResolvedValue(model);
    const confirm = spyOn(sync, "saveRemoteAssetNow").mockRejectedValue(new Error("模型入库失败"));
    await click(".assets-folder-trigger");
    await click(".assets-folder-row button[aria-pressed]");
    await uploadModel();
    expect(add.mock.calls[0]?.[0]).toMatchObject({ title: "飞船", folderId: folder.id, kind: "model" });
    expect(confirm).toHaveBeenCalledWith("new-id");
    expect(document.body.textContent).toContain(translate("library.assets.savedLocal"));
    expect(document.querySelectorAll(".ant-message-success")).toHaveLength(0);
});
test("模型上传失败显示具体错误，不创建素材", async () => {
    spyOn(files, "uploadMediaFile").mockRejectedValue(new Error("模型上传被拒绝"));
    await uploadModel();
    expect(add).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("模型上传被拒绝");
});
test("服务器确认模型入库后显示成功提示", async () => {
    spyOn(files, "uploadMediaFile").mockResolvedValue(model);
    const confirm = Promise.withResolvers<void>();
    spyOn(sync, "saveRemoteAssetNow").mockReturnValue(confirm.promise);
    await uploadModel();
    expect(document.querySelectorAll(".ant-message-success")).toHaveLength(0);
    await act(async () => confirm.resolve());
    expect(document.body.textContent).toContain(translate("library.assets.modelSaved"));
});
test("仅本地缓存的模型保留待上传提示", async () => {
    spyOn(files, "uploadMediaFile").mockResolvedValue({ ...model, pendingRemoteUpload: true, remoteUploadError: "暂时离线" });
    await uploadModel();
    expect(document.body.textContent).toContain("暂时离线");
    expect(document.querySelectorAll(".ant-message-success")).toHaveLength(0);
});
async function createText(title: string, content: string) {
    const create = [...host.querySelectorAll("button")].find((b) => b.textContent === translate("library.assets.page.create"))!;
    await act(async () => create.click());
    await fill("#title", title);
    await fill("#content", content);
}
test("在指定文件夹中新建文本素材保留当前分组", async () => {
    await click(".assets-folder-trigger");
    await click(".assets-folder-row button[aria-pressed]");
    await createText("星空", "星空夜景");
    await save();
    expect(add.mock.calls[0]?.[0]).toMatchObject({ title: "星空", folderId: folder.id, data: { content: "星空夜景" } });
});
test("编辑文本素材不会移出原分组", async () => {
    await click(".canvas-collection-more");
    const edit = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) => b.textContent === "编辑")!;
    await act(async () => edit.click());
    await fill("#title", "片头修订");
    await save();
    expect(update).toHaveBeenCalledWith(asset.id, expect.objectContaining({ title: "片头修订", folderId: folder.id }));
});
test("必填的标题和正文不能只包含空白", async () => {
    await createText("   ", "   ");
    await save();
    await act(async () => {
        await Bun.sleep(15);
    });
    expect(add).not.toHaveBeenCalled();
    expect(document.querySelectorAll(".library-asset-editor .ant-form-item-has-error")).toHaveLength(2);
});
test("保存待确认时重复按保存只创建一次", async () => {
    const pending = Promise.withResolvers<void>();
    spyOn(sync, "saveRemoteAssetNow").mockReturnValue(pending.promise);
    await createText("星空", "星空夜景");
    try {
        await save();
        await save();
        expect(add).toHaveBeenCalledTimes(1);
    } finally {
        await act(async () => pending.resolve());
    }
});
test("本地持久化失败时保留弹窗，重试沿用已有素材", async () => {
    add.mockImplementationOnce((input) => {
        const draft = { ...asset, ...input, id: "new-id" } as TextAsset;
        assets.withAssetStorePersistenceSuppressed(() => assets.useAssetStore.setState({ assets: [draft, asset] }));
        return draft.id;
    });
    spyOn(assets, "flushAssetStorePersistence").mockRejectedValueOnce(new Error("本地持久化失败"));
    await createText("重试", "文本");
    await save();
    expect(document.body.textContent).toContain("本地持久化失败");
    expect(sync.saveRemoteAssetNow).not.toHaveBeenCalled();
    await save();
    expect(add).toHaveBeenCalledTimes(1);
    expect(sync.saveRemoteAssetNow).toHaveBeenCalledWith("new-id");
});
