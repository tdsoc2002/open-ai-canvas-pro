import { expect, spyOn, test } from "bun:test";
import { getActiveUserScope, setActiveUserScope } from "@/lib/user-scope";
import { createZip } from "@/lib/zip";
import { readAssetPackage } from "@/pages/assets/asset-transfer";
import * as images from "@/services/image-storage";

function row(id: string) {
    return {
        id,
        title: id,
        kind: "image",
        coverUrl: "/api/resources/" + id + "/file",
        tags: [],
        createdAt: "2026-12-01",
        updatedAt: "2026-12-10",
        folderId: "old-folder",
        primaryVersionId: "old-version",
        pendingLibraryUpload: true,
        pendingLibraryBaseUpdatedAt: "2026-12-09",
        data: { dataUrl: "/api/resources/" + id + "/file", storageKey: "resource:" + id, width: 3, height: 2, bytes: 3, mimeType: "image/png" },
    };
}
async function pack(assets: unknown[], ids: string[]) {
    const files = ids.map((id) => ({ storageKey: "resource:" + id, path: "files/" + id, mimeType: "image/png", bytes: 3 }));
    const manifest = { app: "yingce", version: 1, assets, files };
    const zip = await createZip([{ name: "assets.json", data: JSON.stringify(manifest) }, ...files.map((file) => ({ name: file.path, data: "png" }))]);
    return new File([zip], "fixture.zip");
}
test("素材导入先验证全部记录，末条数据损坏时不写入前面的原件", async () => {
    const write = spyOn(images, "setImageBlob").mockResolvedValue("blob:new");
    try {
        const invalid = { ...row("second"), data: { ...row("second").data, width: 0 } };
        await expect(readAssetPackage(await pack([row("first"), invalid], ["first", "second"]))).rejects.toThrow();
        expect(write).not.toHaveBeenCalled();
    } finally {
        write.mockRestore();
    }
});
test("素材导入换账号后不能继续向新账号写入后续文件", async () => {
    const previous = getActiveUserScope();
    setActiveUserScope("user-1");
    const write = spyOn(images, "setImageBlob").mockImplementation(async () => {
        setActiveUserScope("user-2");
        return "blob:old-account";
    });
    try {
        await expect(readAssetPackage(await pack([row("first"), row("second")], ["first", "second"]))).rejects.toThrow(/账号已切换/);
        expect(write).toHaveBeenCalledTimes(1);
    } finally {
        write.mockRestore();
        setActiveUserScope(previous);
    }
});
test("素材导入重新绑定媒体，不沿用原分组、版本及待上传基线", async () => {
    const write = spyOn(images, "setImageBlob").mockResolvedValue("blob:new");
    try {
        const [item] = await readAssetPackage(await pack([row("first")], ["first"]));
        expect(item).toMatchObject({ coverUrl: "blob:new", data: { dataUrl: "blob:new", storageKey: write.mock.calls[0][0] } });
        expect(item.folderId).toBeUndefined();
        expect(item.primaryVersionId).toBeUndefined();
        expect(item.pendingLibraryUpload).toBeUndefined();
        expect(item.pendingLibraryBaseUpdatedAt).toBeUndefined();
    } finally {
        write.mockRestore();
    }
});
