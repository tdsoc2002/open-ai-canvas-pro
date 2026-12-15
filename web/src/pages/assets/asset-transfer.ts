import { saveAs } from "file-saver";
import { translate } from "@/i18n";
import { readZip } from "@/lib/zip";
import { MediaPackage } from "@/lib/media-package";
import { createClientUUID } from "@/lib/client-id";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { isResourceUrl } from "@/services/api/resources";
import { setMediaBlob } from "@/services/file-storage";
import { setImageBlob } from "@/services/image-storage";
import type { Asset } from "@/stores/use-asset-store";
import type { CanvasExportAsset } from "@/types/canvas-export";

type AssetExportFile = { app: "yingce"; version: 1; exportedAt: string; assets: Asset[]; files: CanvasExportAsset[] };

export async function exportAssets(assets: Asset[]): Promise<void> {
    const session = captureUserSession();
    const media = assets.filter((asset) => ["image", "video", "audio", "model"].includes(asset.kind));
    const images = new Set<string>();
    const sources = new Map<string, string>();
    for (const asset of media) {
        if (!("storageKey" in asset.data) || typeof asset.data.storageKey !== "string" || !asset.data.storageKey) continue;
        sources.set(asset.data.storageKey, asset.title);
        if (asset.kind === "image") images.add(asset.data.storageKey);
    }
    const archive = new MediaPackage();
    const files: CanvasExportAsset[] = [];
    for (const [key, title] of sources) {
        assertCurrentUserSession(session);
        try {
            files.push(...(await archive.collect([key], "files", images)));
        } catch (error) {
            throw new Error(`「${title}」原件读取失败：${error instanceof Error ? error.message : "请确认原件是否可用"}`, { cause: error });
        }
    }
    const packed = new Set(files.filter((file) => file.bytes > 0).map((file) => file.storageKey));
    const missing = assets.filter((asset) => asset.pendingLibraryUpload && asset.kind === "image" && !packed.has(asset.data.storageKey ?? "") && !asset.data.dataUrl.startsWith("data:image/"));
    if (missing.length) throw new Error(`待同步图片的本机原件不可读取，请取消选择后再导出：${missing.map((asset) => asset.title).join("、")}`);
    const manifest: AssetExportFile = { app: "yingce", version: 1, assets, exportedAt: new Date().toISOString(), files };
    const zip = await archive.finish("assets.json", manifest);
    assertCurrentUserSession(session);
    saveAs(zip, translate("library.assets.transfer.fileName"));
}

export async function readAssetPackage(file: File): Promise<Asset[]> {
    const archive = await readZip(file);
    const manifestBlob = archive.get("assets.json");
    if (!manifestBlob) throw new Error(translate("library.assets.transfer.missingManifest"));
    const manifest: unknown = JSON.parse(await manifestBlob.text());
    if (
        !manifest ||
        typeof manifest !== "object" ||
        !("app" in manifest) ||
        manifest.app !== "yingce" ||
        !("version" in manifest) ||
        manifest.version !== 1 ||
        !("assets" in manifest) ||
        !Array.isArray(manifest.assets) ||
        !("files" in manifest) ||
        !Array.isArray(manifest.files)
    )
        throw new Error(translate("library.assets.transfer.unsupported"));
    const images = new Set<string>();
    for (const asset of manifest.assets) {
        if (!asset || typeof asset !== "object" || typeof asset.id !== "string" || !asset.data || typeof asset.data !== "object" || typeof asset.kind !== "string") throw new Error(translate("library.assets.transfer.invalidAsset"));
        if (asset.kind === "image" && typeof asset.data.storageKey === "string") images.add(asset.data.storageKey);
    }
    // Validate the whole manifest before making the first persistent write.
    const writes = manifest.files.map((entry: unknown) => {
        if (
            !entry ||
            typeof entry !== "object" ||
            !("storageKey" in entry) ||
            typeof entry.storageKey !== "string" ||
            !entry.storageKey ||
            !("path" in entry) ||
            typeof entry.path !== "string" ||
            !("mimeType" in entry) ||
            typeof entry.mimeType !== "string"
        )
            throw new Error(translate("library.assets.transfer.invalidIndex"));
        const blob = archive.get(entry.path);
        if (!blob) throw new Error(translate("library.assets.transfer.missingFile", { path: entry.path }));
        if ("bytes" in entry && entry.bytes !== blob.size) throw new Error(translate("library.assets.transfer.sizeMismatch", { path: entry.path }));
        return { key: entry.storageKey, blob: blob.slice(0, blob.size, entry.mimeType) };
    });
    const importedMedia = new Map<string, { storageKey: string; url: string }>();
    for (const { key, blob } of writes) {
        const kind = images.has(key) || key.startsWith("image:") ? "image" : blob.type.startsWith("video/") ? "video" : blob.type.startsWith("audio/") ? "audio" : "file";
        // 导出包里的 resource ID 属于来源账号；新本地键由现有同步流程上传到目标账号。
        const storageKey = `${kind}:${createClientUUID()}`;
        const url = await (kind === "image" ? setImageBlob(storageKey, blob) : setMediaBlob(storageKey, blob));
        importedMedia.set(key, { storageKey, url });
    }
    const assets = structuredClone(manifest.assets) as Asset[];
    for (const asset of assets) {
        // 包里没有目标账号的文件夹与素材版本，导入记录从未分类的新素材开始。
        delete asset.folderId;
        delete asset.primaryVersionId;
        delete asset.pendingLibraryUpload;
        if (asset.kind === "text" || asset.kind === "entity") continue;
        const media = asset.data.storageKey ? importedMedia.get(asset.data.storageKey) : undefined;
        if (!media) continue;
        const previousURL = asset.kind === "image" ? asset.data.dataUrl : asset.data.url;
        asset.data.storageKey = media.storageKey;
        if (asset.kind === "image") asset.data.dataUrl = media.url;
        else asset.data.url = media.url;
        if (asset.coverUrl === previousURL || isResourceUrl(asset.coverUrl)) asset.coverUrl = asset.kind === "image" ? media.url : "";
    }
    return assets;
}
