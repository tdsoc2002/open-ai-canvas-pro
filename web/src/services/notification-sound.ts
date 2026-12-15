let chime: HTMLAudioElement | undefined;
let unlocked = false;

// 在内存中合成一次原来的双音提示。HTMLAudioElement 异步打开输出设备，
// 不在首次指针事件中同步初始化实时 AudioContext。
function successChime() {
    if (chime) return chime;
    const rate = 16000;
    const samples = new Int16Array(rate * 0.56);
    for (const [frequency, offset, length] of [
        [784, 0.02, 0.32],
        [1175, 0.13, 0.42],
    ]) {
        const start = Math.round(offset * rate);
        for (let i = 0; i < length * rate; i++) {
            const t = i / rate;
            const envelope = t < 0.012 ? t / 0.012 : (length - t) / (length - 0.012);
            const gain = 0.16 * 0.0001 * Math.pow(9000, envelope);
            samples[start + i] += Math.round(32767 * gain * Math.sin(2 * Math.PI * frequency * t));
        }
    }
    const wav = new Uint8Array(44 + samples.byteLength);
    const header = new DataView(wav.buffer);
    const tag = (offset: number, value: string) =>
        wav.set(
            [...value].map((c) => c.charCodeAt(0)),
            offset,
        );
    tag(0, "RIFF");
    header.setUint32(4, 36 + samples.byteLength, true);
    tag(8, "WAVEfmt ");
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true);
    header.setUint16(22, 1, true);
    header.setUint32(24, rate, true);
    header.setUint32(28, rate * 2, true);
    header.setUint16(32, 2, true);
    header.setUint16(34, 16, true);
    tag(36, "data");
    header.setUint32(40, samples.byteLength, true);
    for (let i = 0; i < samples.length; i++) header.setInt16(44 + i * 2, samples[i], true);
    chime = new Audio("data:audio/wav;base64," + btoa(String.fromCharCode(...wav)));
    return chime;
}

/** 在用户手势内静音解锁同一个播放元素，后续后台通知也可复用。 */
export function installNotificationAudioUnlock() {
    if (unlocked || typeof Audio === "undefined") return;
    let unlocking = false;
    const remove = () => {
        window.removeEventListener("pointerup", unlock, true);
        window.removeEventListener("keydown", unlock, true);
    };
    const unlock = () => {
        if (unlocking || navigator.userActivation?.isActive === false) return;
        const audio = successChime();
        if (!audio.paused) return;
        unlocking = true;
        audio.muted = true;
        void audio.play().then(
            () => {
                unlocked = true;
                remove();
                if (audio.muted) {
                    audio.pause();
                    audio.currentTime = 0;
                    audio.muted = false;
                }
            },
            () => {
                unlocking = false;
                audio.muted = false;
            },
        );
    };
    window.addEventListener("pointerup", unlock, true);
    window.addEventListener("keydown", unlock, true);
    return remove;
}

export function playGenerationSuccessSound() {
    if (typeof Audio === "undefined") return;
    const audio = successChime();
    audio.muted = false;
    audio.currentTime = 0;
    // 未获得浏览器自动播放许可时不打断用户操作。
    void audio.play().catch(() => undefined);
}
