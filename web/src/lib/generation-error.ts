export class CanvasGenerationDurableAckError extends Error {
    readonly cause: unknown;

    constructor(cause: unknown) {
        super(cause instanceof Error ? cause.message : "画布生成副作用持久化失败");
        this.name = "CanvasGenerationDurableAckError";
        this.cause = cause;
    }
}

export function isCanvasGenerationDurableAckError(error: unknown): error is CanvasGenerationDurableAckError {
    return error instanceof CanvasGenerationDurableAckError;
}

export const CONTENT_MODERATION_ERROR_CODE = "sensitive_words_detected";

export const CONTENT_MODERATION_MESSAGE = "内容审核未通过，本次平台积分未扣除或已退还。请修改提示词后重新生成。";
export const CANVAS_SYNC_PENDING_GENERATION_MESSAGE = "画布仍在同步到云端，本次生成尚未提交，请稍后重新提交";
const LEGACY_CANVAS_SYNC_PENDING_MESSAGE = "云端仍在处理，当前编辑可继续";

export function isCanvasSyncPendingGenerationError(error: unknown): boolean {
    return error instanceof Error && error.name === "CanvasSyncPendingError";
}
const PROMPT_MODERATION_MESSAGE = "提示词未通过内容审核。请检查是否有错别字或容易引起误解的用词，修改后重新生成。";
const PROMPT_REJECTION = /Green net check rejected text \(input\)|提示词未通过内容审核/i;

