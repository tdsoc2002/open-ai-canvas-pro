import { afterAll, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { CanvasNodeData } from "../src/types/canvas";
import { mediaDimensions } from "../src/lib/canvas/canvas-media-versions";

// 图片加载失败不再留下透明空白：先强制重签一次原图地址自动重试，仍失败才显示「重新加载」。
const dom = new Window({ url: "http://localhost/" });
const failingUrls = new Set<string>();
const startedUrls: string[] = [];
class FakeImage {
    onload: ((event: Event) => void) | null = null;
    onerror: (() => void) | null = null;
    decoding = "async";
    complete = false;
    naturalWidth = 0;
    naturalHeight = 0;
    private current = "";
    get src() {
        return this.current;
    }
    set src(value: string) {
        startedUrls.push(value);
        this.current = value;
        queueMicrotask(() => {
            if (failingUrls.has(value)) return this.onerror?.();
            this.complete = true;
            this.naturalWidth = 1824;
            this.naturalHeight = 1024;
            this.onload?.(new Event("load"));
        });
    }
    removeAttribute() {}
    decode() {
        return Promise.resolve();
    }
}
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    SVGElement: dom.SVGElement,
    MouseEvent: dom.MouseEvent,
    Image: FakeImage,
    localStorage: dom.localStorage,
    sessionStorage: dom.sessionStorage,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
})) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { apiClient } = await import("../src/services/api/request");
const { getDisplayImageAccess } = await import("../src/services/api/resources");
const { ImageContent, RetainedCanvasImage, useNodeResourceUrl } = await import("../src/components/canvas/canvas-node-media-content");
const { CanvasNodeActionContext } = await import("../src/components/canvas/canvas-node-action-context");
const { CanvasImageFocusContext, useCanvasImageFocus, useCanvasImageOriginal } = await import("../src/components/canvas/use-canvas-image-focus");
const { prepareCanvasImage } = await import("../src/services/canvas-image-loader");
const { finishImageUploadPreview, registerUploadPreview } = await import("../src/services/canvas-upload-preview");
const { CanvasNodeType } = await import("../src/types/canvas");
const { canvasThemes } = await import("../src/lib/canvas-theme");

const accessRequests: unknown[] = [];
let nextAccessUrl = "https://cdn.example.com/fresh.png";
const previousAdapter = apiClient.defaults.adapter;
apiClient.defaults.adapter = async (config) => {
    const payload = JSON.parse(String(config.data || "[]")) as Array<{ resourceId: string; variant: string }>;
    accessRequests.push(...payload);
    const items = payload.map((item) => {
        const issuedAt = new Date().toISOString();
        if (item.resourceId === "switch-image" || item.resourceId === "cloud") {
            return { access: { resourceId: item.resourceId, url: `https://cdn.example.com/${item.variant}.png`, delivery: "platform-local", actualVariant: item.variant, requestedVariant: item.variant, issuedAt } };
        }
        if (item.resourceId === "pending-image") {
            const pending = accessRequests.length === 1;
            return {
                access: {
                    resourceId: item.resourceId,
                    url: pending ? "/original.png" : "/preview.png",
                    delivery: "platform-local",
                    actualVariant: pending ? "original" : "thumbnail",
                    requestedVariant: "thumbnail",
                    fallbackReason: pending ? "thumbnail_processing" : undefined,
                    issuedAt,
                    refreshAt: new Date(Date.now() + 20).toISOString(),
                },
            };
        }
        return { access: { resourceId: item.resourceId, url: nextAccessUrl, delivery: "cdn", actualVariant: "original", requestedVariant: "original", issuedAt } };
    });
    return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data: { items } } };
};

afterAll(() => {
    apiClient.defaults.adapter = previousAdapter;
    dom.happyDOM.abort();
    for (const [key, value] of originals) {
        if (value) Object.defineProperty(globalThis, key, value);
        else Reflect.deleteProperty(globalThis, key);
    }
});

