import { expect, test } from "bun:test";
import { apiClient } from "../src/services/api/request";
import { ensureResourceVideoPoster, prepareResourceVideoPlayback } from "../src/services/api/resources";

test.each(["video-poster", "video-playback"])("视频预览按作业 ID 取回结果 (%s)", async (kind) => {
    const adapter = apiClient.defaults.adapter;
    const id = "preview-" + kind;
    const signal = new AbortController().signal;
    const requests: string[] = [];
    try {
        apiClient.defaults.adapter = async (config) => {
            requests.push(config.method + " " + config.url);
            if (config.method === "post") expect(config.params.async).toBe(1);
            const data =
                config.method === "post"
                    ? { transferId: "job" }
                    : kind === "video-poster"
                      ? { resource: { id: "cover", width: 400, height: 225, size: 1024, mimeType: "image/jpeg" } }
                      : { access: { resourceId: id, url: "/playback.mp4", actualVariant: "playback" } };
            return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data } };
        };
        if (kind === "video-poster") {
            expect((await ensureResourceVideoPoster(id, signal)).id).toBe("cover");
        } else {
            expect((await prepareResourceVideoPlayback(id, signal)).url).toBe("/playback.mp4");
        }
        expect(requests).toEqual([`post /resources/${id}/${kind}`, "get /resources/transfers/job"]);
    } finally {
        apiClient.defaults.adapter = adapter;
    }
});
