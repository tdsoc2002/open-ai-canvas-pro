import { useMemo, useState } from "react";
import { readCanvasToolPreference, writeCanvasToolPreference } from "@/lib/canvas/canvas-tool-preferences";
import { getActiveUserScope } from "@/lib/user-scope";

export function useCanvasToolPreference(name: string, model?: string) {
    const scope = getActiveUserScope();
    const key = JSON.stringify([scope, name, model]);
    const stored = useMemo(() => (model === "" ? null : readCanvasToolPreference(name, model)), [name, model, scope]);
    const [choices, setChoices] = useState<Record<string, string>>({});
    function select(next: string) {
        setChoices((current) => ({ ...current, [key]: next }));
        if (model !== "") writeCanvasToolPreference(name, next, model);
    }
    return [choices[key] ?? stored, select] as const;
}
