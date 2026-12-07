import { useState } from "react";
import { scopedStorageKey } from "@/lib/user-scope";

const budgetFields = {
    maxCredits: { defaultValue: "200", min: 1, max: 1_000_000 },
    maxGenerationTasks: { defaultValue: "0", min: 0, max: Number.MAX_SAFE_INTEGER },
    maxVideoSeconds: { defaultValue: "0", min: 0, max: Number.MAX_SAFE_INTEGER },
};

export function useAgentBudgetPreference(userId: string | undefined, field: keyof typeof budgetFields, onSaveError: () => void) {
    const key = userId ? scopedStorageKey(`canvas.agent.budget:${field}`, userId) : "";
    const { defaultValue, min, max } = budgetFields[field];
    const [value, setValue] = useState(() => {
        if (!key) return defaultValue;
        try {
            return window.localStorage.getItem(key) ?? defaultValue;
        } catch {
            return defaultValue;
        }
    });

    const update = (next: string) => {
        setValue(next);
        const amount = Number(next);
        if (!key || !Number.isSafeInteger(amount) || amount < min || amount > max) return;
        try {
            window.localStorage.setItem(key, String(amount));
        } catch {
            onSaveError();
        }
    };

    return [value, update] as const;
}
