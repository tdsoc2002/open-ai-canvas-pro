const BARE_RESOURCE_ID_PATTERN = /^[0-9a-f]{32}$/i;

export function resourceIdFromStorageKey(storageKey?: string) {
    const trimmed = storageKey?.trim() || "";
    if (trimmed.startsWith("resource:")) return trimmed.slice("resource:".length).trim();
    return BARE_RESOURCE_ID_PATTERN.test(trimmed) ? trimmed.toLowerCase() : "";
}
