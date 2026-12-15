import { resourceIdFromStorageKey } from "@/lib/resource-storage-key";

export type ResourceStorageLocation = "oss" | "local" | "none";

export function resourceStorageLocation(storageKey?: string): ResourceStorageLocation {
    if (!storageKey) return "none";
    return resourceIdFromStorageKey(storageKey) ? "oss" : "local";
}

export function resourceStorageLabel(storageKey?: string) {
    const location = resourceStorageLocation(storageKey);
    if (location === "oss") return "已上传";
    if (location === "local") return "本地";
    return "未同步";
}

export function resourceStorageTitle(storageKey?: string) {
    const location = resourceStorageLocation(storageKey);
    if (location === "oss") return "已上传到当前空间，存储位置由平台配置决定";
    if (location === "local") return "仅保存在当前浏览器，等待上传到当前空间";
    return "还没有可同步的资源标识";
}