beforeEach(() => {
    failingUrls.clear();
    startedUrls.length = 0;
    accessRequests.length = 0;
    nextAccessUrl = "https://cdn.example.com/fresh.png";
});

const settle = async () => {
    for (let index = 0; index < 8; index += 1) await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
};

async function mount(props: { src: string; storageKey?: string; accessFailed?: boolean; identity: string }) {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
        root.render(<RetainedCanvasImage {...props} fallbackSrc="" originalSize={{}} fitToImage={() => {}} className="" loading={false} theme={canvasThemes.dark} />);
    });
    await settle();
    return { host, unmount: () => act(() => root.unmount()) };
}

test("生成中的缩略图等待刷新，同一资源的多个节点共享请求", async () => {
    const load = () => getDisplayImageAccess("resource:pending-image", "thumbnail", new AbortController().signal);
    const results = await Promise.all([load(), load()]);
    expect(results.map((result) => result.url)).toEqual(["/preview.png", "/preview.png"]);
    expect(accessRequests).toEqual(Array(2).fill({ resourceId: "pending-image", purpose: "display", variant: "thumbnail" }));
});

test("同一节点放大后再缩小，原件与预览独立缓存", async () => {
    const node = { id: "switch", type: CanvasNodeType.Image, title: "图", width: 560, height: 320, position: { x: 0, y: 0 }, metadata: { storageKey: "resource:switch-image" } };
    function Probe({ variant }: { variant: "thumbnail" | "original" }) {
        const { url } = useNodeResourceUrl(node, true, variant);
        return <span>{url}</span>;
    }
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
        for (const variant of ["thumbnail", "original", "thumbnail"] as const) {
            await act(async () => root.render(<Probe variant={variant} />));
            await settle();
            expect(host.textContent).toBe(`https://cdn.example.com/${variant}.png`);
        }
        expect(accessRequests).toHaveLength(2);
    } finally {
        await act(async () => root.unmount());
    }
});

test("焦点原图复用同一排队任务并优先占用下一个解码位置", async () => {
    const signal = new AbortController().signal;
    const jobs = ["a", "b", "c", "d", "other", "focus"].map((name) => prepareCanvasImage(name, signal));
    jobs.push(prepareCanvasImage("focus", signal, undefined, true));
    expect(startedUrls).toEqual(["a", "b", "c", "d"]);
    await Promise.all(jobs);
    expect(startedUrls).toEqual(["a", "b", "c", "d", "focus", "other"]);
});

test("106% 时单击大图即加载原图，调整节点大小及缩放时跟随显示像素切换", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const bounds = { width: 1200, height: 800 };
    function Probe({ selected, width, k }: { selected: boolean; width: number; k: number }) {
        const node = { id: "cloud", title: "云", type: CanvasNodeType.Image, position: { x: 0, y: 0 }, width, height: (width * 9) / 16, metadata: { storageKey: "resource:cloud" } };
        const center = { ...node, id: "center", position: { x: 560, y: 360 }, width: 80, height: 60 };
        const { store } = useCanvasImageFocus({ x: 0, y: 0, k }, bounds, [node, center], selected ? node.id : null, true);
        return (
            <CanvasImageFocusContext value={store}>
                <ImageContent node={node} theme={canvasThemes.dark} isBatchRoot={false} batchCount={0} batchExpanded={false} batchOpening={false} batchRecovering={false} />
            </CanvasImageFocusContext>
        );
    }
    async function update(selected: boolean, width: number, k: number, release = false) {
        await act(async () => root.render(<Probe selected={selected} width={width} k={k} />));
        if (release) await act(() => new Promise((resolve) => setTimeout(resolve, 430)));
        await settle();
        return host.querySelector("img")?.getAttribute("src");
    }
    try {
        const thumbnail = "https://cdn.example.com/thumbnail.png";
        const original = "https://cdn.example.com/original.png";
        expect(await update(false, 560, 1.06)).toBe(thumbnail);
        expect(await update(true, 560, 1.06)).toBe(original);
        expect(await update(true, 80, 1.06, true)).toBe(thumbnail);
        expect(await update(true, 560, 1.06)).toBe(original);
        expect(await update(true, 560, 0.2, true)).toBe(thumbnail);
        expect(await update(true, 560, 1.06)).toBe(original);
    } finally {
        await act(async () => root.unmount());
    }
});

