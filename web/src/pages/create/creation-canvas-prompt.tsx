import { App } from "antd";
import { useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { ArrowUp, LoaderCircle } from "@/components/ui/icons";
import { useAuthEntry } from "@/hooks/use-auth-entry";
import { AGENT_PROMPT_MAX_CHARS, agentModifierShortcut, agentTextLength } from "@/lib/canvas/agent-outbox";
import { preloadWorkspaceRoute } from "@/lib/workspace-route-modules";
import { workspacePath } from "@/lib/workspace-routes";
import { trackSiteTrafficAction } from "@/services/site-traffic";
import { hasRemoteUserDataSyncSession } from "@/services/user-data-sync";
import { canvasDraftNavigationState, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { selectAgentName, useAppearanceStore } from "@/stores/use-appearance-store";
import { useGlobalAgentStore } from "@/stores/use-global-agent-store";
import { useUserStore } from "@/stores/use-user-store";

export function CreationCanvasPrompt() {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const { openAuth } = useAuthEntry();
    const navigate = useNavigate();
    const agentName = useAppearanceStore(selectAgentName);
    const [draft, setDraft] = useState("");
    const [launching, setLaunching] = useState(false);
    const launchLock = useRef(false);
    const limitHintId = useId();
    const prompt = draft.trim();
    const overLimit = agentTextLength(prompt) > AGENT_PROMPT_MAX_CHARS;
    const placeholder = t("create.agentEntry.canvasPromptPlaceholder", { agentName });
    const submitLabel = t("create.agentEntry.canvasPromptSubmit");

    const submit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!prompt || overLimit || launchLock.current) return;
        if (!useUserStore.getState().user) {
            openAuth();
            return;
        }
        if (!hasRemoteUserDataSyncSession()) {
            void message.error(t("create.agentEntry.sessionNotReady"));
            return;
        }
        const canvas = useCanvasStore.getState();
        if (!canvas.hydrated) {
            void message.error(t("create.agentEntry.canvasRestoring"));
            return;
        }

        launchLock.current = true;
        setLaunching(true);
        try {
            const canvasId = canvas.createDraftProject(t("create.agentEntry.canvasTitle", { agentName }));
            trackSiteTrafficAction("new_canvas");
            navigate(workspacePath(`/canvas/${encodeURIComponent(canvasId)}`), { state: canvasDraftNavigationState(canvasId) });
            useGlobalAgentStore.getState().requestPrefill({ text: prompt, target: { canvasId }, autoSubmit: true, startNewConversation: true });
        } catch (error) {
            launchLock.current = false;
            setLaunching(false);
            void message.error(error instanceof Error ? error.message : t("create.agentEntry.startFailed"));
        }
    };

    return (
        <form className="creation-canvas-prompt" onSubmit={submit} aria-label={t("create.agentEntry.region", { agentName })} aria-busy={launching}>
            <div className="creation-canvas-prompt-field">
                <textarea
                    rows={1}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onFocus={() => preloadWorkspaceRoute("/canvas")}
                    onKeyDown={(event) => {
                        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                        event.preventDefault();
                        event.currentTarget.form?.requestSubmit();
                    }}
                    aria-label={placeholder}
                    aria-describedby={overLimit ? limitHintId : undefined}
                    aria-invalid={overLimit || undefined}
                    placeholder={placeholder}
                    readOnly={launching}
                />
                <button type="submit" disabled={!prompt || overLimit || launching} aria-label={submitLabel} title={`${submitLabel} · ${agentModifierShortcut("Enter")}`}>
                    {launching ? <LoaderCircle className="motion-safe:animate-spin" aria-hidden /> : <ArrowUp aria-hidden />}
                </button>
            </div>
            {overLimit ? (
                <p id={limitHintId} role="status">
                    {t("create.agentEntry.canvasPromptLimit", { count: AGENT_PROMPT_MAX_CHARS })}
                </p>
            ) : null}
        </form>
    );
}
