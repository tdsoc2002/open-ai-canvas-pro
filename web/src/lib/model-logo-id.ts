export type ModelBrandSeries = {
    key: string;
    label: string;
    icon: string;
    pattern: RegExp;
    iconAliases?: string[];
};

// 具体产品系列排在通用厂商之前，避免 Veo/Nano Banana 先命中 Google、GPT Image 先命中 OpenAI 或 Seedance 先命中豆包。
export const MODEL_BRAND_SERIES: ModelBrandSeries[] = [
    { key: "Seedance", label: "Seedance", icon: "ByteDance", pattern: /即梦.*(?:视频|seedance)|(?:^|[\s._-])seedance(?=$|[\s._-]|\d)/i },
    { key: "Seedream", label: "Seedream", icon: "Jimeng", pattern: /即梦|(?:^|[\s._-])seedream(?=$|[\s._-]|\d)/i, iconAliases: ["jimeng"] },
    { key: "NanoBanana", label: "Nano Banana", icon: "NanoBanana", pattern: /nano[\s._-]*banana/i },
    { key: "GPTImage", label: "GPT Image", icon: "OpenAI", pattern: /^(?:gpt[\s._-]*image|dall[\s._-]*e)(?=$|[\s._-]|\d)/i, iconAliases: ["dalle"] },
    { key: "Sora", label: "Sora", icon: "Sora", pattern: /(?:^|[\s._-])sora(?=$|[\s._-]|\d)/i },
    { key: "HappyWan", label: "HappyWan", icon: "HappyHorse", pattern: /happy[\s._-]*(?:wan|horse)|(?:^|[\s._-])hw[\s._-]*prime/i, iconAliases: ["happyhorse"] },
    { key: "Wan", label: "Wan", icon: "Qwen", pattern: /万相|(?:^|[\s._-])wan(?:x|xiang)?(?=$|[\s._-]|\d)/i },
    { key: "Kling", label: "可灵", icon: "Kling", pattern: /可灵|(?:^|[\s._-])kling(?:ai)?(?=$|[\s._-]|\d)/i },
    { key: "Kolors", label: "可图", icon: "Kolors", pattern: /可图|(?:^|[\s._-])kolors(?=$|[\s._-]|\d)/i },
    { key: "Veo", label: "Veo", icon: "Gemini", pattern: /(?:^|[\s._-])veo(?=$|[\s._-]|\d)/i },
    { key: "Imagen", label: "Imagen", icon: "Gemini", pattern: /(?:^|[\s._-])imagen(?=$|[\s._-]|\d)/i },
    { key: "MAGI", label: "MAGI", icon: "Magic", pattern: /(?:^|[\s._-])magi(?=$|[\s._-]|\d)/i },
    { key: "MiniMax", label: "MiniMax", icon: "Minimax", pattern: /海螺|(?:^|[\s._-])(?:minimax|hailuo|abab)(?=$|[\s._-]|\d)/i, iconAliases: ["hailuo"] },
    { key: "Midjourney", label: "Midjourney", icon: "Midjourney", pattern: /(?:^|[\s._-])(?:midjourney|mj|niji)(?=$|[\s._-]|\d)/i },
    { key: "Flux", label: "Flux", icon: "Flux", pattern: /(?:^|[\s._-])flux(?=$|[\s._-]|\d)/i, iconAliases: ["bfl"] },
    { key: "Vidu", label: "Vidu", icon: "Vidu", pattern: /(?:^|[\s._-])vidu(?=$|[\s._-]|\d)/i },
    { key: "Runway", label: "Runway", icon: "Runway", pattern: /(?:^|[\s._-])(?:runway|gen-[34])(?=$|[\s._-]|\d)/i },
    { key: "Luma", label: "Luma", icon: "Luma", pattern: /(?:^|[\s._-])(?:luma|ray[\s._-]*2|dream[\s._-]*machine)(?=$|[\s._-]|\d)/i, iconAliases: ["dreammachine"] },
    { key: "Pika", label: "Pika", icon: "Pika", pattern: /(?:^|[\s._-])pika(?=$|[\s._-]|\d)/i },
    { key: "PixVerse", label: "PixVerse", icon: "PixVerse", pattern: /(?:^|[\s._-])pixverse(?=$|[\s._-]|\d)/i },
    { key: "Ideogram", label: "Ideogram", icon: "Ideogram", pattern: /(?:^|[\s._-])ideogram(?=$|[\s._-]|\d)/i },
    { key: "Recraft", label: "Recraft", icon: "Recraft", pattern: /(?:^|[\s._-])recraft(?=$|[\s._-]|\d)/i },
    { key: "Stability", label: "Stability", icon: "Stability", pattern: /(?:^|[\s._-])(?:stable[\s._-]*diffusion|sdxl|sd3|stability)(?=$|[\s._-]|\d)/i },
    { key: "Suno", label: "Suno", icon: "Suno", pattern: /(?:^|[\s._-])suno(?=$|[\s._-]|\d)/i },
    { key: "Udio", label: "Udio", icon: "Udio", pattern: /(?:^|[\s._-])udio(?=$|[\s._-]|\d)/i },
    { key: "ElevenLabs", label: "ElevenLabs", icon: "ElevenLabs", pattern: /(?:^|[\s._-])eleven[\s._-]*labs?(?=$|[\s._-]|\d)/i },
    { key: "FishAudio", label: "Fish Audio", icon: "FishAudio", pattern: /(?:^|[\s._-])fish[\s._-]*(?:audio|speech)(?=$|[\s._-]|\d)/i },
    { key: "DeepSeek", label: "DeepSeek", icon: "DeepSeek", pattern: /深度求索|(?:^|[\s._-])deepseek(?=$|[\s._-]|\d)/i },
    { key: "Hunyuan", label: "腾讯混元", icon: "Hunyuan", pattern: /混元|(?:^|[\s._-])hunyuan/i, iconAliases: ["tencent"] },
    { key: "ChatGLM", label: "智谱 GLM", icon: "ChatGLM", pattern: /智谱|(?:^|[\s._-])(?:chatglm|cogview|cogvideox?|glm|zhipu)(?=$|[\s._-]|\d)/i, iconAliases: ["zhipu", "cogview", "cogvideo"] },
    { key: "Kimi", label: "Kimi", icon: "Kimi", pattern: /月之暗面|(?:^|[\s._-])(?:kimi|moonshot(?:ai)?)(?=$|[\s._-]|\d)/i, iconAliases: ["moonshot"] },
    { key: "Stepfun", label: "阶跃星辰", icon: "Stepfun", pattern: /阶跃|(?:^|[\s._-])(?:stepfun|step)(?=$|[\s._-]|\d)/i },
    { key: "XiaomiMiMo", label: "小米 MiMo", icon: "XiaomiMiMo", pattern: /小米|(?:^|[\s._-])mimo(?=$|[\s._-]|\d)/i },
    { key: "Qwen", label: "通义千问", icon: "Qwen", pattern: /千问|(?:^|[\s._-])qwen(?=$|[\s._-]|\d)/i, iconAliases: ["alibaba"] },
    { key: "Doubao", label: "豆包", icon: "Doubao", pattern: /豆包|(?:^|[\s._-])doubao(?=$|[\s._-]|\d)/i, iconAliases: ["bytedance"] },
    { key: "OpenAI", label: "OpenAI", icon: "OpenAI", pattern: /(?:^|[\s._-])(?:openai|chatgpt|gpt|o[134])(?=$|[\s._-]|\d)/i },
    { key: "Claude", label: "Claude", icon: "Claude", pattern: /(?:^|[\s._-])(?:claude|anthropic)(?=$|[\s._-]|\d)/i, iconAliases: ["anthropic"] },
    { key: "Gemini", label: "Gemini", icon: "Gemini", pattern: /(?:^|[\s._-])(?:gemini|gemma|google)(?=$|[\s._-]|\d)/i, iconAliases: ["google"] },
    { key: "Grok", label: "Grok", icon: "Grok", pattern: /(?:^|[\s._-])(?:grok|xai)(?=$|[\s._-]|\d)/i, iconAliases: ["xai"] },
];