test("200% 恢复、取消选择和平移后，未选中的大图仍显示原图", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const bounds = { width: 1850, height: 840 };
    const node = { id: "cloud", title: "云", type: CanvasNodeType.Image, position: { x: 170, y: 42 }, width: 560, height: 315, metadata: { storageKey: "resource:cloud" } };
    function Probe({ selected, x }: { selected: boolean; x: number }) {
        const { store } = useCanvasImageFocus({ x, y: 0, k: 2 }, bounds, [node], selected ? node.id : null, true);
        return (
            <CanvasImageFocusContext value={store}>
                <ImageContent node={node} theme={canvasThemes.dark} isBatchRoot={false} batchCount={0} batchExpanded={false} batchOpening={false} batchRecovering={false} />
            </CanvasImageFocusContext>
        );
    }
    async function update(selected: boolean, x: number, wait = 0) {
        await act(async () => root.render(<Probe selected={selected} x={x} />));
        if (wait) await act(() => new Promise((resolve) => setTimeout(resolve, wait)));
        await settle();
        return host.querySelector("img")?.getAttribute("src");
    }
    try {
        const original = "https://cdn.example.com/original.png";
        expect(await update(false, 0)).toBe(original);
        expect(await update(true, 0)).toBe(original);
        expect(await update(false, 0, 430)).toBe(original);
        expect(await update(false, -1600, 430)).toBe("https://cdn.example.com/thumbnail.png");
        expect(await update(false, 0)).toBe(original);
    } finally {
        await act(async () => root.unmount());
    }
});

test("最大倍率只提升单个焦点，小幅往返取消降级，稳定缩小后释放", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const nodes = ["left", "right"].map((id, index) => ({ id, type: CanvasNodeType.Image, title: id, position: { x: index * 100, y: 0 }, width: 80, height: 60, metadata: { storageKey: `resource:${id}` } }));
    const bounds = { width: 400, height: 200 };
    function Target({ id }: { id: string }) {
        return useCanvasImageOriginal(id) ? <span>{id}</span> : null;
    }
    function Probe({ k, selected }: { k: number; selected: string }) {
        const { store } = useCanvasImageFocus({ x: 0, y: 0, k }, bounds, nodes, selected, true);
        return (
            <CanvasImageFocusContext value={store}>
                <Target id="left" />
                <Target id="right" />
            </CanvasImageFocusContext>
        );
    }
    async function update(k: number, selected: string, wait = 20) {
        await act(async () => root.render(<Probe k={k} selected={selected} />));
        await act(() => new Promise((resolve) => setTimeout(resolve, wait)));
        return host.textContent;
    }
    try {
        expect(await update(1, "left")).toBe("");
        expect(await update(2, "left")).toBe("left");
        expect(await update(2, "right")).toBe("right");
        expect(await update(1, "right")).toBe("right");
        expect(await update(2, "right", 430)).toBe("right");
        expect(await update(1, "right", 430)).toBe("");
    } finally {
        await act(async () => root.unmount());
    }
});

