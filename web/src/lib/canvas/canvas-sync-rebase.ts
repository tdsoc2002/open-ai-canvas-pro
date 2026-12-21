import { canonicalize } from "json-canonicalize";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { mergeCanvasRichText, mergeCanvasText } from "@/lib/canvas/canvas-text-merge";
import { deliveredMedia } from "@/lib/canvas/canvas-persistent-nodes";

const equal = (a: unknown, b: unknown) => canonicalize(a) === canonicalize(b);
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
const identified = (items: unknown[]): items is { id: string }[] => items.every((item) => record(item) && typeof item.id === "string");

type NodeMetadata = CanvasProject["nodes"][number]["metadata"];

function sameSubmission(cloud: NodeMetadata, local: NodeMetadata) {
    return Boolean(cloud?.serverDelivery && cloud.taskClientOperationId && cloud.taskClientOperationId === local?.taskClientOperationId);
}

function failedBeforeSubmission(metadata: NodeMetadata) {
    return metadata?.serverDelivery && metadata.status === "error" && !metadata.taskId && !metadata.taskStage;
}

// 旧缓存可能把已交付的图片整体退回到生成时的占位。只恢复同版本、同一次提交的旧占位，避免把旧坐标当成新拖动。
export function restoreCachedDeliveryPlaceholders(local: CanvasProject, baseline: CanvasProject | undefined) {
    if (!baseline?.revision || local.revision !== baseline.revision || !local.nodes.some((node) => node.metadata?.serverDelivery && node.metadata.status === "loading")) return local;
    const confirmed = new Map(baseline.nodes.map((node) => [node.id, node]));
    let changed = false;
    const nodes = local.nodes.map((node) => {
        const meta = node.metadata;
        if (node.type !== "image" || !meta?.serverDelivery || meta.status !== "loading") return node;
        const saved = confirmed.get(node.id);
        if (saved?.type !== node.type || !sameSubmission(saved.metadata, meta) || (meta.taskId && meta.taskId !== saved.metadata?.taskId) || !deliveredMedia(saved)) return node;
        if (!(Date.parse(node.updatedAt || "") < Date.parse(saved.updatedAt || ""))) return node;
        changed = true;
        return saved;
    });
    return changed ? { ...local, nodes } : local;
}

function selectedBatchResult(edited: CanvasProject["nodes"][number] | undefined, incoming: CanvasProject["nodes"][number], remoteNodes: Map<string, CanvasProject["nodes"][number]>) {
    const local = edited?.metadata;
    const primary = local?.primaryImageId;
    if (!local || !primary || !local.batchChildIds?.includes(primary) || !incoming.metadata?.batchChildIds?.includes(primary) || local.taskId !== incoming.metadata.taskId || !deliveredMedia(edited)) return;
    const selected = remoteNodes.get(primary)?.metadata;
    if (selected?.batchRootId === incoming.id && selected.taskId === local.taskId && selected.storageKey === local.storageKey && selected.assetId === local.assetId) return selected;
}

// 回读后仍可能收到旧页面状态。即便本次提交没有版本冲突，也不能把同一任务倒退成未交付。
export function retainDeliveredCanvasMedia(baseline: CanvasProject | undefined, draft: CanvasProject): CanvasProject {
    if (!baseline || baseline.nodes === draft.nodes) return draft;
    const unfinished = new Map(draft.nodes.filter((node) => (node.metadata?.taskId || node.metadata?.taskClientOperationId) && !deliveredMedia(node)).map((node) => [node.id, node.metadata]));
    if (!unfinished.size) return draft;
    const completed = baseline.nodes.filter((node) => {
        const local = unfinished.get(node.id);
        if (!node.metadata?.taskId || !local) return false;
        return ((local.taskId === node.metadata.taskId || failedBeforeSubmission(local)) && deliveredMedia(node)) || (local.taskId !== node.metadata.taskId && sameSubmission(node.metadata, local));
    });
    if (!completed.length) return draft;
    // 旧观察尚不知道新批次，不能把缺少的子图当作用户删除。
    const unseen = new Set(completed.flatMap((node) => (unfinished.get(node.id)?.batchChildIds ? [] : node.metadata?.batchChildIds || [])));
    const before = unseen.size ? { ...baseline, nodes: baseline.nodes.filter((node) => !unseen.has(node.id)) } : baseline;
    return rebaseCanvasLocalEdits(before, baseline, draft);
}

