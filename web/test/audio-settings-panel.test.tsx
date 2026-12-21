import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AudioSettingsPanel } from "../src/components/audio-settings-panel";
import { buildNodeConfig } from "../src/components/canvas/canvas-node-prompt-config";
import { canvasThemes } from "../src/lib/canvas-theme";
import { createModelChannel, defaultConfig } from "../src/stores/use-config-store";
import { readNodeGenerationSpec, specFromConfig, synchronizeGenerationSpec } from "../src/lib/canvas/generation-contract";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";
import { canvasAudioSource } from "../src/lib/audio-generation";
import { buildGenerationConfig } from "../src/lib/canvas/canvas-project-generation";
import { backendProviderConfig } from "../src/services/api/generation-task";
import { canvasConnectionError } from "../src/lib/canvas/canvas-connection-policy";

const theme = Object.values(canvasThemes)[0];
const config = {
    ...defaultConfig,
    interfaceType: "doubao-streaming-tts",
    model: "seed-audio-1.0",
    audioModel: "seed-audio-1.0",
    channels: [createModelChannel({ id: "doubao", models: ["seed-audio-1.0"], interfaceType: "doubao-streaming-tts" })],
    audioVoice: "",
    audioSpeed: "",
};

function taskAudioConfig(speedSupported = true) {
    const audio = {
        referenceEncoding: "audio-tasks",
        maxImages: 1,
        maxAudios: 3,
        maxReferences: 3,
        formats: ["mp3", "wav"],
        formatDefault: "wav",
        speedSupported,
        ...(speedSupported ? { speedMin: 0.5, speedMax: 2 } : {}),
    };
    const channel = createModelChannel({
        id: "td",
        scope: "system",
        models: [config.model],
        modelCosts: [{ model: config.model, capability: "audio", protocol: "tack2ai-audio-tasks", billingMode: "fixed_request", unitPriceMicrocredits: 1, capabilityConfig: { version: 1, audio } }],
    });
    const model = `td::${config.model}`;
    return { ...config, model, audioModel: model, audioModels: [model], models: [model], channels: [channel] };
}