test("图片信息比较当前版本的请求尺寸与原件尺寸，不使用布局或下一次生成设置", () => {
    const node: CanvasNodeData = {
        id: "result",
        title: "结果",
        type: CanvasNodeType.Image,
        position: { x: 0, y: 0 },
        width: 560,
        height: 315,
        metadata: { storageKey: "resource:actual", size: "2048x2048", mediaVersions: [{ id: "v1", number: 1, createdAt: "2026-01-01", source: "generate", media: { storageKey: "resource:actual" }, generation: { size: "1024x1024" } }] },
    };
    expect(mediaDimensions(node)).toBeNull();
    node.metadata = { ...node.metadata, naturalWidth: 1254, naturalHeight: 1254 };
    expect(mediaDimensions(node)).toEqual({ actual: "1254×1254", requested: "1024×1024" });
    node.metadata.storageKey = "resource:different";
    expect(mediaDimensions(node)?.requested).toBeUndefined();
});

test("上传图片的缩略图尺寸不改变节点最初的宽高", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const node: CanvasNodeData = {
        id: "uploaded-size",
        title: "本地图片",
        type: CanvasNodeType.Image,
        position: { x: 20, y: 40 },
        width: 480,
        height: 360,
        metadata: { storageKey: "resource:uploaded-size", originalFileName: "upload.png", naturalWidth: 800, naturalHeight: 600 },
    };
    let measured = node;
    let updates = 0;
    try {
        await act(async () =>
            root.render(
                <CanvasNodeActionContext
                    value={{
                        updateMediaNode: (_, update) => {
                            measured = update(measured);
                            updates += 1;
                        },
                    }}
                >
                    <ImageContent node={node} theme={canvasThemes.dark} isBatchRoot={false} batchCount={0} batchExpanded={false} batchOpening={false} batchRecovering={false} />
                </CanvasNodeActionContext>,
            ),
        );
        await settle();
        expect(updates).toBeGreaterThan(0);
        expect(measured).toBe(node);
    } finally {
        await act(async () => root.unmount());
    }
});

test("上传完成后的第一帧继续显示本地原图，直到缩略图解码完成", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const nodeId = "upload-handoff";
    const storageKey = "resource:upload-handoff";
    const previewUrl = registerUploadPreview(nodeId, new Blob(["image"], { type: "image/png" }));
    finishImageUploadPreview(nodeId, storageKey);
    const render = (src: string) =>
        act(async () =>
            root.render(<RetainedCanvasImage identity={nodeId} nodeId={nodeId} storageKey={storageKey} src={src} fallbackSrc="" originalSize={{}} fitToImage={() => {}} className="" loading={!src} disableMediaEffects theme={canvasThemes.dark} />),
        );
    const decode = dom.HTMLImageElement.prototype.decode;
    let finishDecode!: () => void;
    dom.HTMLImageElement.prototype.decode = () =>
        new Promise<void>((resolve) => {
            finishDecode = resolve;
        });
    const visibleSrc = () => host.querySelector('img[data-canvas-image-ready="true"]')?.getAttribute("src");
    try {
        await render("");
        expect(visibleSrc()).toBe(previewUrl);
        await render("/uploaded-thumbnail.png");
        expect(visibleSrc()).toBe(previewUrl);
        expect(host.querySelector(".canvas-image-skeleton")).toBeNull();
        await act(async () => finishDecode());
        expect(visibleSrc()).toBe("/uploaded-thumbnail.png");
    } finally {
        dom.HTMLImageElement.prototype.decode = decode;
        await act(async () => root.unmount());
    }
});