const UPSTREAM_LINK_PLACEHOLDER = "[链接已隐藏]";
const UPSTREAM_HOST_PLACEHOLDER = "[地址已隐藏]";
const UPSTREAM_URL_PATTERN = /https?:\/\/[^\s<>"'，。；）]+/gi;
const UPSTREAM_NETWORK_OPERATION_PATTERN = /\b(?:dial|read|write|proxyconnect)\s+tcp\s+\S+/gi;
const UPSTREAM_IPV4_PATTERN = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g;
const USER_VISIBLE_TASK_ID_PATTERN = /\btask[_-][a-z0-9][a-z0-9_-]{2,}\b/gi;

const DEFAULT_GENERATION_ERROR_MESSAGE = "生成失败，请稍后重试。";
const NETWORK_ERROR_MESSAGE = "网络异常。";
const MODEL_CAPABILITY_ERROR_MESSAGE = "所选模型不支持当前生成方式或输入，请切换模型或调整输入后重试。";
const MODEL_PARAMETER_ERROR_MESSAGE = "当前模型不支持这组参数或参考素材，请调整输入或切换模型后重试。";
const MODEL_SERVICE_ERROR_MESSAGE = "模型服务处理失败，请稍后重试或换用其他模型。";
const MODEL_CONFIG_UPDATED_MESSAGE = "模型配置已更新，请重新生成。";
const MODEL_UNAVAILABLE_MESSAGE = "当前模型暂不可用，请换用其他模型后再试。";
const MODEL_EMPTY_RESULT_MESSAGE = "模型未返回生成结果，请稍后重试。";
const MODEL_RESULT_FETCH_ERROR_MESSAGE = "生成结果获取失败，请稍后重试。";

const INTERNAL_TASK_WRAPPER_PATTERN = /^(?:声明式协议任务失败|异步音频生成失败)(?:（任务\s*[^）]+）)?[:：]\s*/i;

const REASON_MESSAGES: Record<string, string> = {
    model_price_not_configured: "当前模型暂未配置价格，请换用其他模型或联系管理员。",
    model_route_unavailable: "当前模型暂时没有可用渠道，请稍后重试或换用其他模型。",
    provider_request_failed: MODEL_SERVICE_ERROR_MESSAGE,
    model_catalog_mismatch: "模型配置已更新，请重新选择模型后再试。",
    invalid_model_selection: "模型选择无效，请重新选择模型后再试。",
    quota_exceeded: "积分或额度不足，请充值后再试。",
    agent_history_capacity_exceeded: "Agent 历史容量不足，请联系管理员调高 Agent 历史额度或清理历史。",
    storage_capacity_exceeded: "账号存储空间不足，请清理素材或购买存储空间后再试。",
    storage_read_only: "账号已超出存储容量且宽限期已结束，当前为只读状态。请删除素材或购买存储空间。",
    drama_budget_exhausted: "这部短剧已达到预算上限（含画布精修花费），请在短剧设置里提高预算后再生成。",
    rate_limited: "请求过于频繁，请稍后再试。",
    timeout: "模型服务响应超时，请稍后再试。",
    bad_gateway: "模型服务暂时不可用，请稍后再试。",
    unavailable: "模型服务暂时不可用，请稍后再试。",
    upstream_dns_failed: "模型服务暂时不可用，请稍后再试。",
    unauthorized: "当前登录状态或权限不足，请重新登录后再试。",
    forbidden: "当前账号没有执行此操作的权限。",
    failed_precondition: "当前请求条件不满足，请检查输入或换用其他模型。",
    conflict: "请求状态已发生变化，请刷新后再试。",
    internal: "系统暂时无法完成生成，请稍后再试。",
};

// 用户可见文案（画布失败原因、积分流水备注）不能出现上游地址；
// 与后端 redactUpstreamAddress 保持同一套占位符。
export function redactUpstreamAddress(value: string) {
    if (!value.trim()) return value;
    return value
        .replace(UPSTREAM_URL_PATTERN, UPSTREAM_LINK_PLACEHOLDER)
        .replace(UPSTREAM_NETWORK_OPERATION_PATTERN, (match) => {
            const fields = match.split(/\s+/);
            return fields.length >= 2 ? `${fields[0]} ${fields[1]} ${UPSTREAM_HOST_PLACEHOLDER}:` : UPSTREAM_HOST_PLACEHOLDER;
        })
        .replace(UPSTREAM_IPV4_PATTERN, UPSTREAM_HOST_PLACEHOLDER);
}

const uncertainSubmissionErrors = new WeakSet<object>();

export function markTaskSubmissionOutcomeUncertain<T>(error: T): T {
    if (error && (typeof error === "object" || typeof error === "function")) {
        uncertainSubmissionErrors.add(error as object);
    }
    return error;
}

export function isTaskSubmissionOutcomeUncertain(error: unknown): boolean {
    return Boolean(error && (typeof error === "object" || typeof error === "function") && uncertainSubmissionErrors.has(error as object));
}

export type GenerationFailureMetadata = {
    errorDetails: string;
    generationErrorCode?: string;
    failedPromptFingerprint?: string;
    taskStage?: "submission_unknown";
    submissionFailed?: undefined;
};

export function generationFailureMetadata(error: unknown, prompt: string): GenerationFailureMetadata {
    const uncertain = isTaskSubmissionOutcomeUncertain(error) ? ({ taskStage: "submission_unknown", submissionFailed: undefined } as const) : undefined;
    const raw = rawGenerationError(error);
    if (!isContentModerationError(raw)) return { errorDetails: generationErrorMessage(error), ...uncertain };
    return {
        errorDetails: generationErrorMessage(error),
        generationErrorCode: CONTENT_MODERATION_ERROR_CODE,
        failedPromptFingerprint: generationPromptFingerprint(prompt),
        ...uncertain,
    };
}

export function generationErrorMessage(error: unknown) {
    if (isCanvasSyncPendingGenerationError(error)) return CANVAS_SYNC_PENDING_GENERATION_MESSAGE;
    const original = unwrapInternalTaskFailure(rawGenerationError(error));
    if (original === LEGACY_CANVAS_SYNC_PENDING_MESSAGE) return CANVAS_SYNC_PENDING_GENERATION_MESSAGE;
    if (PROMPT_REJECTION.test(original)) return PROMPT_MODERATION_MESSAGE;
    if (/input image may be related to copyright/i.test(original)) return "版权审核未通过。参考图片可能涉及版权，请更换有权使用的图片后再试。";
    if (/output video may be related to copyright/i.test(original)) return "版权审核未通过。生成的视频可能涉及版权，请调整提示词或更换参考素材后再试。";
    const protocolMessage = protocolUserFacingMessage(original);
    if (protocolMessage) return protocolMessage;
    const upstreamIndex = original.indexOf("；上游：");
    if (upstreamIndex >= 0) {
        const prefix = original.slice(0, upstreamIndex).trim();
        if (isContentModerationError(prefix)) return CONTENT_MODERATION_MESSAGE;
        const prefixProtocolMessage = protocolUserFacingMessage(prefix);
        const hint = actionableUpstreamReason(original.slice(upstreamIndex + "；上游：".length));
        if (prefixProtocolMessage) return hint ? `${prefixProtocolMessage.replace(/。$/, "")}；${hint}` : prefixProtocolMessage;
        if (hint) return sanitizeUserVisibleError(prefix ? `${prefix}；${hint}` : hint);
    }
    const raw = sanitizeUserVisibleError(original);
    if (isContentModerationError(raw)) return contentModerationMessage(raw);
    const sanitizedProtocolMessage = protocolUserFacingMessage(raw);
    if (sanitizedProtocolMessage) return sanitizedProtocolMessage;

    const reason = structuredErrorReason(error);
    if (reason === "model_capability_not_supported") return MODEL_CAPABILITY_ERROR_MESSAGE;
    if (reason === "invalid_argument" && isModelCapabilityFailure(raw)) return MODEL_CAPABILITY_ERROR_MESSAGE;
    if (reason === "invalid_argument" && isModelParameterFailure(raw)) return MODEL_PARAMETER_ERROR_MESSAGE;
    if (reason && REASON_MESSAGES[reason]) return REASON_MESSAGES[reason];

    const providerMessage = extractStructuredProviderMessage(raw) || extractWrappedProviderMessage(raw);
    const displayMessage = unwrapInternalTaskFailure(providerMessage || raw);
    if (isContentModerationError(displayMessage)) return contentModerationMessage(displayMessage);
    const displayProtocolMessage = protocolUserFacingMessage(displayMessage);
    if (displayProtocolMessage) return displayProtocolMessage;
    const resourceStorageMessage = resourceStorageFailureMessage(raw) || resourceStorageFailureMessage(displayMessage);
    if (resourceStorageMessage) return resourceStorageMessage;
    if (isNetworkFailure(displayMessage)) return NETWORK_ERROR_MESSAGE;
    if (!providerMessage && !keepsProviderDetail(displayMessage)) {
        if (hasHttpStatus(raw, 429)) return "服务当前繁忙，请稍后重试。";
        if (hasHttpStatus(raw, 401, 403)) return "生成服务鉴权失败，请检查渠道配置。";
        if (hasHttpStatus(raw, 404)) return "生成服务地址不可用，请检查渠道配置。";
        if (hasHttpStatus(raw, 500, 502, 503, 504)) return REASON_MESSAGES.unavailable;
        if (containsInfrastructureDetails(raw)) return NETWORK_ERROR_MESSAGE;
    }
    if (isModelCapabilityFailure(displayMessage)) return MODEL_CAPABILITY_ERROR_MESSAGE;
    if (isModelParameterFailure(displayMessage)) return MODEL_PARAMETER_ERROR_MESSAGE;
    if (keepsProviderDetail(displayMessage)) return displayMessage;
    if (isTechnicalProviderMessage(displayMessage)) return MODEL_SERVICE_ERROR_MESSAGE;
    return displayMessage || DEFAULT_GENERATION_ERROR_MESSAGE;
}

export function generationErrorPresentation(message: string, fallbackTitle = "生成未完成") {
    if (message === MODEL_SERVICE_ERROR_MESSAGE || message === DEFAULT_GENERATION_ERROR_MESSAGE) {
        return { title: fallbackTitle, description: "任务记录中没有具体原因。请稍后重新生成或切换模型。" };
    }
    const cause = /^([^。\n]{1,30})。((?:请|需要).+)$/.exec(message);
    if (cause) return { title: cause[1], description: cause[2] };
    return { title: fallbackTitle, description: message };
}

function contentModerationMessage(raw: string) {
    return CONTENT_MODERATION_MESSAGE;
}

function sanitizeUserVisibleError(value: string) {
    const redacted = redactUpstreamAddress(value);
    const marker = "；上游：";
    const index = redacted.indexOf(marker);
    const prefix = index >= 0 ? redacted.slice(0, index) : redacted;
    const detail = index >= 0 ? redacted.slice(index + marker.length) : "";
    const actionable = actionableUpstreamReason(detail);
    const result = actionable ? `${prefix}${prefix ? "；" : ""}${actionable}` : prefix;
    return result.replace(USER_VISIBLE_TASK_ID_PATTERN, "[任务标识已隐藏]");
}

function actionableUpstreamReason(value: string) {
    const lower = value.toLowerCase();
    const image = lower.includes("image") || lower.includes("图片") || lower.includes("file") || lower.includes("参考图");
    const tooLarge = lower.includes("too large") || lower.includes("exceed") || lower.includes("超过") || lower.includes("25mb") || lower.includes("25 mb");
    if (image && tooLarge) return "参考图片超过模型支持的大小限制，请压缩图片后重试。";
    if (lower.includes("model_not_found") || lower.includes("model not found") || lower.includes("无可用渠道")) return "当前模型暂无可用渠道，请更换模型或联系管理员。";
    if (image && (lower.includes("unsupported size") || lower.includes("图片尺寸不支持") || lower.includes("unsupported format") || lower.includes("图片格式不支持"))) return "参考图片的尺寸或格式不符合模型要求，请调整图片后重试。";
    return "";
}

export function generationErrorCode(error: unknown) {
    if (error && typeof error === "object" && "code" in error && typeof (error as { code?: unknown }).code === "string") {
        const code = (error as { code: string }).code;
        if (/^(?:model|provider|origin)_[a-z0-9_]{2,80}$/.test(code)) return code;
    }
    return undefined;
}

export function isContentModerationError(value: unknown) {
    const text = value instanceof Error ? value.message : String(value || "");
    return PROMPT_REJECTION.test(text) || text.toLowerCase().includes(CONTENT_MODERATION_ERROR_CODE) || text.includes("内容审核未通过");
}

export function unchangedModeratedPrompt(metadata: { errorDetails?: string; generationErrorCode?: string; failedPromptFingerprint?: string } | undefined, prompt: string) {
    const moderationFailure = metadata?.generationErrorCode === CONTENT_MODERATION_ERROR_CODE || isContentModerationError(metadata?.errorDetails);
    if (!moderationFailure) return false;
    if (!metadata?.failedPromptFingerprint) return true;
    return metadata.failedPromptFingerprint === generationPromptFingerprint(prompt);
}

// 指纹只用于识别“原样重试”，不是安全或鉴权用途。
export function generationPromptFingerprint(value: string) {
    const normalized = value.trim().replace(/\s+/g, " ");
    let hash = 2166136261;
    for (let index = 0; index < normalized.length; index += 1) {
        hash ^= normalized.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return `${normalized.length}:${(hash >>> 0).toString(36)}`;
}

function rawGenerationError(error: unknown) {
    if (error instanceof Error) return error.message.trim();
    if (typeof error === "string") return error.trim();
    return providerPayloadMessage(error);
}

function structuredErrorReason(error: unknown): string | undefined {
    if (!error || typeof error !== "object") return undefined;
    const record = error as Record<string, unknown>;
    if (typeof record.reason === "string" && record.reason.trim()) return record.reason.trim().toLowerCase();
    if (record.cause && record.cause !== error) return structuredErrorReason(record.cause);
    return undefined;
}

function isModelCapabilityFailure(value: string) {
    return /所选模型不支持当前请求|模型不支持当前请求|不支持操作\s+|能力类型不匹配/i.test(value);
}

function isModelParameterFailure(value: string) {
    return /不支持参数|超出支持范围|数量需在|至少需要\s+\d+\s+个|暂时无法满足这组输入和参数/i.test(value);
}

function isTechnicalProviderMessage(value: string) {
    const text = value.trim();
    if (!text) return false;
    if (/(?:provider request failed|invalid_request_error|internal_server_error|bad_request|unauthorized|forbidden|not_found|upstream_error|request failed with status code|http\s*\d{3})/i.test(text)) return true;
    // 纯英文的 SDK/网关错误通常不是面向终端用户的说明；中文供应商原因仍允许展示。
    return !/[\u3400-\u9fff]/.test(text) && /^[\w .,:;_/'"()\-]+$/.test(text) && text.length > 18;
}

function keepsProviderDetail(value: string) {
    const marker = "；上游：";
    const index = value.indexOf(marker);
    if (index < 0) return false;
    const detail = value.slice(index + marker.length).trim();
    if (!detail || isNetworkFailure(detail) || containsInfrastructureDetails(detail)) return false;
    return !/\bHTTP\s*5\d{2}\b/i.test(detail);
}

function extractStructuredProviderMessage(raw: string) {
    for (let index = raw.indexOf("{"); index >= 0; index = raw.indexOf("{", index + 1)) {
        try {
            const message = providerPayloadMessage(JSON.parse(raw.slice(index).trim()));
            if (message) return message;
        } catch {
            // 上游常把 JSON 拼在 HTTP 状态后；不是完整 JSON 时继续尝试下一个对象起点。
        }
    }
    return "";
}

function extractWrappedProviderMessage(raw: string) {
    const interfaceFailure = raw.match(/^接口请求失败[:：]\s*(.*)$/s);
    const requestFailure = raw.match(/^Request failed with status code \d{3}\s*[:：-]?\s*(.+)$/is);
    const wrapped = interfaceFailure?.[1] ?? requestFailure?.[1];
    if (!wrapped) return "";
    const message = wrapped.replace(/^\d{3}(?:\s+(?:Bad Gateway|Service Unavailable|Gateway Timeout|Internal Server Error|Not Found|Unauthorized|Forbidden|Too Many Requests))?\s*[:：-]?\s*/i, "").trim();
    return message && !containsInfrastructureDetails(message) ? message : "";
}

function providerPayloadMessage(payload: unknown): string {
    if (typeof payload === "string") return payload.trim();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "";
    const record = payload as Record<string, unknown>;
    if (record.error && typeof record.error === "object") {
        const nested = providerPayloadMessage(record.error);
        if (nested) return nested;
    }
    for (const key of ["message", "msg", "detail"] as const) {
        const value = record[key];
        if (typeof value === "string" && value.trim()) return value.trim();
    }
    return typeof record.error === "string" ? record.error.trim() : "";
}

function isNetworkFailure(value: string) {
    return /\b(?:dial tcp|connection refused|connection reset|no such host|i\/o timeout|context deadline exceeded|network error|failed to fetch|fetch failed|socket hang up|econnrefused|econnreset|etimedout)\b/i.test(value);
}

function hasHttpStatus(value: string, ...statuses: number[]) {
    return statuses.some((status) => new RegExp(`\\b${status}\\b`).test(value));
}

function containsInfrastructureDetails(value: string) {
    return /(?:接口请求失败|Request failed with status code|https?:\/\/|\b(?:GET|POST|PUT|PATCH|DELETE)\s+["']?|Bad Gateway|Service Unavailable|Gateway Timeout|upstream_error)/i.test(value);
}

function resourceStorageFailureMessage(value: string) {
    if (!value) return "";
    if (/\bUserDisable\b/i.test(value)) return "对象存储账号已停用，请检查或更换对象存储配置。";
    if (/(?:参考(?:图片|媒体)上传失败|OSS 上传失败|对象存储|腾讯云 COS|七牛云|火山引擎 TOS)/i.test(value)) {
        return "参考素材上传到对象存储失败，请检查对象存储配置后重试。";
    }
    return "";
}

function unwrapInternalTaskFailure(value: string) {
    const trimmed = value.trim();
    const unwrapped = trimmed.replace(INTERNAL_TASK_WRAPPER_PATTERN, "").trim();
    return unwrapped || trimmed;
}

function protocolUserFacingMessage(value: string) {
    const text = value.trim();
    if (!text) return "";
    if (/^(?:上游返回失败状态|failed|error|unknown(?:[_\s]+error)?)$/i.test(text)) return MODEL_SERVICE_ERROR_MESSAGE;
    if (/(?:已锁定发行包.*不可用|请为协议\s+\S+\s+选择可用的插件发行版本|找不到原(?:图片任务|任务的结果清单)协议|任务原始渠道模型绑定无效|原任务的渠道地址或凭据已更换|原拆层模型未配置专用拆层协议)/i.test(text)) {
        return MODEL_CONFIG_UPDATED_MESSAGE;
    }
    if (/(?:请求协议\s+\S+\s+(?:已停用|的插件或版本冲突)|接口类型\s+\S+\s+(?:未安装|当前不可用)|(?:当前|指定的|系统)模型(?:尚未|未)(?:配置|选择)(?:可用)?请求协议|系统模型的请求协议不可用|请选择有效的模型请求协议|协议运行时未初始化)/i.test(text)) {
        return MODEL_UNAVAILABLE_MESSAGE;
    }
    if (/协议(?:缺少|需要先在渠道中配置).*Secret Key/i.test(text)) {
        return "当前模型服务密钥未配置完整，请检查渠道配置或换用其他模型。";
    }
    if (
        /(?:声明式协议已完成但没有返回(?:结果|媒体地址)|声明式协议结果清单没有返回媒体地址|声明式协议结果下载返回空内容|声明式协议媒体结果地址为空|声明式\s*Agent\s*接口没有返回内容|任务成功但(?:没有|未)返回视频\s*URL|后端任务没有返回(?:图片|视频))/i.test(
            text,
        )
    ) {
        return MODEL_EMPTY_RESULT_MESSAGE;
    }
    if (/(?:解析声明式协议(?:媒体)?结果|(?:声明式协议)(?:媒体)?结果(?:下载失败|清单|地址))/i.test(text)) {
        return MODEL_RESULT_FETCH_ERROR_MESSAGE;
    }
    if (/(?:声明式协议创建请求没有返回任务\s*ID|声明式协议任务\s+\S+\s+返回未知状态)/i.test(text)) {
        return "模型服务响应异常，请稍后重试。";
    }
    if (/(?:协议不支持蒙版编辑|未声明\s*OpenAI\s*Images\s*编辑协议)/i.test(text)) {
        return "当前模型不支持局部蒙版编辑，请移除蒙版或换用其他模型。";
    }
    const imageLimit = text.match(/(?:图片|视频)协议.*最多(?:支持|发送)\s*(\d+)\s*张(?:参考图|图片)/i);
    if (imageLimit?.[1]) {
        return `当前模型最多支持 ${imageLimit[1]} 张参考图，请减少参考图后重试。`;
    }
    if (/视频协议不能同时混用首尾帧和角色参考图/i.test(text)) {
        return "当前视频模型不支持同时使用首尾帧和角色参考图，请调整参考图后重试。";
    }
    if (/视频协议最多支持\s*1\s*张起始图，不支持尾帧/i.test(text)) {
        return "当前视频模型仅支持 1 张起始图且不支持尾帧，请移除尾帧或换用其他模型。";
    }
    if (/(?:视频协议.*参考图|更换(?:视频)?协议)/i.test(text)) {
        return "当前视频模型暂不支持该参考图组合，请调整参考图或换用其他模型。";
    }
    if (/当前语音协议不支持(?:参考视频或蒙版|此参考素材编码)/i.test(text)) {
        return "当前音频模型不支持该参考素材，请更换素材或换用其他模型。";
    }
    if (/(?:声明式协议(?:结果下载)?不支持生成模式|接口类型\s+\S+\s+不支持.*生成|生成模式尚未实现媒体任务适配器|模型能力与(?:请求)?协议不匹配|当前\s*Gemini\s*文本协议不支持视频生成|视频协议不支持模型)/i.test(text)) {
        return "所选模型不支持当前生成方式，请切换其他模型后再试。";
    }
    if (/(?:声明式协议暂不支持.*请求体|声明式(?:文本|Agent)\s*请求体必须是\s*JSON\s*对象|二进制协议请求体必须是字节或字符串)/i.test(text)) {
        return "当前模型暂不支持本次请求内容，请换用其他模型后再试。";
    }
    if (/(?:当前协议(?:未声明可配置的\s*JSON\s*素材合同|需要文件或表单上传|要求公网素材\s*URL)|当前\s*JSON\s*视频协议的参考素材不能使用内嵌数据|带遮罩的图片编辑需要文件素材|源图片需要.*可读取的\s*HTTPS\s*地址)/i.test(text)) {
        return "参考素材无法发送给当前模型，请重新上传素材或换用其他模型。";
    }
    if (/(?:原任务没有使用当前协议创建样片|原样片缺少渠道和协议版本记录|原样片的渠道、模型或协议版本已变化)/i.test(text)) {
        return "原样片对应的模型配置已更新，请重新生成样片。";
    }
    if (/(?:当前模型所绑定的协议未开放样片模式|当前上游型号未声明样片能力)/i.test(text)) {
        return "当前模型不支持样片模式，请关闭样片模式或换用其他模型。";
    }
    if (/(?:所选分辨率不符合上游样片协议|样片必须使用协议声明的分辨率)/i.test(text)) {
        return "当前分辨率不支持样片模式，请切换分辨率后重试。";
    }
    if (/当前样片需要填写提示词，或提供协议支持的参考素材/i.test(text)) {
        return "请填写提示词或添加参考素材后再生成。";
    }
    if (/当前上游协议不支持取消/i.test(text)) {
        return "当前模型暂不支持中途取消，费用正在核对中。";
    }
    if (/模型协议引用了未获准的图片/i.test(text)) {
        return "引用了未授权的参考图片，请重新选择参考图后再试。";
    }
    if (/(?:声明式协议|请求协议|协议适配器|协议插件|宿主适配器|已锁定发行包|原发行包|接口协议|协议参数校验表达式错误)/i.test(text)) {
        return MODEL_SERVICE_ERROR_MESSAGE;
    }
    return "";
}
