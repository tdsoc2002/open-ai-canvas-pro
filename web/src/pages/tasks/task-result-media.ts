import { resourceFileUrl, resourceIdFromFileUrl, resourceIdFromStorageKey } from "@/services/api/resources";

export type TaskResultMedia = { url: string; kind: "image" | "video" | "audio"; resourceId?: string };

function validResourceId(value: unknown): string {
    return typeof value === "string" && /^[\w-]{1,80}$/.test(value) ? value : "";
}

function outputResourceId(value: unknown): string {
    if (typeof value !== "string") return "";
    return resourceIdFromFileUrl(value) || (value.startsWith("resource:") ? validResourceId(resourceIdFromStorageKey(value)) : "");
}

export function taskResultResourceId({ url, resourceId }: TaskResultMedia): string {
    return resourceIdFromFileUrl(url) || validResourceId(resourceId);
}

function parseResult(value?: string, fallback: string | null | undefined = value): unknown {
    try {
        return JSON.parse(value || "null");
    } catch {
        return fallback;
    }
}

function readTextBody(value: unknown): string {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return value.map(readTextBody).join("");
    if (!value || typeof value !== "object") return "";
    const record = value as Record<string, unknown>;
    if (typeof record.type === "string" && /reasoning|thinking|prompt/i.test(record.type)) return "";
    for (const key of ["text", "content", "output_text", "value"]) {
        const text = readTextBody(record[key]);
        if (text.trim()) return text;
    }
    // 分镜正文有已定义的结构化 text 对象，只展示其正文结构。
    if (Array.isArray(record.rows)) {
        return JSON.stringify({ title: typeof record.title === "string" ? record.title : undefined, rows: record.rows }, (key, item) => (/^(?:reasoning|thinking|prompt)$/i.test(key) ? undefined : item), 2);
    }
    return "";
}

export function taskResultText(value?: string, draft?: string) {
    // 损坏的结构化结果不能当裸文本，否则可能把推理或提示词放进正文区。
    const looksStructured = /^\s*(?:\{\s*["}]|\[\s*[\[{"\]])/.test(value || "");
    const result = parseResult(value, looksStructured ? null : value);
    if (typeof result === "string" && result.trim()) return result;
    if (result && typeof result === "object" && !Array.isArray(result)) {
        const record = result as Record<string, unknown>;
        for (const key of ["text", "content", "output"]) {
            const text = key === "text" ? readTextBody(record[key]) : record[key];
            if (typeof text === "string" && text.trim()) return text;
        }
    }
    return draft?.trim() ? draft : "";
}

export function taskResultMedia(value: string | undefined, kind: TaskResultMedia["kind"], fallback?: TaskResultMedia) {
    const audioTask = kind === "audio";
    const items = new Map<string, TaskResultMedia>();
    const visit = (item: unknown, hint: TaskResultMedia["kind"], field: string, resourceId?: string) => {
        if (typeof item === "string") {
            const url = item.trim();
            if (audioTask ? !/^(?:url|data_?url|audio_?url|result_?url|output_?url|audio|audios|output|outputs|result|media)$/i.test(field) : !/(url|image|video|result|output|media)/i.test(field)) return;
            const fileId = outputResourceId(url);
            if (!fileId && !/^(https?:\/\/|blob:|data:(?:image|video|audio)\/)/i.test(url)) return;
            const path = url.split(/[?#]/, 1)[0];
            const isAudio = /^data:audio\//i.test(url) || /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|pcm)$/i.test(path);
            const isVideo = /^data:video\//i.test(url) || /\.(mp4|webm|mov)$/i.test(path);
            const isImage = /^data:image\//i.test(url) || /\.(png|jpe?g|webp|gif|avif)$/i.test(path);
            if (audioTask ? !isAudio && (isImage || isVideo || hint !== "audio") : isAudio) return;
            const id = fileId || validResourceId(resourceId);
            const key = id || url;
            if (items.has(key)) return;
            items.set(key, { url: id && (!fileId || url.startsWith("resource:")) ? resourceFileUrl(id) : url, kind: audioTask ? "audio" : isVideo ? "video" : isImage ? "image" : hint });
        } else if (Array.isArray(item)) {
            for (const child of item) visit(child, hint, field);
        } else if (item && typeof item === "object") {
            const record = item as Record<string, unknown>;
            // 与服务端核对输出时的顺序一致，避免旧的 storageKey 覆盖正式文件地址。
            const original = [record.dataUrl, record.url].find((url): url is string => Boolean(outputResourceId(url)));
            const ownResourceId = outputResourceId(original) || validResourceId(record.resourceId) || (typeof record.storageKey === "string" ? validResourceId(resourceIdFromStorageKey(record.storageKey)) : "");
            const mime = typeof record.mimeType === "string" ? record.mimeType : "";
            if (!audioTask && mime.startsWith("audio/")) return;
            const mediaKind = mime.startsWith("audio/") ? "audio" : mime.startsWith("video/") ? "video" : mime.startsWith("image/") ? "image" : hint;
            // 归档后的结果可以只有资源 ID，预览地址可能为空或已过期。只在实际输出字段提取原件。
            const outputField = /^(?:images?|videos?|audios?|results?|outputs?|media|artifacts?|artifactRef)$/i.test(field);
            if (ownResourceId && outputField && (audioTask ? mediaKind === "audio" : mediaKind !== "audio")) {
                if (!items.has(ownResourceId)) items.set(ownResourceId, { url: original && !original.startsWith("resource:") ? original : resourceFileUrl(ownResourceId), kind: mediaKind });
            }
            for (const [key, child] of Object.entries(record)) {
                if (/poster|thumbnail|cover|reference|input|config|metadata/i.test(key) || (!audioTask && /audio/i.test(key))) continue;
                const isMediaUrl = /^(?:url|data_?url|image_?url|video_?url|audio_?url|result_?url|output_?url)$/i.test(key);
                if (outputField && ownResourceId && isMediaUrl) continue;
                visit(child, /image/i.test(key) ? "image" : /video/i.test(key) ? "video" : /audio/i.test(key) ? "audio" : mediaKind, key, isMediaUrl ? ownResourceId : undefined);
            }
        }
    };
    visit(parseResult(value), kind, "result");
    if (items.size === 0 && fallback) visit(fallback.url, fallback.kind, "result", fallback.resourceId);
    return [...items.values()];
}
