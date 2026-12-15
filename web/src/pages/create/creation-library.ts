import { translate } from "@/i18n";
import type { AssetLibraryPickerItem } from "@/components/assets/asset-library-picker-modal";
import { resourceStorageKey, resolveResourceUrl } from "@/services/api/resources";
import type { CreationMode } from "@/lib/creation-mode";
import type { CreationReferenceLimits } from "./creation-references";
import { creationAttachmentFromAsset, creationAttachmentFromAudioAsset, creationAttachmentFromExternalAsset, creationAttachmentFromVideoAsset, type CreationAttachment } from "./creation-assets";

export function creationLibraryDisabledReason(mode: CreationMode, kind: string | undefined, videoLimits?: CreationReferenceLimits, teamTextReferences = false) {
    if (teamTextReferences && kind === "text") return undefined;
    if (teamTextReferences && kind === "audio") return "团队文本创作不支持参考音频";
    if (kind !== "image" && kind !== "video" && kind !== "audio") return translate("create.library.unsupportedKind");
    if (mode === "image") return kind === "image" ? undefined : translate("create.library.imageOnly");
    if (mode !== "video") return undefined;

    const maximum = kind === "image" ? videoLimits?.maxImages : kind === "video" ? videoLimits?.maxVideos : videoLimits?.maxAudios;
    if ((maximum || 0) > 0) return undefined;
    return kind === "video" ? translate("create.library.videoModelNoVideo") : kind === "audio" ? translate("create.library.videoModelNoAudio") : translate("create.library.videoModelNoImage");
}

export function creationLibrarySelectionToAttachments(ids: string[], items: AssetLibraryPickerItem[], mode: CreationMode, videoLimits?: CreationReferenceLimits, teamTextReferences = false): CreationAttachment[] {
    const itemsById = new Map(items.map((item) => [item.id, item]));
    return ids.map((id) => {
        const item = itemsById.get(id);
        if (!item) throw new Error(translate("create.library.selectionMissing"));
        const kind = item.officialAsset?.mediaType || item.external?.item.kind || item.asset?.kind;
        const disabledReason = item.disabledReason || creationLibraryDisabledReason(mode, kind, videoLimits, teamTextReferences);
        if (disabledReason) throw new Error(translate("create.library.itemDisabled", { title: item.title, reason: disabledReason }));
        const official = item.officialAsset;
        if (official) {
            if (!official.resourceId || !official.mimeType?.startsWith(official.mediaType + "/")) throw new Error("官方素材资源缺失或类型不匹配");
            const storageKey = resourceStorageKey(official.resourceId);
            const url = resolveResourceUrl(storageKey);
            return {
                id,
                name: official.title,
                type: official.mimeType,
                storageKey,
                url,
                previewUrl: url,
                ...(official.mediaType === "image" ? { dataUrl: url } : {}),
                bytes: official.size,
                width: official.width,
                height: official.height,
                durationMs: official.durationMs,
            };
        }
        if (item.external) return creationAttachmentFromExternalAsset(item.external);
        const asset = item.asset;
        if (asset?.kind === "image") return creationAttachmentFromAsset(asset);
        if (asset?.kind === "video") return creationAttachmentFromVideoAsset(asset);
        if (asset?.kind === "audio") return creationAttachmentFromAudioAsset(asset);
        throw new Error(translate("create.library.selectionMissing"));
    });
}
