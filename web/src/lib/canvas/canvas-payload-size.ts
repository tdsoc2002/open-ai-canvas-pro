import { translate } from "@/i18n";

// 对应后端 ValidateSyncedPayload。Go 的 encoding/json 还会转义 HTML 字符与行分隔符。
export const CANVAS_PAYLOAD_LIMIT = 4 << 20;

export function canvasSizeError() {
    return new Error(translate("canvasPage.upload.canvasLimit", { limit: CANVAS_PAYLOAD_LIMIT / (1 << 20) }));
}

export function assertCanvasPayloadFits(project: object) {
    const json = JSON.stringify(project);
    if (json.length > CANVAS_PAYLOAD_LIMIT) throw canvasSizeError();
    let bytes = new TextEncoder().encode(json).byteLength;
    for (const match of json.matchAll(/[<>&\u2028\u2029]/g)) {
        bytes += match[0].charCodeAt(0) > 127 ? 3 : 5;
        if (bytes > CANVAS_PAYLOAD_LIMIT) break;
    }
    if (bytes > CANVAS_PAYLOAD_LIMIT) throw canvasSizeError();
}
