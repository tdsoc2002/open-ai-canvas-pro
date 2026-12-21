import { expect, test } from "bun:test";
import type { LogicalModelQuote, ModelQuoteRequest } from "@/services/api/logical-models";
import type { CanvasNodeData } from "@/types/canvas";
import { installAdminDom } from "../helpers/admin-dom";

installAdminDom("http://localhost/teams/team-a/canvas/board");
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider, notifyManager, onlineManager } = await import("@tanstack/react-query");
notifyManager.setScheduler(queueMicrotask);
const { CanvasVideoDraftActions } = await import("@/components/canvas/canvas-video-draft-actions");
const { specFromConfig } = await import("@/lib/canvas/generation-contract");
const { defaultModelCapabilityConfig } = await import("@/lib/model-capabilities");
const { bindWorkspaceMembership, setActiveUserScope } = await import("@/lib/user-scope");
const { apiClient } = await import("@/services/api/request");
const { createModelChannel, defaultConfig, encodeChannelModel } = await import("@/stores/use-config-store");
const { useUserStore } = await import("@/stores/use-user-store");
const { CanvasNodeType } = await import("@/types/canvas");

test("团队样片成片面板按原渠道和当前档位报价，切换、重报和离线时不能提交旧报价", async () => {
    setActiveUserScope("user-a");
    bindWorkspaceMembership("member-a");
    useUserStore.setState((state) => ({ features: { ...state.features, creditsEnabled: true } }));
    const key = "seedance-2.5";
    const protocol = "volcengine-ark-seedance-25";
    const channel = (id: string, finalResolutions: string[]) => {
        const capabilityConfig = defaultModelCapabilityConfig(protocol, key);
        capabilityConfig.video!.draft = { resolution: "480p", finalResolutions };
        capabilityConfig.video!.resolutions = ["480p", "720p", "1080p", "4k"];
        return createModelChannel({
            id,
            scope: "system",
            interfaceType: protocol,
            models: [key],
            modelCosts: [{ model: key, protocol, capability: "video", billingMode: "per_second", unitPriceMicrocredits: 1, capabilityConfig }],
        });
    };
    const primary = channel("a", ["1080p", "4k"]);
    const secondary = channel("b", ["720p"]);
    const model = encodeChannelModel(primary.id, key);
    const config = { ...defaultConfig, channels: [primary, secondary], model, videoModel: model };
    const generationSpec = specFromConfig("video", "样片", config);
    const node: CanvasNodeData = { id: "clip", type: CanvasNodeType.Video, title: "样片", position: { x: 0, y: 0 }, width: 320, height: 180, metadata: { generationSpec, model, videoDraftStage: "draft_ready", videoDraftSourceTaskId: "draft" } };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const host = document.createElement("div");
    const root = createRoot(host);
    const submissions: string[] = [];
    const render = (open: boolean, channels = config.channels, flat = model) =>
        act(async () => {
            const selected = { ...node, metadata: { ...node.metadata, model: flat } };
            root.render(
                <QueryClientProvider client={client}>
                    <CanvasVideoDraftActions open={open} running={false} locked={false} config={{ ...config, channels }} node={selected} canvasId="board" onOpenChange={() => {}} onGenerate={(value) => submissions.push(value)} />
                </QueryClientProvider>,
            );
        });
    const submit = () => host.querySelector<HTMLButtonElement>('[data-slot="submit-button"]');
    const cost = () => host.querySelector('[data-slot="submit-cost"]')?.textContent;
    const click = (label: string) => act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === label)!.click());
    const pending: Array<{ request: ModelQuoteRequest; url?: string; member: unknown; signal?: { aborted: boolean }; resolve: (quote: LogicalModelQuote) => void; reject: (reason: Error) => void }> = [];
    const adapter = apiClient.defaults.adapter;
    apiClient.defaults.adapter = async (cfg) => {
        const result = Promise.withResolvers<LogicalModelQuote>();
        pending.push({ request: JSON.parse(cfg.data), url: cfg.url, member: cfg.headers.get("X-Canvas-Expected-Membership"), signal: cfg.signal, ...result });
        return { config: cfg, status: 200, statusText: "OK", headers: {}, data: { code: 0, data: { quote: await result.promise } } };
    };
    const quote: LogicalModelQuote = {
        logicalModelId: "",
        billingMode: "token",
        quantity: 1,
        amountMicrocredits: 12_340_000,
        estimated: true,
        referenceVideo: { count: 1, billed: true, generatedSeconds: 5, referenceSeconds: 4.1, billedSeconds: 0, estimated: false },
    };
    try {
        await render(false);
        expect(pending).toHaveLength(0);
        await render(true);
        expect(pending[0]).toMatchObject({
            url: "/teams/team-a/workspace/model-catalog/quote",
            member: "member-a",
            request: { channelId: "a", modelKey: key, canvasId: "board", videoDraftSourceTaskId: "draft", intent: { capability: "video", options: { vquality: "1080p" } } },
        });
        expect(submit()?.disabled).toBe(true);
        await click("4K");
        expect(pending[0].signal?.aborted).toBe(true);
        expect(pending[1].request.intent.options?.vquality).toBe("4k");
        await act(async () => pending[0].resolve(quote));
        expect(submit()?.disabled).toBe(true);
        expect(cost()).not.toContain("12.34");
        await act(async () => pending[1].reject(new Error("当前档位尚未配置")));
        expect(host.querySelector('[role="alert"]')).toBeTruthy();
        expect(submit()?.disabled).toBe(true);
        await click("重新报价");
        expect(pending[2].request).toEqual(pending[1].request);
        await act(async () => pending[2].resolve(quote));
        expect(cost()).toBe("≈12.34");
        expect(submit()?.title).toContain("参考视频 4.1 秒");
        expect(submit()?.title).toContain("可能补扣或退回差额");
        expect(submit()?.disabled).toBe(false);
        expect(submissions).toEqual([]);
        await act(async () => submit()!.click());
        expect(submissions).toEqual(["4k"]);

        await render(false);
        onlineManager.setOnline(false);
        await render(true);
        expect(submit()?.disabled).toBe(true);
        expect(cost()).not.toContain("12.34");
        await act(async () => onlineManager.setOnline(true));
        await act(async () => pending[3].resolve({ ...quote, amountMicrocredits: 14_000_000 }));
        expect(cost()).toBe("≈14.00");

        await render(true, config.channels, encodeChannelModel(secondary.id, key));
        expect(submit()?.textContent).toContain("4K");
        await render(true, config.channels, "");
        expect(submit()?.textContent).toContain("4K");
        await render(true, [{ ...primary, enabled: false }, secondary]);
        expect(submit()).toBeNull();
        expect(pending).toHaveLength(4);
        await render(true, [secondary]);
        expect(submit()).toBeNull();
        expect(pending).toHaveLength(4);

        bindWorkspaceMembership("member-b");
        await render(true);
        expect(pending[4].member).toBe("member-b");
        expect(submit()?.disabled).toBe(true);
        expect(cost()).not.toContain("14.00");
        await act(async () => pending[4].resolve({ ...quote, amountMicrocredits: 0, estimated: false }));
        expect(cost()).toBe("0.00");
        expect(submit()?.disabled).toBe(false);
    } finally {
        await act(async () => root.unmount());
        onlineManager.setOnline(true);
        client.clear();
        apiClient.defaults.adapter = adapter;
    }
});
