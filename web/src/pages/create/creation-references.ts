import { translate } from "@/i18n";
import { buildSkillMentionReferences } from "@/services/skill-runtime";
import { canvasResourceMentionToken, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { Skill } from "@/services/api/skills";
import { creationAttachmentKind, type CreationAttachment } from "./creation-assets";

export type CreationReference = CanvasResourceReference & {
    attachmentId?: string;
};

export type CreationReferenceLimits = {
    maxImages: number;
    maxVideos: number;
    maxAudios: number;
};

export function buildCreationMentionReferences(skills: Skill[], attachments: CreationAttachment[] = [], snapshots: CreationReference[] = []) {
    const counts = { image: 0, video: 0, audio: 0, file: 0 };
    const attachmentReferences = attachments.map((attachment) => {
        const kind = creationAttachmentKind(attachment);
        return attachmentReference(attachment, counts[kind]++);
    });
    const skillReferences = buildSkillMentionReferences(skills) as CreationReference[];
    const current = [...attachmentReferences, ...skillReferences];
    const currentIDs = new Set(current.map((reference) => reference.id));
    const restored = snapshots.filter((reference) => reference.kind === "skill" && !currentIDs.has(reference.id));
    return [...current, ...restored].map((reference) => ({ ...reference, active: true }));
}

export function selectedCreationReferences(prompt: string, references: CreationReference[]) {
    if (!prompt.includes("@")) return [];
    // 候选按最新作品优先展示，提交和初次加入参考栏则按提示词中的首次引用排序。
    const selected: { reference: CreationReference; position: number }[] = [];
    for (const reference of references) {
        const token = canvasResourceMentionToken(reference);
        const tokenIndex = token.startsWith("@[") ? prompt.indexOf(token) : -1;
        const labelIndex = prompt.includes("@" + reference.label) ? prompt.search(visibleLabelPattern(reference.label)) : -1;
        if (tokenIndex < 0 && labelIndex < 0) continue;
        const position = tokenIndex < 0 ? labelIndex : labelIndex < 0 ? tokenIndex : Math.min(tokenIndex, labelIndex);
        selected.push({ reference, position });
    }
    return selected.sort((a, b) => a.position - b.position).map(({ reference }) => reference);
}

function visibleLabelPattern(label: string) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp("@" + escaped + (/\d$/u.test(label) ? "(?!\\d)" : ""), "gu");
}

export function reconcileCreationAttachmentLimit(attachments: CreationAttachment[], references: CreationReference[], maxReferences: number) {
    const limit = Math.max(0, Math.floor(maxReferences));
    if (attachments.length <= limit) return { attachments, removedReferences: [] as CreationReference[] };

    const nextAttachments = attachments.slice(0, limit);
    const removedAttachmentIds = new Set(attachments.slice(limit).map((attachment) => attachment.id));
    const removedReferences = references.filter((reference) => reference.attachmentId && removedAttachmentIds.has(reference.attachmentId));
    return { attachments: nextAttachments, removedReferences };
}

export function reconcileCreationAttachmentLimits(attachments: CreationAttachment[], references: CreationReference[], limits: CreationReferenceLimits, existingCount = 0) {
    const remaining = {
        image: Math.max(0, Math.floor(limits.maxImages)),
        video: Math.max(0, Math.floor(limits.maxVideos)),
        audio: Math.max(0, Math.floor(limits.maxAudios)),
    };
    // 换模型后可以暂时超限。只限制新加入的素材，原有素材由用户决定是否移除。
    const nextAttachments = attachments.filter((attachment, index) => {
        const kind = creationAttachmentKind(attachment);
        if (kind === "file") return index < existingCount;
        return remaining[kind]-- > 0 || index < existingCount;
    });
    if (nextAttachments.length === attachments.length) return { attachments, removedReferences: [] as CreationReference[] };

    const retainedIds = new Set(nextAttachments.map((attachment) => attachment.id));
    const removedReferences = references.filter((reference) => reference.attachmentId && !retainedIds.has(reference.attachmentId));
    return { attachments: nextAttachments, removedReferences };
}

export function removeCreationReferenceTokens(value: string, references: CreationReference[]) {
    return references.reduce((current, reference) => current.split(canvasResourceMentionToken(reference)).join("").replace(visibleLabelPattern(reference.label), ""), value);
}