test("画布内的新图解码前不移除旧图，反向缩放取消迟到的换图", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const decode = dom.HTMLImageElement.prototype.decode;
    let finishDecode!: () => void;
    dom.HTMLImageElement.prototype.decode = () =>
        new Promise<void>((resolve) => {
            finishDecode = resolve;
        });
    const render = async (src: string) => {
        await act(async () => root.render(<RetainedCanvasImage identity="slow" src={src} fallbackSrc="" originalSize={{}} fitToImage={() => {}} className="" loading={!src} disableMediaEffects theme={canvasThemes.dark} />));
        await settle();
    };
    const visible = () => host.querySelector('img[data-canvas-image-ready="true"]');
    try {
        await render("/preview.png");
        const preview = visible();
        expect(preview?.getAttribute("src")).toBe("/preview.png");
        await render("");
        expect(visible()).toBe(preview);
        await render("/original.png");
        expect(visible()).toBe(preview);
        expect(host.querySelector(".canvas-image-skeleton")).toBeNull();
        expect(host.querySelector<HTMLImageElement>('img[aria-hidden="true"]')?.style.visibility).toBe("hidden");
        await render("/preview.png");
        await act(async () => finishDecode());
        expect(visible()).toBe(preview);
        expect(host.querySelectorAll("img")).toHaveLength(1);

        await render("/original.png");
        const original = host.querySelector('img[aria-hidden="true"]');
        await act(async () => finishDecode());
        expect(visible()).toBe(original);
        expect((visible() as HTMLImageElement).style.animation).toBe("none");
        await render("/preview.png");
        expect(visible()).toBe(original);
        await act(async () => finishDecode());
        expect(visible()?.getAttribute("src")).toBe("/preview.png");
        expect(host.querySelectorAll("img")).toHaveLength(1);
    } finally {
        dom.HTMLImageElement.prototype.decode = decode;
        await act(async () => root.unmount());
    }
});

test("清晰度切换复用旧图片淡出，结束后移除，切换资源时不叠加旧图", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const render = async (identity: string, src: string) => {
        await act(async () => root.render(<RetainedCanvasImage identity={identity} src={src} fallbackSrc="" originalSize={{}} fitToImage={() => {}} className="" loading={false} theme={canvasThemes.dark} />));
        await settle();
    };
    try {
        await render("cloud", "/small.png");
        const preview = host.querySelector("img")!;
        const fade = { onfinish: null as (() => void) | null, finished: Promise.resolve(), cancel() {} };
        Object.defineProperty(preview, "animate", { value: () => fade });
        await render("cloud", "/large.png");
        expect(host.querySelector("img")?.getAttribute("src")).toBe("/large.png");
        expect(host.querySelector('img[aria-hidden="true"]')).toBe(preview);
        await act(async () => fade.onfinish!());
        expect(host.querySelectorAll("img")).toHaveLength(1);
        await render("other", "/other.png");
        expect(host.querySelectorAll("img")).toHaveLength(1);
        expect(host.querySelector("img")?.getAttribute("src")).toBe("/other.png");
    } finally {
        await act(async () => root.unmount());
    }
});

test("原图失败保留缩略图，重试成功后缩回仍使用缩略图", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const preview = "https://cdn.example.com/small.png";
    const original = "https://cdn.example.com/large.png";
    const render = (priority: boolean) =>
        act(async () =>
            root.render(
                <RetainedCanvasImage identity="zoom" priority={priority} src={priority ? original : preview} storageKey="resource:zoom" fallbackSrc="" originalSize={{}} fitToImage={() => {}} className="" loading={false} theme={canvasThemes.dark} />,
            ),
        );
    const displayed = () => host.querySelector("img")?.getAttribute("src");
    try {
        await render(false);
        await settle();
        failingUrls.add(original);
        failingUrls.add(nextAccessUrl);
        await render(true);
        await settle();
        expect(displayed()).toBe(preview);
        expect(host.textContent).toContain("原图加载失败");
        failingUrls.clear();
        await act(async () => host.querySelector("button")!.click());
        await settle();
        expect(displayed()).toBe(nextAccessUrl);
        await render(false);
        await settle();
        expect(displayed()).toBe(preview);
    } finally {
        await act(async () => root.unmount());
    }
});

test("首次地址失败时强制重签原图地址并自动重试一次", async () => {
    failingUrls.add("https://cdn.example.com/stale.png");
    const view = await mount({ identity: "a", src: "https://cdn.example.com/stale.png", storageKey: "resource:r1" });
    expect(view.host.querySelector("img")?.getAttribute("src")).toBe("https://cdn.example.com/fresh.png");
    expect(view.host.querySelector(".canvas-image-state")).toBeNull();
    expect(accessRequests).toHaveLength(1);
    await view.unmount();
});