const mediaResultKeys = new Set([
    "submissionFailed",
    "batchTable",
    "listGeneration",
    "content",
    "storageKey",
    "assetId",
    "previewContent",
    "videoPreview",
    "waveform",
    "waveformVersion",
    "videoDraftStage",
    "videoDraftSourceTaskId",
    "videoDraftResolution",
    "videoDraftError",
    "mimeType",
    "bytes",
    "naturalWidth",
    "naturalHeight",
    "durationMs",
    "hasAudio",
    "producedModel",
    "generationOutputCount",
    "errorDetails",
    "resourceReloadAvailable",
    "generationErrorCode",
    "failedPromptFingerprint",
    "assetVersionId",
    "producedModelCandidate",
    "isBatchRoot",
    "batchChildIds",
    "primaryImageId",
    "batchRootId",
    "serverDelivery",
]);

// Reapply authored fields to a fresh server baseline. Non-text scalar edits
// keep the current editor's value; authored text uses the common baseline below.
// Absence in an unverified cache is never interpreted as a deletion.
function rebaseValue(before: unknown, remote: unknown, local: unknown, verified: boolean): unknown {
    if (verified && equal(before, local)) return remote;
    if (equal(remote, local)) return remote;
    if (record(remote) && record(local)) {
        const base = record(before) ? before : {};
        const result = { ...remote };
        for (const key of new Set([...Object.keys(base), ...Object.keys(local)])) {
            if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error("无效的画布同步字段");
            const value = rebaseValue(base[key], remote[key], local[key], verified);
            if (value === undefined) delete result[key];
            else result[key] = value;
        }
        return result;
    }
    if (Array.isArray(remote) && Array.isArray(local) && identified(remote) && identified(local) && (before === undefined || (Array.isArray(before) && identified(before)))) {
        const base = new Map((Array.isArray(before) ? before : []).map((item) => [item.id, item]));
        const current = new Map(remote.map((item) => [item.id, item]));
        const edited = new Map(local.map((item) => [item.id, item]));
        const baseIds = [...base.keys()];
        const baseOrder = baseIds.filter((id) => edited.has(id));
        const localOrder = local.map((item) => item.id).filter((id) => base.has(id));
        // 部分保存后，留在草稿里的节点仍在原位置。挪到末尾会改变图层顺序并触发多余的自动保存。
        const remoteOrder = [...current.keys()];
        const preferLocalOrder = verified && (!equal(baseOrder, localOrder) || equal(baseIds, remoteOrder));
        const order = preferLocalOrder ? [...edited.keys(), ...remoteOrder] : [...remoteOrder, ...edited.keys()];
        return [...new Set(order)].flatMap((id) => {
            const old = base.get(id);
            const incoming = current.get(id);
            const edit = edited.get(id);
            // Never resurrect a server-deleted object through a late edit.
            if (verified && old && (!incoming || !edit)) return [];
            const value = rebaseValue(old, incoming, edit, verified);
            return value === undefined ? [] : [value];
        });
    }
    if (!verified && local === undefined) return remote;
    return local;
}

export type CanvasTitleConflict = { nodeId?: string; localTitle: string; remoteTitle: string };

