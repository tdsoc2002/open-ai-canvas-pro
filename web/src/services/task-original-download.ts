import { assertCurrentUserSession, captureUserSession, getActiveUserScope } from "@/lib/user-scope";
import { resourceFileUrl, resourceStorageKey } from "@/services/api/resources";
import { resolveBrowserMediaDownloadHref, startBrowserDownload } from "@/services/browser-download";

type Destination = { createWritable(): Promise<WritableStream<Uint8Array>> };
type Picker = (options: { suggestedName: string }) => Promise<Destination>;

export async function downloadTaskOriginal(resourceId: string) {
    const session = captureUserSession();
    const check = () => {
        assertCurrentUserSession(session);
        if (session.scope !== getActiveUserScope()) throw new DOMException("Workspace changed", "AbortError");
    };
    const fallback = resourceFileUrl(resourceId) + "?download=1&fallback=1";
    const picker = (window as Window & { showSaveFilePicker?: Picker }).showSaveFilePicker;
    let destination: Destination | undefined;
    const transfer = async (href: string, origin: boolean) => {
        check();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new DOMException("Original timed out", "TimeoutError")), 15000);
        let response: Response;
        try {
            response = await fetch(href, { method: picker ? "GET" : "HEAD", credentials: origin ? "include" : "same-origin", referrerPolicy: "no-referrer", cache: "no-store", signal: AbortSignal.any([session.signal, controller.signal]) });
        } finally {
            clearTimeout(timer);
        }
        const mime = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() ?? "";
        const length = response.headers.get("Content-Length");
        if (response.status !== 200 || length === "0" || !/^(image|video)\/[a-z0-9.+-]+$/.test(mime)) {
            await response.body?.cancel();
            throw new Error("Original unavailable");
        }
        check();
        if (!picker) {
            startBrowserDownload(href, "");
            return;
        }
        if (!response.body) throw new Error("Missing original");
        if (!destination) {
            try {
                destination = await picker.call(window, { suggestedName: resourceId + "." + mime.split("/")[1].replace("jpeg", "jpg") });
            } catch (error) {
                await response.body.cancel();
                if (error instanceof DOMException && error.name === "SecurityError") {
                    check();
                    startBrowserDownload(href, "");
                    return;
                }
                throw error;
            }
        }
        check();
        const output = await destination.createWritable();
        let bytes = 0;
        const count = new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, stream) {
                check();
                bytes += chunk.byteLength;
                stream.enqueue(chunk);
            },
            flush() {
                check();
                if (!bytes || (length !== null && !response.headers.get("Content-Encoding") && bytes !== Number(length))) throw new Error("Incomplete original");
            },
        });
        // pipeTo 在源读取失败时中止临时写入，备用地址从头写同一个目标。
        await response.body.pipeThrough(count).pipeTo(output, { signal: session.signal });
    };
    try {
        const href = await resolveBrowserMediaDownloadHref({ storageKey: resourceStorageKey(resourceId), variant: "original", fileName: "", forceRefresh: true });
        await transfer(href, false);
    } catch (error) {
        check();
        if (error instanceof DOMException && error.name === "AbortError") throw error;
        await transfer(fallback, true);
    }
}