test("重签后仍失败显示可重试的失败态，点击重新加载后恢复显示", async () => {
    // 加载器会缓存已解码图片，每个用例使用独立地址。
    nextAccessUrl = "https://cdn.example.com/fresh-b.png";
    failingUrls.add("https://cdn.example.com/stale-b.png");
    failingUrls.add(nextAccessUrl);
    const view = await mount({ identity: "b", src: "https://cdn.example.com/stale-b.png", storageKey: "resource:r2" });
    const error = view.host.querySelector('.canvas-image-state[data-state="error"]');
    expect(error?.textContent).toContain("图片暂时无法显示");
    expect(view.host.querySelector("img")?.getAttribute("src")).toBeNull();

    failingUrls.delete(nextAccessUrl);
    await act(async () => (view.host.querySelector(".canvas-image-state-retry") as HTMLButtonElement).click());
    await settle();
    expect(view.host.querySelector("img")?.getAttribute("src")).toBe(nextAccessUrl);
    expect(view.host.querySelector(".canvas-image-state")).toBeNull();
    expect(accessRequests).toHaveLength(2);
    await view.unmount();
});

test("访问地址换取失败且无回退时直接显示失败态，重试会重新换取地址", async () => {
    nextAccessUrl = "https://cdn.example.com/fresh-c.png";
    const view = await mount({ identity: "c", src: "", storageKey: "resource:r3", accessFailed: true });
    expect(view.host.querySelector('.canvas-image-state[data-state="error"]')).not.toBeNull();
    await act(async () => (view.host.querySelector(".canvas-image-state-retry") as HTMLButtonElement).click());
    await settle();
    expect(accessRequests).toHaveLength(1);
    expect(view.host.querySelector("img")?.getAttribute("src")).toBe(nextAccessUrl);
    await view.unmount();
});

test("尚无地址时用静态底板占位，而不是露出画布", async () => {
    const view = await mount({ identity: "d", src: "", storageKey: "resource:r4" });
    expect(view.host.querySelector('.canvas-image-state[data-state="idle"]')).not.toBeNull();
    expect(view.host.querySelector(".canvas-image-state-retry")).toBeNull();
    expect(accessRequests).toHaveLength(0);
    await view.unmount();
});

test("骨架微光只给占用下载并发位的图片，排队中的保持静止", async () => {
    // 让图片一直处于加载中，占满 4 个并发位后第 5 个只能排队。
    const hang = "https://cdn.example.com/hang-";
    const originalSetter = Object.getOwnPropertyDescriptor(FakeImage.prototype, "src")!;
    Object.defineProperty(FakeImage.prototype, "src", {
        configurable: true,
        get: originalSetter.get,
        set(value: string) {
            if (value.startsWith(hang)) return;
            originalSetter.set!.call(this, value);
        },
    });
    try {
        const views = [];
        for (let index = 0; index < 5; index += 1) views.push(await mount({ identity: `q${index}`, src: `${hang}${index}.png` }));
        const active = views.map((view) => view.host.querySelector(".canvas-image-skeleton")?.getAttribute("data-active"));
        expect(active.filter((value) => value === "true")).toHaveLength(4);
        expect(active[4]).toBeNull();
        for (const view of views) await view.unmount();
    } finally {
        Object.defineProperty(FakeImage.prototype, "src", originalSetter);
    }
});

test("非资源图片失败时不请求访问地址，直接显示失败态", async () => {
    failingUrls.add("https://provider.example.com/a.png");
    const view = await mount({ identity: "e", src: "https://provider.example.com/a.png" });
    expect(view.host.querySelector('.canvas-image-state[data-state="error"]')).not.toBeNull();
    expect(accessRequests).toHaveLength(0);
    await view.unmount();
});