export function replaceCreationAttachmentReference(prompt: string, attachments: CreationAttachment[], targetAttachmentId: string, replacement: CreationAttachment) {
    const targetIndex = attachments.findIndex((attachment) => attachment.id === targetAttachmentId);
    if (targetIndex < 0) throw new Error(translate("create.references.targetMissing"));
    if (replacement.id === targetAttachmentId) return { prompt, attachments };

    const currentReferences = buildCreationMentionReferences([], attachments);
    const targetReference = currentReferences.find((reference) => reference.attachmentId === targetAttachmentId);
    if (!targetReference) throw new Error(translate("create.references.mentionMissing"));

    const remainingAttachments = attachments.filter((attachment) => attachment.id !== targetAttachmentId && attachment.id !== replacement.id);
    const insertionIndex = Math.min(targetIndex, remainingAttachments.length);
    const nextAttachments = [...remainingAttachments.slice(0, insertionIndex), replacement, ...remainingAttachments.slice(insertionIndex)];
    const replacementReference = buildCreationMentionReferences([], nextAttachments).find((reference) => reference.attachmentId === replacement.id);
    if (!replacementReference) throw new Error(translate("create.references.replacementInvalid"));

    const targetToken = canvasResourceMentionToken(targetReference);
    const replacementToken = canvasResourceMentionToken(replacementReference);
    const normalizedPrompt = replaceVisibleReferenceLabel(prompt, targetReference.label, replacementToken);
    return {
        prompt: normalizedPrompt.split(targetToken).join(replacementToken),
        attachments: nextAttachments,
    };
}

export function displayCreationPrompt(prompt: string, references: CreationReference[]) {
    return references.reduce((value, reference) => value.split(canvasResourceMentionToken(reference)).join(`@${reference.label}`), prompt);
}

export function expandCreationPrompt(prompt: string, references: CreationReference[], attachments: CreationAttachment[] = []) {
    const visiblePrompt = displayCreationPrompt(prompt, references).trim();
    const implied = attachments.filter((item) => item.id.startsWith("history:") && !references.some((ref) => ref.attachmentId === item.id));
    if (!references.length && !implied.length) return visiblePrompt;

    const contexts: string[] = [];
    const mediaMappings: string[] = [];
    const counts = { image: 0, video: 0, audio: 0, file: 0 };
    const attachmentPositions = new Map(attachments.map((attachment) => [attachment.id, ++counts[creationAttachmentKind(attachment)]]));
    [...references, ...implied.map(attachmentReference)].forEach((reference) => {
        if (reference.attachmentId) {
            const position = attachmentPositions.get(reference.attachmentId);
            const kindLabel = reference.kind === "video" ? "视频" : reference.kind === "audio" ? "音频" : reference.kind === "text" ? "文件" : "图片";
            if (!position) throw new Error(`@${reference.label} 缺少对应的参考内容`);
            mediaMappings.push(`- @${reference.label}：参考${kindLabel} ${position}`);
            return;
        }
        if (reference.kind === "text" && reference.text) contexts.push(`【引用 @${reference.label}】\n${reference.text}`);
    });

    if (mediaMappings.length) contexts.push(`【资源对应关系】\n${mediaMappings.join("\n")}`);
    return [...contexts, `【创作要求】\n${visiblePrompt}`].filter(Boolean).join("\n\n");
}

function attachmentReference(attachment: CreationAttachment, index: number): CreationReference {
    const kind = creationAttachmentKind(attachment);
    const label = kind === "video" ? "视频" : kind === "audio" ? "音频" : kind === "file" ? "文件" : "图片";
    return {
        id: `upload:${attachment.id}`,
        nodeId: `upload:${attachment.id}`,
        kind: kind === "file" ? "text" : kind,
        label: attachment.id.startsWith("history:") ? attachment.name : `${label}${index + 1}`,
        title: attachment.id.startsWith("history:") ? attachment.name : translate("create.references.currentTitle"),
        previewUrl: attachment.previewUrl || ("dataUrl" in attachment ? attachment.dataUrl : attachment.url),
        storageKey: attachment.storageKey,
        active: true,
        attachmentId: attachment.id,
        mentionToken: `@[attachment:${attachment.id}]`,
    };
}

function replaceVisibleReferenceLabel(value: string, label: string, replacementToken: string) {
    const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return value.replace(new RegExp(`@${escapedLabel}(?=$|\\s|[,.!?;:，。！？；：、)\\]}】）])`, "gu"), replacementToken);
}
