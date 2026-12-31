/**
 * 后端报错的可读化：把 Tauri 的错误载荷还原成一句人话，同时抹掉凭据。
 *
 * 只做两件事，不做别的判断：
 *   1. 从载荷里取出真正的错误文本（消息、错误码、HTTP 状态），不让
 *      `[object Object]` 或整段 JSON 冒到界面上；
 *   2. 抹掉 API Key、Token、Authorization 等敏感片段，避免写进日志或截图。
 *
 * 界面上真正展示什么，由 ErrorAlert 决定；这里只负责产出可展示的文本。
 */
function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseResponse(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/**
 * 解析一段「序列化过的错误文本」，取出里面的错误载荷。
 *
 * 后端错误有三种落法：Tauri 的 `{kind, message, details}` 载荷对象、被
 * `formatRawBackendError` 摊平的 JSON 文本（`{name, message, stack}`），以及
 * 普通句子。前两种都能还原出 `message`，第三种本来就该直接显示。少了这一步，
 * 摊平过的 Error 会整坨 JSON 落回界面——用户看到的是 `{"name":"Error",…}`，
 * 而不是「这张图为什么不能用」。
 */
export function errorPayloadFromText(value: string): Record<string, unknown> | null {
  const parsed = record(parseResponse(value));
  if (!parsed) return null;
  return typeof parsed["message"] === "string" ? parsed : null;
}

/**
 * 判断一段文本是不是「序列化过的错误载荷」。
 *
 * 这类文本不能直接当人话显示：它要么是没被还原的 JSON，要么是原始报文。
 * 认不出来时宁可给一句兜底提示，也不要把 JSON 印在界面上。
 */
export function looksLikeSerializedError(value: string): boolean {
  const trimmed = value.trimStart();
  return trimmed.startsWith("{") || trimmed.startsWith("[");
}

function redact(value: string): string {
  return value
    .replace(
      /("(?:api[_-]?key|access[_-]?token|authorization|token|password|secret|[A-Za-z0-9_-]*(?:signature|credential|security[-_]?token))"\s*:\s*")((?:\\.|[^"\\])*)(")/gi,
      "$1<REDACTED>$3",
    )
    .replace(/(\bToken[A-Za-z]*\[)[^\]]*(\])/gi, "$1<REDACTED>$2")
    .replace(/\bBearer\s+[^\s"',;<>[\]{}]+/gi, "Bearer <REDACTED>")
    .replace(/\bsk-[A-Za-z0-9_*.-]+/g, "<REDACTED>")
    .replace(
      /((?:api[_ -]?key|access[_ -]?token|authorization)\s*[:=]\s*["']?)[^\s"',;<>[\]{}]+/gi,
      "$1<REDACTED>",
    )
    .replace(/([?&](?:key|api_key|token|access_token)=)[^&#\s]+/gi, "$1<REDACTED>")
    /*
     * 对象存储的预签名参数。
     *
     * 素材直链是短期有效的凭据：`X-Tos-Signature` / `X-Tos-Credential` /
     * `X-Tos-Security-Token`（火山引擎 TOS）与 `X-Amz-Signature` 等（AWS 风格）。
     *
     * 参数名的判定必须**足够具体**，否则会误伤普通文本：
     * 之前那条 `[A-Za-z0-9_-]*(?:Signature|Credential|...)` 会把
     * 「Signature: approved by the user」这种正常英文句子抹掉后半截。
     *
     * 现在的规则：
     *   1. 查询串形态：`?X-Tos-Signature=…`（`&` 分隔，值到 `&`/`#`/空白为止）；
     *   2. 键值形态：参数名**必须带前缀分隔符**（`X-Tos-` / `x_amz_` 这类），
     *      或整体就是 `security_token` / `security-token`。
     *      单纯的英文单词（signature / credential）不算参数名，不会被抹。
     *   3. JSON 键形态：由上面第一条正则统一覆盖（键名可带前缀）。
     */
    .replace(
      /([?&][A-Za-z0-9_-]*(?:signature|credential|security[-_]?token)=)[^&#\s]+/gi,
      "$1<REDACTED>",
    )
    .replace(
      /((?:(?:[A-Za-z0-9]+[-_])+(?:signature|credential)|(?:security[-_]?token))\s*[:=]\s*["']?)[^\s"',;<>[\]{}]+/gi,
      "$1<REDACTED>",
    );
}

export function seedanceReferenceVideoDurationMessage(message: unknown): string | null {
  if (typeof message !== "string") return null;
  const match = /\b(video|audio)( total)? duration \(seconds\)[^"\r\n]*?\bmust be less than or equal to (\d+(?:\.\d+)?) for model [\w.-]*seedance[\w.-]*\b/i.exec(message);
  if (!match) return null;
  const media = match[1]?.toLowerCase() === "audio" ? "audio" : "video";
  const isTotal = Boolean(match[2]);
  const limit = match[3];
  if (!limit) return null;
  const numericLimit = Number(limit);
  const target = Number.isFinite(numericLimit) ? Math.floor(numericLimit) : limit;
  if (media === "audio") {
    return isTotal
      ? `参考音频合计时长超过供应商的 ${limit} 秒上限（该限制针对所有输入参考音频的总时长）。请裁剪参考音频或减少音频片段，将合计时长控制在 ${target} 秒以内后再生成。`
      : `单个参考音频时长超过供应商的 ${limit} 秒上限。请裁剪该参考音频，将时长控制在 ${target} 秒以内后再生成。`;
  }
  return isTotal
    ? `参考视频合计时长超过供应商的 ${limit} 秒上限（该限制针对所有输入参考视频的总时长，而非生成参数里的「视频时长」）。请用「片段截取」缩短参考视频，或减少参考视频片段，将合计时长控制在 ${target} 秒以内后再生成。`
    : `单个参考视频时长超过供应商的 ${limit} 秒上限（指输入参考视频本身时长，而非生成参数里的「视频时长」）。请用「片段截取」缩短该参考视频，将时长控制在 ${target} 秒以内后再生成。`;
}

/** Some gateways put a serialized upstream error, including echoed inputs, in error.message. */
export function providerResponseErrorMessage(response: unknown, status: unknown): string | null {
  const parsed = parseResponse(response);
  const body = record(parsed);
  const gatewayDetail = record(parseResponse(body?.["message"]));
  if ((gatewayDetail ?? body)?.["message"] === "prompt_mode 'precision' is not enabled for this account") {
    return "当前可灵账号未开通精准模式（precision）。请在视频参数中选择导演模式（director）后重新生成。";
  }
  if (gatewayDetail?.["code"] === "quota_below_block_threshold" && typeof gatewayDetail["message"] === "string") {
    return `${redact(gatewayDetail["message"].trim())}，或更换供应商连接。`;
  }
  if (body?.["code"] === "task_not_exist" || record(body?.["error"])?.["code"] === "task_not_exist") {
    return "供应商当前查不到原任务。请用历史里的远端任务编号核对状态，避免重复提交。";
  }
  const envelope = record(body?.["error"]);
  const detail = record(parseResponse(envelope?.["message"]));
  const message = detail?.["errorMessage"];
  const durationMessage = seedanceReferenceVideoDurationMessage(body?.["message"])
    ?? seedanceReferenceVideoDurationMessage(envelope?.["message"])
    ?? seedanceReferenceVideoDurationMessage(message)
    ?? seedanceReferenceVideoDurationMessage(parsed);
  if (durationMessage) return durationMessage;
  if (typeof message !== "string" || !message.trim() || looksLikeSerializedError(message)) {
    return null;
  }
  const code = detail?.["errorCode"];
  const labels: string[] = [];
  if ((typeof status === "number" || typeof status === "string") && /^\d{3}$/.test(String(status))) {
    labels.push(`HTTP ${status}`);
  }
  if ((typeof code === "number" || typeof code === "string") && /^[\w.-]{1,64}$/.test(String(code))) {
    labels.push(`错误码 ${code}`);
  }
  const suffix = labels.length ? `（${labels.join("，")}）` : "";
  const reason = redact(message.trim());
  if (String(code) === "1007" && reason.toLowerCase() === "failed to parse request body") {
    return `供应商无法解析请求体${suffix}。若使用了大参考图，可启用对象存储直连（TOS）或改用公网图片链接。`;
  }
  return `${reason.slice(0, 1000)}${suffix}`;
}

export function textModelResponseErrorMessage(details: Record<string, unknown>): string | null {
  const response = record(parseResponse(details["rawResponse"]));
  const upstream = record(details["upstreamError"]) ?? record(response?.["error"]);
  const status = details["httpStatus"];
  const code = upstream?.["code"] ?? upstream?.["type"] ?? response?.["code"];
  const message = upstream?.["message"] ?? response?.["message"] ?? response?.["error"];
  const detail = typeof message === "string" && !looksLikeSerializedError(message) && !/^\s*</.test(message)
    ? redact(message.trim()).slice(0, 360)
    : "";
  const label = typeof status === "number" ? `（HTTP ${status}）` : "";
  let reason: string;
  if (code === "insufficient_quota" || code === "insufficient_user_quota" || status === 402) {
    reason = "供应商额度不足，请检查余额或更换连接";
  } else if (code === "model_not_found" || code === "model_price_error") {
    reason = "当前模型在此连接上不可用，请更换文本模型或连接";
  } else if (status === 401 || code === "invalid_api_key" || code === "authentication_error") {
    reason = "供应商拒绝了鉴权，请检查当前模型绑定的密钥和令牌分组";
  } else if (status === 403) {
    reason = "供应商拒绝访问，请检查当前令牌的权限和额度";
  } else if (status === 404 || status === 405 || status === 501) {
    reason = "供应商没有提供此文本接口，请核对连接地址和模型";
  } else if (status === 429 || code === "rate_limit_exceeded") {
    reason = /all upstream keys[^\n]*rate limit/i.test(detail)
      ? "该模型在供应商侧的全部上游密钥都在限流中，请稍后再试或更换模型/连接"
      : "供应商请求限流或当前通道繁忙，请稍后重试或更换模型";
  } else if (typeof status === "number" && status >= 500) {
    reason = "供应商服务暂时不可用，请稍后重试或更换模型";
  } else if (typeof status === "number") {
    reason = "供应商拒绝了文本模型请求，请检查模型和参考素材";
  } else if (detail) {
    reason = "文本模型返回错误";
  } else {
    return null;
  }
  return `${reason}${label}。${detail ? " " + detail : ""}`;
}

/**
 * 旧版持久化失败信封的前缀。
 *
 * 工作流功能已移除，现在不再产生新信封；保留解析是为了让旧画布与旧任务记录里
 * 已写入的失败文本仍能还原成可读诊断，而不是退化成一段裸 JSON。
 */
export const LEGACY_ERROR_ENVELOPE_PREFIX = "workflow-error:v1:";

/** 旧版持久化失败信封的前缀；只读不写，保留是为了旧记录仍能读出原句。 */
const ERROR_PREFIX = LEGACY_ERROR_ENVELOPE_PREFIX;

interface PersistedError {
  readonly message: string;
}

function persistedError(value: unknown): PersistedError | null {
  if (typeof value !== "string" || !value.startsWith(ERROR_PREFIX)) return null;
  const parsed = record(parseResponse(value.slice(ERROR_PREFIX.length)));
  if (!parsed || typeof parsed["message"] !== "string") return null;
  return { message: redact(parsed["message"]) };
}

/** Tauri rejects with plain BackendErrorPayload objects, not JavaScript Errors. */
export function formatErrorMessage(error: unknown): string {
  const persisted = persistedError(error) ?? persistedError(record(error)?.["message"]);
  if (persisted) return persisted.message;
  const parsed = parseResponse(error);
  const details = record(record(parsed)?.["details"]);
  const providerMessage = providerResponseErrorMessage(details?.["rawResponse"], details?.["httpStatus"]);
  if (providerMessage) return providerMessage;
  const parts: string[] = [];
  const seen = new Set<object>();
  const add = (value: unknown) => {
    if (typeof value !== "string" || !value.trim() || value === "[object Object]") return;
    const text = redact(value.trim());
    if (!parts.includes(text)) parts.push(text);
  };
  const collect = (value: unknown, depth = 0): void => {
    if (depth > 3) return;
    if (typeof value === "string") {
      add(value);
      return;
    }
    const payload = record(value);
    if (!payload || seen.has(payload)) return;
    seen.add(payload);
    add(payload["message"]);
    add(payload["source"]);
    if (typeof payload["code"] === "string" && payload["code"].trim()) {
      add(`错误码：${payload["code"]}`);
    }
    collect(payload["error"], depth + 1);
  };

  collect(parsed);
  if (details) {
    const status = details["httpStatus"];
    if (typeof status === "number" || (typeof status === "string" && /^\d{3}$/.test(status))) {
      add(`HTTP ${status}`);
    }
    collect(details);
    // Read only error fields, never request headers, stack traces or full payloads.
    const response = parseResponse(details["rawResponse"]);
    if (record(response)) collect(response);
  }

  const message = parts.join("\n") || "操作失败，未收到可读的错误信息。请在生成历史中查看详情。";
  return message.length > 2000 ? `${message.slice(0, 2000)}…` : message;
}
