import { describe, expect, test } from "bun:test";
import { doubaoAudioVoiceOptions, isDoubaoAudioConfig, normalizeAudioSpeedValue, normalizeAudioVoiceForConfig, normalizeAudioVoiceValue, tack2aiAudioNodeParameters } from "../src/lib/audio-generation";

const config = (protocol: string) =>
    ({
        provider: "custom",
        model: "models/index-tts",
        audioModel: "models/index-tts",
        apiKey: "",
        baseUrl: "",
        channels: [{ models: ["index-tts"], modelCosts: [], interfaceType: protocol, baseUrl: "", apiKey: "" }],
    }) as any;

describe("audio speed normalization", () => {
    test("uses normal speed for missing or blank values", () => {
        for (const value of ["", "   ", undefined, null, "invalid"]) {
            expect(normalizeAudioSpeedValue(value as any)).toBe("1");
        }
    });

    test("preserves explicit speeds and clamps numeric limits", () => {
        expect(normalizeAudioSpeedValue("0.8")).toBe("0.8");
        expect(normalizeAudioSpeedValue("1")).toBe("1");
        expect(normalizeAudioSpeedValue("1.25")).toBe("1.25");
        expect(normalizeAudioSpeedValue("0")).toBe("0.25");
        expect(normalizeAudioSpeedValue("5")).toBe("4");
    });
});

describe("audio voice protocol handling", () => {
    test("keeps custom voice identifiers for non-OpenAI channels", () => {
        expect(normalizeAudioVoiceValue("voice_001")).toBe("voice_001");
    });

    test("does not invent an OpenAI voice for the Tack2AI protocol", () => {
        const tack2ai = config("tack2ai-audio");
        expect(normalizeAudioVoiceForConfig(tack2ai, "")).toBe("");
        expect(normalizeAudioVoiceForConfig(tack2ai, "alloy")).toBe("alloy");
        expect(normalizeAudioVoiceForConfig(tack2ai, "voice_001")).toBe("voice_001");
    });

    test("TD audio tasks retain format and speed without inheriting a speaker or instructions", () => {
        const task = config("tack2ai-audio-tasks");
        const node = { audioVoice: "alloy", audioInstructions: "轻声", audioSpeed: "1.25", audioFormat: "mp3" };
        expect(normalizeAudioVoiceForConfig(task, "")).toBe("");
        expect(normalizeAudioVoiceForConfig(task, node.audioVoice)).toBe("");
        expect(tack2aiAudioNodeParameters(task, task.model, node)).toEqual({ ...node, audioVoice: "", audioInstructions: "" });
        expect(tack2aiAudioNodeParameters(config("tack2ai-audio"), task.model, node)).toEqual(node);
    });

    test("uses provider-specific Doubao defaults instead of OpenAI alloy", () => {
        const doubao = { ...config("doubao-streaming-tts"), model: "seed-audio-1.0", audioModel: "seed-audio-1.0" } as any;
        expect(isDoubaoAudioConfig(doubao)).toBe(true);
        expect(normalizeAudioVoiceForConfig(doubao, "alloy")).toBe("");
    });

    test("lists every official Doubao 1.0 voice in Chinese", () => {
        const values = doubaoAudioVoiceOptions.map((item) => item.value);
        expect(doubaoAudioVoiceOptions).toHaveLength(103);
        expect(new Set(values).size).toBe(values.length);
        expect(values).toContain("zh_female_shuangkuaisisi_moon_bigtts");
        expect(values).toContain("zh_female_yueyunv_mars_bigtts");
        expect(values).toContain("zh_male_qingcang_mars_bigtts");
        expect(values).not.toContain("zh_female_vv_uranus_bigtts");
        expect(values).not.toContain("zh_female_xiaohe_uranus_bigtts");
        expect(doubaoAudioVoiceOptions.every((item) => /[\u4e00-\u9fff]/.test(item.label) && /[\u4e00-\u9fff]/.test(item.scene))).toBe(true);
    });

    test("preserves manually entered official Doubao speaker IDs", () => {
        const doubao = { ...config("doubao-streaming-tts"), model: "seed-audio-1.0", audioModel: "seed-audio-1.0" } as any;
        expect(normalizeAudioVoiceForConfig(doubao, "zh_male_custom_official_speaker")).toBe("zh_male_custom_official_speaker");
    });
});
