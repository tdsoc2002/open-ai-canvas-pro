import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { getCachedResourceBlob } from "@/services/resource-blob-cache";
import { resolveAudioSource, type CanvasAudioSource } from "@/services/canvas-audio-playback";

let decoder: OfflineAudioContext | undefined;
let decoding = Promise.resolve();
const waveformCache = new Map<string, Promise<number[]>>();

export const AUDIO_WAVEFORM_BARS = 64;
export const AUDIO_WAVEFORM_VERSION = 2;

/**
 * 从已解码的 AudioBuffer 中提取指定柱数的归一化波形峰值（静音为 0，有声范围 0.12 ~ 1.0）。
 * 结合峰值（捕捉瞬态辅音/鼓点）与 RMS（反映感知响度），采用非线性动态范围缩放，
 * 静音段沉降贴平中心虚线，有声段对称伸展，呈现精细真实的声波形态。
 */
export function computeWaveformPeaks(buffer: AudioBuffer, barCount = AUDIO_WAVEFORM_BARS): number[] {
    const channelCount = buffer.numberOfChannels;
    const length = buffer.length;
    if (length === 0 || barCount <= 0) return Array(barCount).fill(0);

    const c0 = buffer.getChannelData(0);
    const c1 = channelCount > 1 ? buffer.getChannelData(1) : null;
    const blockSize = Math.max(1, Math.floor(length / barCount));
    const rawPeaks: number[] = [];

    for (let i = 0; i < barCount; i++) {
        const start = i * blockSize;
        const end = Math.min(start + blockSize, length);
        if (start >= length) {
            rawPeaks.push(0);
            continue;
        }
        let peak = 0;
        let sumSquares = 0;
        let sampleCount = 0;
        // 单个采样块限制最多采样 2000 点，大幅加速长音频解析，避免卡顿
        const step = Math.max(1, Math.floor((end - start) / 2000));
        for (let j = start; j < end; j += step) {
            const val = c1 ? (Math.abs(c0[j]) + Math.abs(c1[j])) * 0.5 : Math.abs(c0[j]);
            if (val > peak) peak = val;
            sumSquares += val * val;
            sampleCount++;
        }
        const rms = sampleCount > 0 ? Math.sqrt(sumSquares / sampleCount) : 0;
        // RMS 占比 65%，Peak 占比 35%，让持续发音与过渡音的能量反差显著增强
        rawPeaks.push(peak * 0.35 + rms * 0.65);
    }

    const maxPeak = Math.max(...rawPeaks, 0.0001);

    return rawPeaks.map((val) => {
        const ratio = val / maxPeak;
        // 采用 1.8 幂次展开动态范围，低响度/底噪迅速压低，重音与高潮充分拔高，对比极鲜明
        const powered = Math.pow(Math.max(0, ratio), 1.8);
        if (powered < 0.015) return 0; // 静音/微弱底噪沉降为 0（露出中心基准虚线）
        const clamped = 0.05 + 0.95 * powered;
        return Math.round(clamped * 1000) / 1000;
    });
}

// 仅需 PCM 峰值，不打开播放设备。串行解码避免同时保留多段完整的 AudioBuffer。
export function decodeAudioWaveform(blob: Blob, barCount = AUDIO_WAVEFORM_BARS) {
    const result = decoding.then(async () => {
        decoder ??= new OfflineAudioContext(1, 1, 24000);
        const buffer = await decoder.decodeAudioData(await blob.arrayBuffer());
        return computeWaveformPeaks(buffer, barCount);
    });
    decoding = result.then(
        () => undefined,
        () => undefined,
    );
    return result;
}

export async function loadAudioWaveform(source: CanvasAudioSource, barCount = AUDIO_WAVEFORM_BARS): Promise<number[]> {
    const id = source.storageKey || source.content;
    if (!id) return [];
    const session = captureUserSession();
    const key = `${session.version}:${session.scope}:${barCount}:${id}`;
    const cached = waveformCache.get(key);
    if (cached) return cached;

    const promise = (async () => {
        let blob: Blob | null = null;
        if (source.storageKey) {
            try {
                blob = await getCachedResourceBlob(source.storageKey);
            } catch {
                // 缓存不可用时沿用播放器的访问地址。
            }
        }
        assertCurrentUserSession(session);
        if (!blob) {
            const url = await resolveAudioSource(source);
            if (!url) throw new Error("缺少音频播放地址");
            const response = await fetch(url, { credentials: "include", signal: session.signal });
            if (!response.ok) throw new Error(`音频读取失败 (${response.status})`);
            blob = await response.blob();
        }
        const peaks = await decodeAudioWaveform(blob, barCount);
        assertCurrentUserSession(session);
        return peaks;
    })();
    // 内联媒体不留在 Map 的键中，常驻缓存只保留少量资源的峰值。
    if (!id.startsWith("data:")) {
        if (waveformCache.size >= 256) waveformCache.delete(waveformCache.keys().next().value!);
        waveformCache.set(key, promise);
        void promise.catch(() => {
            if (waveformCache.get(key) === promise) waveformCache.delete(key);
        });
    }
    return promise;
}
