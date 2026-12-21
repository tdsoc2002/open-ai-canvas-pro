import { expect, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import * as browser from "@/services/browser-download";
import { downloadTaskOriginal } from "@/services/task-original-download";
import { setActiveUserScope } from "@/lib/user-scope";

test("下载原件遇到断流、地址失效、取消和切换账号", async () => {
    const dom = new Window({ url: "https://app.test" });
    const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { configurable: true, value: dom });
    const resolve = spyOn(browser, "resolveBrowserMediaDownloadHref").mockResolvedValue("https://cdn.test/object");
    const start = spyOn(browser, "startBrowserDownload").mockImplementation(() => {});
    const requests: string[] = [];
    const payload = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/png", "Content-Length": "3" } });
    const get = spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
        requests.push(String(input));
        if (String(input).startsWith("https://cdn.")) {
            expect(options?.credentials).toBe("same-origin");
            return new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/png", "Content-Length": "3" } });
        }
        expect(options?.credentials).toBe("include");
        return payload();
    });
    let pickCount = 0,
        aborted = 0;
    const saved: number[][] = [];
    const names: string[] = [];
    const pick = async ({ suggestedName }: { suggestedName: string }) => {
        names.push(suggestedName);
        pickCount++;
        return {
            async createWritable() {
                const bytes: number[] = [];
                return new WritableStream<Uint8Array>({
                    write(chunk) {
                        bytes.push(...chunk);
                    },
                    abort() {
                        aborted++;
                    },
                    close() {
                        saved.push(bytes);
                    },
                });
            },
        };
    };
    try {
        Object.assign(dom, { showSaveFilePicker: pick });
        await downloadTaskOriginal("photo");
        expect(pickCount).toBe(1);
        expect(aborted).toBe(1);
        expect(saved).toEqual([[1, 2, 3]]);
        expect(requests[1]).toContain("/resources/photo/file?download=1&fallback=1");
        expect(names).toEqual(["photo.png"]);
        for (const [mime, extension] of [
            ["audio/mpeg", "mp3"],
            ["audio/mp4", "m4a"],
            ["audio/x-wav", "wav"],
            ["audio/pcm", "pcm"],
            ["audio/webm; codecs=opus", "webm"],
            ["audio/x-m4a", "m4a"],
            ["video/ogg", "ogv"],
            ["video/quicktime", "mov"],
            ["image/jpeg", "jpg"],
        ]) {
            if (mime === "audio/x-wav") resolve.mockRejectedValueOnce(new Error("expired"));
            get.mockImplementationOnce(async () => new Response(new Uint8Array([4, 5]), { headers: { "Content-Type": mime } }));
            await downloadTaskOriginal("media");
            expect(names.at(-1)).toBe(`media.${extension}`);
            expect(saved.at(-1)).toEqual([4, 5]);
        }
        Object.assign(dom, {
            showSaveFilePicker: async () => {
                throw new DOMException("cancel", "AbortError");
            },
        });
        await expect(downloadTaskOriginal("cancel")).rejects.toMatchObject({ name: "AbortError" });
        expect(requests.length).toBe(3);
        Reflect.deleteProperty(dom, "showSaveFilePicker");
        get.mockImplementationOnce(async () => new Response(null, { headers: { "Content-Type": "audio/mpeg" } }));
        await downloadTaskOriginal("audio");
        expect(start).toHaveBeenCalledWith("https://cdn.test/object", "");
        get.mockImplementationOnce(async () => new Response(null, { headers: { "Content-Type": "text/html" } }));
        get.mockImplementationOnce(async () => new Response(null, { headers: { "Content-Type": "application/json" } }));
        await expect(downloadTaskOriginal("broken")).rejects.toThrow("Original unavailable");
        expect(start).toHaveBeenCalledTimes(1);
        resolve.mockRejectedValueOnce(new Error("expired"));
        await downloadTaskOriginal("video");
        expect(start).toHaveBeenCalledWith(expect.stringContaining("/resources/video/file?download=1&fallback=1"), "");
        get.mockImplementationOnce(async () => {
            setActiveUserScope("another");
            return payload();
        });
        await expect(downloadTaskOriginal("private")).rejects.toMatchObject({ name: "AbortError" });
        expect(start).toHaveBeenCalledTimes(2);
    } finally {
        setActiveUserScope(null);
        get.mockRestore();
        resolve.mockRestore();
        start.mockRestore();
        await dom.happyDOM.abort();
        if (previous) Object.defineProperty(globalThis, "window", previous);
        else Reflect.deleteProperty(globalThis, "window");
    }
});