export function matchModelBrandSeries(displayName?: string, modelKey?: string, configuredIcon?: string): ModelBrandSeries | undefined {
    const cleanName = displayName?.trim() ?? "";
    if (cleanName && cleanName !== "未分类" && cleanName !== "系统模型") {
        const byName = MODEL_BRAND_SERIES.find((item) => item.pattern.test(cleanName));
        if (byName) return byName;
    }
    const rawKey = modelKey?.trim() ?? "";
    const baseKey = rawKey ? rawKey.slice(rawKey.lastIndexOf("/") + 1) : "";
    if (baseKey && cleanName !== "未分类") {
        const byKey = MODEL_BRAND_SERIES.find((item) => item.pattern.test(baseKey));
        if (byKey) return byKey;
    }
    const icon = configuredIcon?.trim().toLowerCase() ?? "";
    if (icon) {
        return MODEL_BRAND_SERIES.find((item) => item.icon.toLowerCase() === icon || item.iconAliases?.includes(icon));
    }
    return undefined;
}

// VOD 视频产品使用各自官网的图标，避免覆盖同厂商的文本、图片模型。
export const vodProductLogos = new Map([
    ["vod:Seedance", "/icons/seedance.png"],
    ["vod:HappyWan", "/icons/happywan.svg"],
    ["vod:Kling", "/icons/kling.png"],
    ["vod:MiniMax", "/icons/hailuo.png"],
    ["vod:MAGI", "/icons/magi.svg"],
    ["vod:Wan", "/icons/wan.png"],
]);

export function inferModelBrandIcon(displayName?: string, modelKey?: string, protocol?: string): string {
    if (displayName?.trim() === "未分类") return "";
    const brand = matchModelBrandSeries(displayName, modelKey);
    if (!brand) return "";
    const productId = `vod:${brand.key}`;
    return protocol === "tencent-vod-vs" && vodProductLogos.has(productId) ? productId : brand.icon;
}

// 目录手写 ID 与品牌组件的大小写可能不同；未直接命中目录时尝试按品牌系列别名解析。
export function createModelLogoResolver(ids: string[]) {
    const canonical = new Map(ids.map((id) => [id.toLowerCase(), id]));
    return (value?: string): string | undefined => {
        const id = value?.trim();
        if (!id) return undefined;
        const direct = canonical.get(id.toLowerCase());
        if (direct) return direct;
        const inferred = inferModelBrandIcon(id);
        return inferred ? canonical.get(inferred.toLowerCase()) : undefined;
    };
}