describe("canvas audio settings", () => {
    test("异步音频切换模型后，面板、节点和任务按新目录处理格式与语速", () => {
        for (const [speedSupported, oldSpeed, expectedSpeed] of [
            [false, "1.25", ""],
            [true, "3", ""],
            [true, "1.25", "1.25"],
        ] as const) {
            const td = taskAudioConfig(speedSupported);
            const node = { id: "audio", type: CanvasNodeType.Audio, title: "", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { model: td.model, audioVoice: "alloy", audioInstructions: "轻声", audioFormat: "pcm", audioSpeed: oldSpeed } };
            const expected = { audioVoice: "", audioInstructions: "", audioFormat: "wav", audioSpeed: expectedSpeed };
            const ui = buildNodeConfig(td, node, "audio", { capability: "audio" });
            const input = buildGenerationConfig(td, node, "audio");
            expect(ui).toMatchObject(expected);
            expect(input).toMatchObject(expected);
            expect(backendProviderConfig(input, "audio")).toMatchObject(expected);
            expect(canvasAudioSource({ ...ui, audioMode: "auto" }, ["音频1"]).showSpeed).toBe(speedSupported);
            const html = renderToStaticMarkup(<AudioSettingsPanel config={{ ...ui, audioMode: "unified_edit" }} referenceAudioLabels={["音频1"]} theme={theme} onConfigChange={() => {}} />);
            expect(html.includes('aria-label="自定义语速"')).toBe(speedSupported);
            expect(html).not.toContain("不使用语速倍率参数");
            expect(html).not.toContain("上方角色");
            expect(html).not.toContain("PCM");
        }
    });
    test("异步音频允许参考图或参考音频，不能接入会注入独立音色的角色卡", () => {
        const td = taskAudioConfig();
        const target = { id: "target", type: CanvasNodeType.Audio, title: "", position: { x: 0, y: 0 }, width: 100, height: 100 };
        const nodes: CanvasNodeData[] = [target, { ...target, id: "voice" }, { ...target, id: "image", type: CanvasNodeType.Image }, { ...target, id: "character", type: CanvasNodeType.Image, metadata: { workflowKind: "character" } }];
        const edge = (fromNodeId: string) => ({ id: fromNodeId, fromNodeId, toNodeId: "target" });
        expect(canvasConnectionError(td, nodes, [], edge("image"))).toBe("");
        expect(canvasConnectionError(td, nodes, [], edge("voice"))).toBe("");
        expect(canvasConnectionError(td, nodes, [edge("image")], edge("voice"))).toContain("不能同时");
        expect(canvasConnectionError(td, nodes, [], edge("character"))).toContain("角色");
    });
    test("异步音频连接数量跟随当前模型的音频、图片和总数上限", () => {
        const target = { id: "target", type: CanvasNodeType.Audio, title: "", position: { x: 0, y: 0 }, width: 100, height: 100 };
        const voices = Array.from({ length: 7 }, (_, i) => ({ ...target, id: `voice-${i}` }));
        const nodes = [target, ...voices, { ...target, id: "pic", type: CanvasNodeType.Image }];
        const edges = voices.map(({ id }) => ({ id, fromNodeId: id, toNodeId: target.id }));
        for (const [maxAudios, maxReferences] of [
            [6, 7],
            [1, 1],
            [3, 2],
        ]) {
            const td = taskAudioConfig();
            const profile = td.channels[0].modelCosts![0].capabilityConfig!.audio!;
            Object.assign(profile, { maxImages: 0, maxAudios, maxReferences });
            const limit = Math.min(maxAudios, maxReferences);
            expect(canvasConnectionError(td, nodes, edges.slice(0, limit - 1), edges[limit - 1])).toBe("");
            expect(canvasConnectionError(td, nodes, edges.slice(0, limit), edges[limit])).toContain("最多");
            expect(canvasConnectionError(td, nodes, [], { fromNodeId: "pic", toNodeId: target.id })).toContain("不支持参考图");
        }
    });
    test("TD audio tasks expose format and speed without unsupported speaker controls", () => {
        const asyncAudio = {
            ...config,
            interfaceType: "tack2ai-audio-tasks",
            channels: [createModelChannel({ id: "td", models: [config.model], interfaceType: "tack2ai-audio-tasks" })],
        };
        const html = renderToStaticMarkup(<AudioSettingsPanel config={asyncAudio} theme={theme} onConfigChange={() => {}} />);
        expect(html).toContain('aria-label="音频格式"');
        expect(html).toContain('aria-label="自定义语速"');
        expect(html).not.toContain('aria-label="渠道音色 ID"');
        expect(html).not.toContain('aria-label="声音指令"');
        expect(canvasAudioSource({ ...asyncAudio, audioMode: "unified_edit" }, []).label).toBe("待连接参考音频");
    });
    function renderWithStaleBinding(active: typeof config) {
        return renderToStaticMarkup(
            <AudioSettingsPanel
                config={{ ...active, audioMode: "unified_edit", audioVoiceBindings: [{ characterNodeId: "c", audioNodeId: "removed" }] }}
                referenceAudioLabels={["音频1"]}
                references={[
                    { id: "c", nodeId: "c", kind: "character", title: "角色", label: "角色1", active: true },
                    { id: "a", nodeId: "a", kind: "audio", title: "声音", label: "音频1", active: true },
                ]}
                onBindingsChange={() => {}}
                theme={theme}
                onConfigChange={() => {}}
            />,
        );
    }
    test("切换到异步音频后不再显示旧角色的音色绑定", () => {
        const html = renderWithStaleBinding(taskAudioConfig());
        expect(html).not.toContain("角色音色对应");
        expect(html).not.toContain("上方角色");
        expect(html).toContain('aria-label="自定义语速"');
    });
    test("stale voice bindings remain recoverable without crashing", () => {
        const html = renderWithStaleBinding(config);
        expect(html).toContain("引用已失效");
        expect(html).not.toContain("试听 removed");
    });
    test("summarizes the effective mode and reference voice source", () => {
        expect(canvasAudioSource({ ...config, audioMode: "auto" }, ["音频1"]).label).toBe("参考音色：音频1");
        expect(canvasAudioSource({ ...config, audioMode: "unified_edit" }, ["音频1", "音频2"]).label).toBe("参考音色：2 段");
        expect(canvasAudioSource({ ...config, audioMode: "tts" }, ["音频1"]).label).toBe("文本朗读");
        expect(canvasAudioSource({ ...config, audioMode: "unified_edit" }, []).label).toBe("配音待选音色");
    });
    test("reference voice mode explains the source and hides unused voice and speed inputs", () => {
        const html = renderToStaticMarkup(<AudioSettingsPanel config={{ ...config, audioMode: "unified_edit" }} referenceAudioLabels={["音频1"]} theme={theme} onConfigChange={() => {}} />);
        expect(html).toContain("当前使用参考音色");
        expect(html).toContain("音频1");
        expect(html).not.toContain('aria-label="豆包音色 ID"');
        expect(html).not.toContain('aria-label="自定义语速"');
        expect(html).toContain('aria-label="音频格式"');
    });
    test("renders Doubao voice input and prompt guidance without unsupported controls", () => {
        const html = renderToStaticMarkup(<AudioSettingsPanel config={config} theme={theme} onConfigChange={() => {}} />);
        expect(html).toContain('aria-label="豆包音色 ID"');
        expect(html).toContain("豆包提示词写法");
        expect(html).toContain("@Audio1");
        expect(html).toContain("1x 为正常语速");
        expect(html).not.toContain('aria-label="声音指令"');
    });

    test("keeps explicit empty node voice instead of inheriting global voice", () => {
        const global = { ...config, audioVoice: "global-speaker" };
        const node = { id: "audio", type: CanvasNodeType.Audio, metadata: { audioVoice: "" } } as CanvasNodeData;
        expect(buildNodeConfig(global, node, "audio", { capability: "audio" }).audioVoice).toBe("");
        expect(buildNodeConfig(global, { ...node, metadata: {} }, "audio", { capability: "audio" }).audioVoice).toBe("global-speaker");
        const edited = synchronizeGenerationSpec({ ...node, metadata: { audioVoice: "old-speaker" } }, { audioVoice: "" });
        expect(readNodeGenerationSpec(edited)?.options.audioVoice).toBe("");
        expect(buildNodeConfig(global, edited, "audio", { capability: "audio" }).audioVoice).toBe("");
        expect(specFromConfig("audio", "你好", config).options.audioVoice).toBe("");
    });
});
