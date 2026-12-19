import { useLayoutEffect, useMemo, useState } from "react";
import type { Asset } from "@/stores/use-asset-store";
import type { CreationAttachment } from "./creation-assets";
import { creationHistoryIndex, type ContextPlan } from "./creation-context";
import { selectedCreationReferences } from "./creation-references";
import type { CreationConversation, CreationMode } from "./creation-types";

export function useCreationContext(conversation: CreationConversation | undefined, scope: string, assets: Asset[], mode: CreationMode, prompt: string) {
    const history = useMemo(() => creationHistoryIndex(conversation?.messages || [], assets), [conversation?.messages, assets]);
    const [independent, setIndependent] = useState(false);
    const [plan, setPlan] = useState<ContextPlan | null>(null);
    const [excluded, setExcluded] = useState<string[]>([]);
    const [draft, setAttachments] = useState<CreationAttachment[]>([]);
    useLayoutEffect(() => {
        setIndependent(false);
        setPlan(null);
        setExcluded([]);
        setAttachments([]);
    }, [conversation?.id, scope]);

    const historyReferences = useMemo(() => history.entries.map((entry) => ({ ...entry.reference, mentionGroup: "本次对话" })).reverse(), [history]);
    const mentionPrompt = prompt.includes("@") ? prompt : "";
    const explicit = useMemo(() => selectedCreationReferences(mentionPrompt, historyReferences), [mentionPrompt, historyReferences]);
    const pinned = useMemo(() => history.entries.filter((entry) => entry.pinned && !independent && !excluded.includes(entry.reference.id) && !(mode === "image" && entry.reference.kind === "video")), [history, independent, excluded, mode]);
    const attachments = useMemo(() => {
        // 手动标记、固定项和本次解析只决定引用身份。排序和视频帧用途以用户在轨道上的修改为准。
        const ids = new Set([...explicit.map((ref) => ref.id), ...pinned.map((entry) => entry.reference.id), ...(plan?.ids || [])]);
        const manualKeys = new Set(draft.filter((item) => !item.id.startsWith("history:")).map((item) => item.storageKey));
        const merged = draft.filter((item) => !item.id.startsWith("history:") || (ids.has(item.id) && !manualKeys.has(item.storageKey)));
        const sources = new Map(history.entries.map((entry) => [entry.reference.id, entry.attachment]));
        for (const id of ids) {
            const source = sources.get(id);
            if (source && !merged.some((item) => item.id === source.id || item.storageKey === source.storageKey)) merged.push(source);
        }
        return merged;
    }, [draft, explicit, history, pinned, plan]);
    const needsContext = !independent && !plan && mode !== "text" && !attachments.length && !explicit.length && !excluded.length && history.hasResult;

    function exclude(ids: string[]) {
        setExcluded((current) => [...new Set([...current, ...ids.filter((id) => id.startsWith("history:"))])]);
        setPlan((current) => current && { ...current, ids: current.ids.filter((id) => !ids.includes(id)) });
    }

    function resetTurn() {
        setPlan(null);
        setExcluded([]);
        setAttachments([]);
    }

    return { history, historyReferences, attachments, setAttachments, independent, setIndependent, plan, setPlan, needsContext, pinnedIds: pinned.map((entry) => entry.reference.id), exclude, setExcluded, resetTurn };
}
