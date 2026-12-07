import type { GenerationTask } from "@/services/api/task-center";

export const generationMediaTitlePrefix = { image: "图片", video: "视频" } as const;

export function generationAssetTitle(task: Pick<GenerationTask, "id" | "prompt" | "clientContext">, kind: "image" | "video" | "audio", index: number, count: number) {
    let title = Array.from(task.clientContext?.assetTitle?.trim() || "")
        .slice(0, 200)
        .join("");
    if (!title && kind !== "audio") {
        const outputIndex = count > 1 ? index : (task.clientContext?.batchIndex ?? index);
        return `${generationMediaTitlePrefix[kind]}${outputIndex + 1}`;
    }
    if (!title) {
        const prompt = Array.from(task.prompt.trim().replace(/\s+/g, " "));
        title = prompt.slice(0, 48).join("") + (prompt.length > 48 ? "…" : "");
    }
    if (!title) title = `生成音频 · ${task.id.slice(0, 8)}`;
    return count > 1 ? `${title} · ${index + 1}` : title;
}
