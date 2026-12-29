import { expect, test } from "bun:test";
import { QueryObserver } from "@tanstack/react-query";
import type { AxiosProgressEvent } from "axios";
import { accountFileStorageUsageQueryKey } from "../src/lib/account-storage-usage";
import { appQueryClient } from "../src/lib/query-client";
import { ApiError, apiClient } from "../src/services/api/request";
import { uploadResourceFile } from "../src/services/api/resources";

test.each(["ordinary", "complete", "cancel"])("已挂载的容量表在预留、落盘和取消后读取新用量 (%s)", async (mode) => {
    const adapter = apiClient.defaults.adapter;
    const queryKey = accountFileStorageUsageQueryKey;
    const size = mode === "ordinary" ? 7 : 51 << 20;
    const controller = new AbortController();
    const snapshots: string[] = [];
    let state = "empty";
    appQueryClient.setQueryData(queryKey, { usedBytes: 0, reservedBytes: 0 });
    const observer = new QueryObserver(appQueryClient, {
        queryKey,
        queryFn: async () => {
            snapshots.push(state);
            return { usedBytes: state === "saved" ? size : 0, reservedBytes: state === "reserved" ? size : 0 };
        },
    });
    const unsubscribe = observer.subscribe(() => {});
    try {
        apiClient.defaults.adapter = async (config) => {
            let data: unknown;
            if (config.url === "/resources/uploads") {
                state = "reserved";
                data = { uploadId: "session", chunkSize: size, chunkCount: 1 };
            } else if (config.method === "put") {
                if (mode === "cancel") {
                    controller.abort();
                    throw new DOMException("cancel", "AbortError");
                }
                data = { index: 0 };
            } else if (config.method === "delete") {
                state = "released";
                data = { released: true };
            } else {
                state = "saved";
                data = { resource: { id: "stored" } };
            }
            return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data } };
        };
        const request = uploadResourceFile(new Blob([new Uint8Array(size)]), "file", { signal: controller.signal });
        if (mode === "cancel") await expect(request).rejects.toMatchObject({ name: "AbortError" });
        else await request;
        expect(snapshots).toEqual(mode === "ordinary" ? ["saved"] : ["reserved", mode === "cancel" ? "released" : "saved"]);
    } finally {
        apiClient.defaults.adapter = adapter;
        unsubscribe();
        appQueryClient.removeQueries({ queryKey });
    }
});

test("普通 multipart 将传输进度换算为文件字节，总量未知不伪造百分比", async () => {
    const adapter = apiClient.defaults.adapter;
    const progress: number[][] = [];
    try {
        apiClient.defaults.adapter = async (config) => {
            config.onUploadProgress?.({ loaded: 100, total: undefined } as AxiosProgressEvent);
            config.onUploadProgress?.({ loaded: 250, total: 1000 } as AxiosProgressEvent);
            config.onUploadProgress?.({ loaded: 1000, total: 1000 } as AxiosProgressEvent);
            return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data: { resource: { id: "upload-test" } } } };
        };
        await uploadResourceFile(new Blob([new Uint8Array(400)]), "file", undefined, (loaded, total) => progress.push([loaded, total]));
        expect(progress).toEqual([
            [100, 400],
            [400, 400],
        ]);
    } finally {
        apiClient.defaults.adapter = adapter;
    }
});

test("分片上传累加片内真实进度，传输 100% 后仍须等待合并响应", async () => {
    const adapter = apiClient.defaults.adapter;
    const size = 51 * 1024 * 1024;
    const chunkSize = 32 * 1024 * 1024;
    const idempotencyKey = "video:canvas-upload:canvas:node:upload-attempt";
    const progress: number[][] = [];
    let merged = false;
    try {
        apiClient.defaults.adapter = async (config) => {
            let data: unknown;
            if (config.url === "/resources/uploads") {
                expect(JSON.parse(String(config.data))).toMatchObject({ idempotencyKey, width: 1920, height: 1080, durationMs: 3501 });
                data = { uploadId: "session", chunkSize, chunkCount: 2 };
            } else if (config.url?.endsWith("/complete")) {
                expect(progress.at(-1)).toEqual([size, size]);
                merged = true;
                data = { resource: { id: "chunk-test" } };
            } else {
                const index = Number(config.url?.split("/").at(-1));
                const bytes = index === 0 ? chunkSize : size - chunkSize;
                config.onUploadProgress?.({ loaded: bytes / 2, total: bytes } as AxiosProgressEvent);
                data = { index };
            }
            return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data } };
        };
        await uploadResourceFile(new Blob([new Uint8Array(size)]), "video", { idempotencyKey, width: 1920.25, height: 1079.8, durationMs: 3500.75 }, (loaded, total) => progress.push([loaded, total]));
        expect(progress).toEqual([
            [chunkSize / 2, size],
            [chunkSize, size],
            [chunkSize + (size - chunkSize) / 2, size],
            [size, size],
        ]);
        expect(merged).toBe(true);
    } finally {
        apiClient.defaults.adapter = adapter;
    }
});

