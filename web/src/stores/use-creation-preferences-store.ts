import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { scopedLocalStorage } from "@/lib/user-scope";

export type CreationModePreference = "text" | "image" | "video";

export type CreationImagePreferences = {
    model?: string;
    imageParameters?: string;
    transparentBackground?: string;
    ratio?: string;
    quality?: string;
    imageResolution?: string;
    count?: string;
};

export type CreationVideoPreferences = {
    ratio?: string;
    seconds?: string;
    videoQuality?: string;
    count?: string;
    videoGenerateAudio?: string;
    videoWatermark?: string;
};

export type CreationComposerPreferences = {
    mode?: CreationModePreference;
    image?: CreationImagePreferences;
    video?: CreationVideoPreferences;
    imageByModel?: Record<string, CreationImagePreferences>;
    videoByModel?: Record<string, CreationVideoPreferences>;
};

type CreationPreferencesStore = {
    hydrated: boolean;
    preferences: CreationComposerPreferences;
    rememberMode: (mode: CreationModePreference) => void;
    rememberImageSettings: (model: string, settings: CreationImagePreferences) => void;
    rememberVideoSettings: (model: string, settings: CreationVideoPreferences) => void;
};

export const CREATION_PREFERENCES_STORE_KEY = "open_ai_canvas:creation_preferences";

function nonEmptyString(value: unknown): value is string {
    return typeof value === "string" && Boolean(value.trim());
}

function normalizeImagePreferences(value: unknown): CreationImagePreferences | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const raw = value as Record<string, unknown>;
    const preferences = {
        ...(nonEmptyString(raw.model) ? { model: raw.model } : {}),
        ...(nonEmptyString(raw.imageParameters) ? { imageParameters: raw.imageParameters } : {}),
        ...(raw.transparentBackground === "true" || raw.transparentBackground === "false" ? { transparentBackground: raw.transparentBackground } : {}),
        ...(nonEmptyString(raw.ratio) ? { ratio: raw.ratio } : {}),
        ...(nonEmptyString(raw.quality) ? { quality: raw.quality } : {}),
        ...(nonEmptyString(raw.imageResolution) ? { imageResolution: raw.imageResolution } : {}),
        ...(nonEmptyString(raw.count) ? { count: raw.count } : {}),
    };
    return Object.keys(preferences).length ? preferences : undefined;
}

function normalizeVideoPreferences(value: unknown): CreationVideoPreferences | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const raw = value as Record<string, unknown>;
    const preferences = {
        ...(nonEmptyString(raw.ratio) ? { ratio: raw.ratio } : {}),
        ...(nonEmptyString(raw.seconds) ? { seconds: raw.seconds } : {}),
        ...(nonEmptyString(raw.videoQuality) ? { videoQuality: raw.videoQuality } : {}),
        ...(nonEmptyString(raw.count) ? { count: raw.count } : {}),
        ...(raw.videoGenerateAudio === "true" || raw.videoGenerateAudio === "false" ? { videoGenerateAudio: raw.videoGenerateAudio } : {}),
        ...(raw.videoWatermark === "true" || raw.videoWatermark === "false" ? { videoWatermark: raw.videoWatermark } : {}),
    };
    return Object.keys(preferences).length ? preferences : undefined;
}

function modelPreferences<T>(value: unknown, normalize: (settings: unknown) => T | undefined) {
    const entries: Record<string, T> = {};
    if (value && typeof value === "object" && !Array.isArray(value)) {
        for (const [model, settings] of Object.entries(value)) {
            const normalized = normalize(settings);
            if (model && normalized) entries[model] = normalized;
        }
    }
    return entries;
}

export function normalizeCreationComposerPreferences(value: unknown): CreationComposerPreferences {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const raw = value as Record<string, unknown>;
    const image = normalizeImagePreferences(raw.image);
    const video = normalizeVideoPreferences(raw.video);
    const imageByModel = modelPreferences(raw.imageByModel, normalizeImagePreferences);
    const videoByModel = modelPreferences(raw.videoByModel, normalizeVideoPreferences);
    return {
        ...(raw.mode === "text" || raw.mode === "image" || raw.mode === "video" ? { mode: raw.mode } : {}),
        ...(image ? { image } : {}),
        ...(video ? { video } : {}),
        ...(Object.keys(imageByModel).length ? { imageByModel } : {}),
        ...(Object.keys(videoByModel).length ? { videoByModel } : {}),
    };
}

export const useCreationPreferencesStore = create<CreationPreferencesStore>()(
    persist(
        (set) => ({
            hydrated: false,
            preferences: {},
            rememberMode: (mode) => set((state) => ({ preferences: { ...state.preferences, mode } })),
            rememberImageSettings: (model, settings) => {
                if (!model) return;
                set(({ preferences }) => ({ preferences: { ...preferences, imageByModel: { ...preferences.imageByModel, [model]: { ...imagePreferences(preferences, model), ...settings } } } }));
            },
            rememberVideoSettings: (model, settings) => {
                if (!model) return;
                set(({ preferences }) => ({ preferences: { ...preferences, videoByModel: { ...preferences.videoByModel, [model]: { ...videoPreferences(preferences, model), ...settings } } } }));
            },
        }),
        {
            name: CREATION_PREFERENCES_STORE_KEY,
            storage: createJSONStorage(() => scopedLocalStorage),
            partialize: (state) => ({ preferences: state.preferences }),
            merge: (persisted, current) => {
                const stored = (persisted || {}) as Partial<CreationPreferencesStore>;
                return { ...current, preferences: normalizeCreationComposerPreferences(stored.preferences) };
            },
            onRehydrateStorage: () => () => {
                useCreationPreferencesStore.setState({ hydrated: true });
            },
        },
    ),
);

export function imagePreferences(preferences: CreationComposerPreferences, model: string) {
    return preferences.imageByModel?.[model] ?? (preferences.image?.model && preferences.image.model !== model ? undefined : preferences.image);
}

export function videoPreferences(preferences: CreationComposerPreferences, model: string) {
    return preferences.videoByModel?.[model] ?? preferences.video;
}
