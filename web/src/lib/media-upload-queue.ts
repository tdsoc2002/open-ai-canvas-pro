import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";

export function createConcurrencyLimiter(limit: number) {
    let active = 0;
    const queue: Array<() => void> = [];
    return async <T>(task: () => Promise<T>): Promise<T> => {
        if (active >= limit) {
            await new Promise<void>((resolve) => queue.push(resolve));
        } else {
            active += 1;
        }
        try {
            return await task();
        } finally {
            const wake = queue.shift();
            if (wake) wake();
            else active -= 1;
        }
    };
}

// 在解析媒体前固定会话，排队、读取文件或上传期间切换账号都要停止旧批次。
export function sessionUploadQueue(limit: ReturnType<typeof createConcurrencyLimiter>, signal?: AbortSignal, session = captureUserSession()) {
    return <T>(upload: () => Promise<T>) =>
        limit(async () => {
            assertCurrentUserSession(session);
            signal?.throwIfAborted();
            const result = await upload();
            assertCurrentUserSession(session);
            return result;
        });
}