test.each(["init", "chunk", "complete", "forbidden", "oversize", "cancel", "existing"])("分片只重放暂态步骤，失败时清理原会话 (%s)", async (mode) => {
    const adapter = apiClient.defaults.adapter;
    const controller = new AbortController();
    const calls: string[] = [];
    let key = "";
    try {
        apiClient.defaults.adapter = async (config) => {
            const step = config.method === "delete" ? "release" : config.url!.split("/").at(-1)!;
            calls.push(step);
            let data: unknown;
            if (step === "uploads") {
                const sent = JSON.parse(String(config.data)).idempotencyKey;
                if (key) expect(sent).toBe(key);
                key = sent;
                expect(key).toBeTruthy();
                if (mode === "init" && calls.length === 1) throw new ApiError("initial response lost", { retryAfterMs: 1 });
                if (mode === "oversize") throw new ApiError("too large", { status: 413 });
                data = mode === "existing" ? { resource: { id: "stored" } } : { uploadId: "session", chunkSize: 20 << 20, chunkCount: 3 };
            } else if (step === "complete") {
                expect(config.headers.get("X-Idempotency-Key")).toBe(key);
                if (mode === "complete" && calls.filter((step) => step === "complete").length === 1) throw new ApiError("lost reply", { retryAfterMs: 1 });
                data = { resource: { id: "stored" } };
            } else if (step === "release") {
                expect(config.signal?.aborted).not.toBe(true);
                data = { released: true };
            } else {
                if (step === "1") {
                    if (mode === "chunk" && calls.indexOf(step) === calls.length - 1) throw new ApiError("busy", { status: 503, retryAfterMs: 1 });
                    if (mode === "forbidden") throw new ApiError("forbidden", { status: 403 });
                    if (mode === "cancel") {
                        controller.abort();
                        throw new DOMException("cancel", "AbortError");
                    }
                }
                data = { index: Number(step) };
            }
            return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data } };
        };
        const file = new Blob([new Uint8Array(51 << 20)]);
        const request = uploadResourceFile(file, "file", { signal: controller.signal });
        if (mode === "oversize" || mode === "forbidden" || mode === "cancel") {
            await expect(request).rejects.toMatchObject(mode === "cancel" ? { name: "AbortError" } : { permanent: true });
            expect(calls).toEqual(mode === "oversize" ? ["uploads"] : ["uploads", "0", "1", "release"]);
        } else {
            expect((await request).id).toBe("stored");
            const expected = ["uploads", "0", "1", "2", "complete"];
            if (mode === "init") expected.unshift("uploads");
            if (mode === "chunk") expected.splice(2, 0, "1");
            if (mode === "complete") expected.push("complete");
            expect(calls).toEqual(mode === "existing" ? ["uploads"] : expected);
        }
    } finally {
        apiClient.defaults.adapter = adapter;
    }
});

test.each(["offline", "busy", "conflict", "poll"])("分片可续传或保存结果未确认时保留会话 (%s)", async (mode) => {
    const adapter = apiClient.defaults.adapter;
    const calls: string[] = [];
    const size = 51 << 20;
    try {
        apiClient.defaults.adapter = async (config) => {
            const step = config.url!.split("/").at(-1)!;
            calls.push(step);
            let data: unknown;
            if (step === "uploads") data = { uploadId: "session", chunkSize: size, chunkCount: 1 };
            else if (step === "0") {
                if (mode === "offline") throw new ApiError("offline", { retryAfterMs: 1 });
                if (mode === "busy") throw new ApiError("busy", { status: 503, retryAfterMs: 1 });
                if (mode === "conflict") throw new ApiError("正在保存", { status: 409 });
                data = { index: 0 };
            } else if (step === "complete") data = { transferId: "job" };
            else throw new ApiError("forbidden", { status: 403 });
            return { config, status: 200, statusText: "OK", headers: {}, data: { code: 0, data } };
        };
        await expect(uploadResourceFile(new Blob([new Uint8Array(size)]), "file")).rejects.toMatchObject({ permanent: mode === "conflict" || mode === "poll" });
        expect(calls).toEqual(mode === "poll" ? ["uploads", "0", "complete", "job"] : mode === "conflict" ? ["uploads", "0"] : ["uploads", "0", "0"]);
    } finally {
        apiClient.defaults.adapter = adapter;
    }
});

test("传输结束不吞掉服务端保存错误", async () => {
    const adapter = apiClient.defaults.adapter;
    try {
        apiClient.defaults.adapter = async (config) => {
            config.onUploadProgress?.({ loaded: 100, total: 100 } as AxiosProgressEvent);
            return { config, status: 200, statusText: "OK", headers: {}, data: { code: 9, msg: "保存失败" } };
        };
        await expect(uploadResourceFile(new Blob(["text"]), "file", undefined, () => {})).rejects.toThrow("保存失败");
    } finally {
        apiClient.defaults.adapter = adapter;
    }
});