export function rebaseCanvasLocalEdits(baseline: CanvasProject | undefined, remote: CanvasProject, local: CanvasProject, conflicts?: CanvasTitleConflict[]): CanvasProject {
    const merged = { ...(rebaseValue(baseline, remote, local, Boolean(baseline)) as CanvasProject) };
    // 名称是完整字段，不能像正文一样拼接两份改名。只有已知共同名称才判断并发修改。
    const checkTitle = (before: string | undefined, remoteTitle: string, localTitle: string, nodeId?: string) => {
        if (before !== undefined && before !== remoteTitle && before !== localTitle && remoteTitle !== localTitle) conflicts?.push({ nodeId, localTitle, remoteTitle });
    };
    checkTitle(baseline?.title, remote.title, local.title);
    const oldNodes = new Map(baseline?.nodes.map((node) => [node.id, node]));
    const remoteNodes = new Map(remote.nodes.map((node) => [node.id, node]));
    const localNodes = new Map(local.nodes.map((node) => [node.id, node]));
    const removedChildren = new Set<string>();
    // 已接单的节点必然已经在云端创建过。无可信基线时，旧缓存不能重新创建已移除的交付目标。
    if (!baseline) merged.nodes = merged.nodes.filter((node) => remoteNodes.has(node.id) || !node.metadata?.serverDelivery || !node.metadata.taskId);
    merged.nodes = merged.nodes.map((node) => {
        const old = oldNodes.get(node.id);
        const incoming = remoteNodes.get(node.id);
        if (!incoming) return node;
        const edited = localNodes.get(node.id);
        if (baseline && edited) {
            const text = (before: unknown, other: unknown, current: unknown) => (typeof other === "string" && typeof current === "string" && (before === undefined || typeof before === "string") ? mergeCanvasText(before || "", other, current) : current);
            const metadata = { ...node.metadata };
            for (const field of ["prompt", "composerContent", ...(["text", "script", "markdown"].includes(node.type) ? ["content"] : [])] as const) {
                const key = field as "prompt" | "composerContent" | "content";
                if (typeof incoming.metadata?.[key] === "string" && typeof edited.metadata?.[key] === "string") metadata[key] = text(old?.metadata?.[key], incoming.metadata[key], edited.metadata[key]) as string;
            }
            if (metadata.generationSpec && incoming.metadata?.generationSpec && edited.metadata?.generationSpec) {
                metadata.generationSpec = { ...metadata.generationSpec, prompt: text(old?.metadata?.generationSpec?.prompt, incoming.metadata.generationSpec.prompt, edited.metadata.generationSpec.prompt) as string };
            }
            if (["text", "script"].includes(node.type) && incoming.metadata?.richText?.type === "doc" && edited.metadata?.richText?.type === "doc" && !equal(incoming.metadata.richText, edited.metadata.richText)) {
                const base = old?.metadata?.richText;
                const before = base?.type === "doc" ? base : { type: "doc", content: (old?.metadata?.content || "").split("\n").map((line) => ({ type: "paragraph", ...(line ? { content: [{ type: "text", text: line }] } : {}) })) };
                Object.assign(metadata, mergeCanvasRichText(before, incoming.metadata.richText, edited.metadata.richText));
            }
            checkTitle(old?.title, incoming.title, edited.title, node.id);
            node = { ...node, metadata: node.metadata || Object.keys(metadata).length ? metadata : undefined };
        }
        const oldTask = old?.metadata?.taskId;
        const remoteTask = incoming.metadata?.taskId;
        const remoteTime = Date.parse(incoming.metadata?.taskUpdatedAt || "");
        // 落盘会剔除轮询时间。同一任务的保存回执若只带回提交时的时间，不能覆盖随后已回填的成片。
        const localTime = Date.parse(node.metadata?.taskUpdatedAt || old?.metadata?.taskUpdatedAt || "");
        const delivered = deliveredMedia(incoming);
        const submitted = sameSubmission(incoming.metadata, edited?.metadata);
        const boundOnServer = submitted && remoteTask && remoteTask !== edited?.metadata?.taskId;
        const staleBinding = !baseline && edited?.metadata?.serverDelivery && edited.metadata.taskId && !submitted;
        const changedOnServer = staleBinding || remoteTask !== oldTask || incoming.metadata?.taskClientOperationId !== old?.metadata?.taskClientOperationId;
        const taskChangedLocally = delivered && edited && !changedOnServer && !submitted && !failedBeforeSubmission(edited.metadata) && edited.metadata?.taskId !== remoteTask;
        const observedFailure = !delivered && submitted && remoteTask && edited?.metadata?.taskId === remoteTask && edited.metadata.status === "error" && (edited.metadata.taskStatus === "failed" || edited.metadata.taskStatus === "cancelled");
        const newDelivery = delivered && (!deliveredMedia(old) || old?.metadata?.storageKey !== incoming.metadata?.storageKey || !deliveredMedia(edited));
        if (!boundOnServer && !changedOnServer && !newDelivery && !(remoteTask && remoteTask === node.metadata?.taskId && Number.isFinite(remoteTime) && (!Number.isFinite(localTime) || remoteTime > localTime))) return node;
        // Task bindings/results follow the server; authored title, prompt and
        // geometry still survive a task replacement or newer terminal result.
        const metadata = { ...node.metadata };
        const source = taskChangedLocally || observedFailure ? edited?.metadata : incoming.metadata;
        const keys = new Set([...Object.keys(metadata), ...Object.keys(source || {})]);
        for (const key of keys) {
            if (baseline && submitted && node.type === "text" && (key === "content" || key === "richText") && edited?.metadata?.content && edited.metadata.content !== old?.metadata?.content) continue;
            if (submitted && node.type === "batch-table" && (key === "batchTable" || key === "listGeneration") && edited?.metadata?.batchTable?.rows.length) continue;
            if (!key.startsWith("task") && !["status", "content", "storageKey", "assetId", "richText"].includes(key) && !((newDelivery || changedOnServer || boundOnServer) && mediaResultKeys.has(key))) continue;
            const value = source?.[key as keyof typeof metadata];
            if (value === undefined) delete (metadata as Record<string, unknown>)[key];
            else (metadata as Record<string, unknown>)[key] = value;
        }
        if (newDelivery && incoming.metadata) {
            metadata.generationEffectKeys = [...new Set([...(incoming.metadata.generationEffectKeys || []), ...(metadata.generationEffectKeys || [])])];
            // 两端同时收到同一批结果后，保留用户在本地改选的主图和明确移除的子图。
            const selected = selectedBatchResult(edited, incoming, remoteNodes);
            const children = edited?.metadata?.batchChildIds;
            if (baseline && selected && children && incoming.metadata.batchChildIds) {
                if (edited?.metadata?.primaryImageId !== old?.metadata?.primaryImageId || !children.includes(incoming.metadata.primaryImageId ?? "")) {
                    metadata.primaryImageId = edited?.metadata?.primaryImageId;
                    for (const key of ["content", "storageKey", "assetId", "previewContent", "mimeType", "bytes", "naturalWidth", "naturalHeight"] as const) {
                        if (selected[key] === undefined) delete metadata[key];
                        else Object.assign(metadata, { [key]: selected[key] });
                    }
                }
                for (const id of incoming.metadata.batchChildIds) {
                    if (!children.includes(id) && !localNodes.has(id) && (oldNodes.has(id) || edited?.metadata?.generationOutputCount === incoming.metadata.batchChildIds.length)) removedChildren.add(id);
                }
                metadata.batchChildIds = incoming.metadata.batchChildIds.filter((id) => !removedChildren.has(id));
            }
            // 两端为同一原件生成的版本 ID 可能不同，保留服务端版本和用户已有的其他版本。
            const current = incoming.metadata.mediaVersions?.find((version) => version.id === incoming.metadata?.currentMediaVersionId && version.media.storageKey === incoming.metadata.storageKey);
            if (current) {
                const versions = (metadata.mediaVersions || []).filter((version) => version.id === current.id || version.media.storageKey !== current.media.storageKey);
                metadata.mediaVersions = versions.some((version) => version.id === current.id) ? versions : [...versions, current];
                metadata.currentMediaVersionId = taskChangedLocally ? edited?.metadata?.currentMediaVersionId : current.id;
            }
        }
        return { ...node, metadata };
    });
    if (removedChildren.size) merged.nodes = merged.nodes.filter((node) => !removedChildren.has(node.id));
    const ids = new Set(merged.nodes.map((node) => node.id));
    return {
        ...merged,
        id: remote.id,
        revision: remote.revision,
        updatedAt: remote.updatedAt,
        remoteContentHash: remote.remoteContentHash,
        viewport: local.viewport,
        connections: merged.connections.filter((connection) => ids.has(connection.fromNodeId) && ids.has(connection.toNodeId)),
    };
}
