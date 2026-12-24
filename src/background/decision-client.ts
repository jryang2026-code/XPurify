import { GEMINI_API_CONFIG } from '@shared/constants';
import { isAllowedTweetMediaUrl } from '@shared/media-url';
import type {
  DecisionAnswer,
  DecisionAnswerChoice,
  DecisionAnswerNoul,
  DecisionAnswerScore,
  DecisionModelId,
  DecisionsUsage,
} from '@shared/types';

// ============================================================================
// Gemini Decisions API (`POST /v1beta/decisions`) Direct REST Client
// Zero SDK dependencies — tailored for Chrome MV3 Service Worker `fetch`
// ============================================================================

export type DecisionImageResolution = 'low' | 'medium' | 'high' | 'ultra_high';

export type SupportedImageMimeType =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'image/bmp'
  | 'image/gif'
  | 'image/heic'
  | 'image/heif'
  | 'image/tiff';

export interface DecisionTextBlock {
  type: 'text';
  text: string;
}

export interface DecisionImageBlock {
  type: 'image';
  uri?: string;
  data?: string;
  mime_type: SupportedImageMimeType;
  resolution?: DecisionImageResolution;
}

export type DecisionInputBlock = DecisionTextBlock | DecisionImageBlock;

export interface DecisionNoulQuestion {
  type: 'noul';
  instructions: string;
  criteria?: {
    true_description?: string;
    false_description?: string;
  };
}

export interface DecisionChoiceQuestion {
  type: 'choice';
  instructions: string;
  criteria: Record<string, string>;
}

export interface DecisionScoreQuestion {
  type: 'score';
  instructions: string;
  criteria: string[];
}

export type DecisionQuestion =
  | DecisionNoulQuestion
  | DecisionChoiceQuestion
  | DecisionScoreQuestion;

export interface CreateDecisionRequest {
  model: string;
  input: string | DecisionInputBlock[];
  questions: Record<string, DecisionQuestion>;
}

interface RawModalityToken {
  modality?: string;
  tokens?: number;
}

interface RawDecisionUsage {
  total_input_tokens?: number;
  input_tokens_by_modality?: RawModalityToken[];
  total_output_tokens?: number;
  total_tokens?: number;
}

interface RawPromptFeedback {
  block_reason?: string;
  block_reason_message?: string;
}

interface RawDecisionResponse {
  answers?: Record<string, Record<string, unknown>>;
  usage?: RawDecisionUsage;
  prompt_feedback?: RawPromptFeedback;
}

interface RawErrorBody {
  error?: {
    code?: string | number;
    message?: string;
    status?: string;
  };
}

export interface DecisionCallResult {
  answers: Record<string, DecisionAnswer>;
  usage: DecisionsUsage;
}

export interface CallDecisionsOptions {
  apiKey: string;
  request: CreateDecisionRequest;
  endpoint?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

export interface ApiKeyTestResult {
  valid: boolean;
  latencyMs: number;
  message: string;
  tierHint?: string;
}

const SAFETY_ERROR_CODES = new Set([
  'safety',
  'prohibited_content',
  'blocklist',
  'image_safety',
  'content_blocked',
]);

const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB practical guard for MV3 SW

export class DecisionApiError extends Error {
  readonly httpStatus: number;
  readonly errorCode: string;
  readonly isSafetyBlock: boolean;
  readonly isImageFetchFailure: boolean;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(params: {
    message: string;
    httpStatus: number;
    errorCode: string;
    isSafetyBlock?: boolean;
    isImageFetchFailure?: boolean;
    retryable?: boolean;
    retryAfterMs?: number;
  }) {
    super(params.message);
    this.name = 'DecisionApiError';
    this.httpStatus = params.httpStatus;
    this.errorCode = params.errorCode;
    this.isSafetyBlock = Boolean(params.isSafetyBlock);
    this.isImageFetchFailure = Boolean(params.isImageFetchFailure);
    this.retryable = Boolean(params.retryable);
    this.retryAfterMs = params.retryAfterMs;
  }
}

const SUPPORTED_IMAGE_MIME_TYPES: ReadonlySet<SupportedImageMimeType> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/bmp',
  'image/gif',
  'image/heic',
  'image/heif',
  'image/tiff',
]);

function parseSupportedImageMimeType(
  contentType: string | null | undefined,
): SupportedImageMimeType | null {
  const normalized = contentType?.split(';')[0]?.trim().toLowerCase();
  if (normalized && SUPPORTED_IMAGE_MIME_TYPES.has(normalized as SupportedImageMimeType)) {
    return normalized as SupportedImageMimeType;
  }
  return null;
}

export function inferImageMimeType(
  url: string,
  explicitMimeType?: string,
): SupportedImageMimeType {
  const parsedExplicit = parseSupportedImageMimeType(explicitMimeType);
  if (parsedExplicit) {
    return parsedExplicit;
  }

  try {
    const parsed = new URL(url);
    const formatParam = parsed.searchParams.get('format')?.toLowerCase();
    if (formatParam === 'png') return 'image/png';
    if (formatParam === 'webp') return 'image/webp';
    if (formatParam === 'bmp') return 'image/bmp';
    if (formatParam === 'gif') return 'image/gif';
    if (formatParam === 'jpg' || formatParam === 'jpeg') return 'image/jpeg';

    const pathname = parsed.pathname.toLowerCase();
    if (pathname.endsWith('.png')) return 'image/png';
    if (pathname.endsWith('.webp')) return 'image/webp';
    if (pathname.endsWith('.bmp')) return 'image/bmp';
    if (pathname.endsWith('.gif')) return 'image/gif';
    if (pathname.endsWith('.jpg') || pathname.endsWith('.jpeg')) return 'image/jpeg';
  } catch {
    // fallback below
  }

  return 'image/jpeg';
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    let chunkStr = '';
    for (let j = 0; j < slice.length; j++) {
      chunkStr += String.fromCharCode(slice[j] ?? 0);
    }
    binary += chunkStr;
  }
  return btoa(binary);
}

/**
 * Returns a fetch implementation safely bound to `globalThis` (`WorkerGlobalScope`),
 * preventing Chrome MV3 Service Worker `TypeError: Failed to execute 'fetch' on
 * 'WorkerGlobalScope': Illegal invocation` when passed inside option/param objects.
 */
export function resolveFetch(customFetch?: typeof fetch): typeof fetch {
  if (customFetch) {
    return customFetch === globalThis.fetch
      ? globalThis.fetch.bind(globalThis)
      : customFetch;
  }
  return globalThis.fetch.bind(globalThis);
}

export async function fetchImageAsInlineBase64(
  url: string,
  timeoutMs = 8000,
  fetchImpl?: typeof fetch,
): Promise<{ data: string; mimeType: SupportedImageMimeType } | null> {
  if (!isAllowedTweetMediaUrl(url)) {
    return null;
  }

  const doFetch = resolveFetch(fetchImpl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await doFetch(url, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal,
    });
    if (!response.ok || response.redirected) return null;
    if (response.url && !isAllowedTweetMediaUrl(response.url)) {
      return null;
    }

    const mimeType = parseSupportedImageMimeType(response.headers.get('content-type'));
    if (!mimeType) {
      return null;
    }

    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader) {
      const declaredBytes = Number(contentLengthHeader);
      if (Number.isFinite(declaredBytes) && declaredBytes > MAX_INLINE_IMAGE_BYTES) {
        return null;
      }
    }

    const buffer = await response.arrayBuffer();
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_INLINE_IMAGE_BYTES) {
      return null;
    }

    const data = arrayBufferToBase64(buffer);
    return { data, mimeType };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const trimmed = headerVal.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

function isImageUriRetrievalError(httpStatus: number, code: string, message: string): boolean {
  if (httpStatus !== 400 && httpStatus !== 422) return false;
  if (SAFETY_ERROR_CODES.has(code)) return false;
  return /\b(url|uri|fetch|retriev|download|image|media)\b/i.test(message) &&
    /(failed|unable|cannot|could not|timeout|unreachable|inaccessible|invalid.*uri|invalid.*url|fetch|retriev)/i.test(
      message,
    );
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeUsage(raw?: RawDecisionUsage): DecisionsUsage {
  const totalInputTokens =
    typeof raw?.total_input_tokens === 'number' && Number.isFinite(raw.total_input_tokens)
      ? raw.total_input_tokens
      : 0;
  const totalOutputTokens =
    typeof raw?.total_output_tokens === 'number' && Number.isFinite(raw.total_output_tokens)
      ? raw.total_output_tokens
      : 0;

  let textInputTokens = 0;
  let imageInputTokens = 0;

  if (Array.isArray(raw?.input_tokens_by_modality) && raw.input_tokens_by_modality.length > 0) {
    for (const item of raw.input_tokens_by_modality) {
      const tokens =
        typeof item.tokens === 'number' && Number.isFinite(item.tokens) ? item.tokens : 0;
      const modality = String(item.modality ?? '').toLowerCase();
      if (modality === 'image') {
        imageInputTokens += tokens;
      } else if (modality === 'text') {
        textInputTokens += tokens;
      }
    }
  } else {
    textInputTokens = totalInputTokens;
  }

  return {
    totalInputTokens,
    textInputTokens,
    imageInputTokens,
    totalOutputTokens,
  };
}

function normalizeAnswers(
  rawAnswers: Record<string, Record<string, unknown>> | undefined,
): Record<string, DecisionAnswer> {
  const out: Record<string, DecisionAnswer> = {};
  if (!rawAnswers) return out;

  for (const [key, raw] of Object.entries(rawAnswers)) {
    if (!raw || typeof raw !== 'object') continue;
    const type = raw.type;
    const hasConfidence =
      typeof raw.confidence === 'number' && Number.isFinite(raw.confidence);
    const confidence = hasConfidence
      ? Math.max(0, Math.min(1, raw.confidence as number))
      : 0;

    if (type === 'noul' && typeof raw.noul === 'number' && Number.isFinite(raw.noul)) {
      const noul = Math.max(0, Math.min(1, raw.noul));
      const answer: DecisionAnswerNoul = {
        type: 'noul',
        noul,
        confidence: hasConfidence ? confidence : Math.max(noul, 1 - noul),
      };
      out[key] = answer;
    } else if (type === 'choice' && typeof raw.choice === 'string') {
      const probabilities: Record<string, number> = {};
      if (raw.probabilities && typeof raw.probabilities === 'object') {
        for (const [opt, p] of Object.entries(raw.probabilities as Record<string, unknown>)) {
          if (typeof p === 'number' && Number.isFinite(p)) {
            probabilities[opt] = p;
          }
        }
      }
      const answer: DecisionAnswerChoice = {
        type: 'choice',
        choice: raw.choice,
        probabilities,
        confidence,
      };
      out[key] = answer;
    } else if (type === 'score' && typeof raw.score === 'number' && Number.isFinite(raw.score)) {
      const probabilities: Record<string, number> = {};
      if (raw.probabilities && typeof raw.probabilities === 'object') {
        for (const [lvl, p] of Object.entries(raw.probabilities as Record<string, unknown>)) {
          if (typeof p === 'number' && Number.isFinite(p)) {
            probabilities[lvl] = p;
          }
        }
      }
      const legend: Record<string, string> = {};
      if (raw.legend && typeof raw.legend === 'object') {
        for (const [lvl, desc] of Object.entries(raw.legend as Record<string, unknown>)) {
          if (typeof desc === 'string') {
            legend[lvl] = desc;
          }
        }
      }
      const answer: DecisionAnswerScore = {
        type: 'score',
        score: raw.score,
        probabilities,
        legend,
        confidence,
      };
      out[key] = answer;
    }
  }

  return out;
}

function hasUriImageBlocks(input: string | DecisionInputBlock[]): boolean {
  if (!Array.isArray(input)) return false;
  return input.some((block) => block.type === 'image' && Boolean(block.uri) && !block.data);
}

async function convertUriImagesToInlineBase64(
  input: DecisionInputBlock[],
  timeoutMs: number,
  fetchImpl?: typeof fetch,
): Promise<DecisionInputBlock[]> {
  const doFetch = resolveFetch(fetchImpl);
  const converted: DecisionInputBlock[] = [];
  for (const block of input) {
    if (block.type === 'image' && block.uri && !block.data) {
      const fetched = await fetchImageAsInlineBase64(
        block.uri,
        Math.min(timeoutMs, 8000),
        doFetch,
      );
      if (fetched) {
        converted.push({
          type: 'image',
          data: fetched.data,
          mime_type: fetched.mimeType,
          resolution: block.resolution,
        });
      }
      // If image fetch fails completely, gracefully omit the unfetchable image block
      // so text evaluation still succeeds.
    } else {
      converted.push(block);
    }
  }
  return converted;
}

async function executeSingleDecisionFetch(params: {
  endpoint: string;
  apiKey: string;
  request: CreateDecisionRequest;
  timeoutMs: number;
  fetchImpl: typeof fetch;
}): Promise<DecisionCallResult> {
  const doFetch = resolveFetch(params.fetchImpl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  let response: Response;
  try {
    response = await doFetch(params.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': params.apiKey,
      },
      body: JSON.stringify(params.request),
      signal: controller.signal,
    });
  } catch (err: unknown) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    throw new DecisionApiError({
      message: isAbort
        ? `Gemini Decisions API 请求超时（>${params.timeoutMs} ms）`
        : `Gemini Decisions API 网络错误：${err instanceof Error ? err.message : String(err)}`,
      httpStatus: isAbort ? 504 : 0,
      errorCode: isAbort ? 'deadline_exceeded' : 'network_error',
      retryable: true,
    });
  } finally {
    clearTimeout(timer);
  }

  let parsedBody: unknown;
  try {
    parsedBody = await response.json();
  } catch {
    parsedBody = undefined;
  }

  if (!response.ok) {
    const errObj = (parsedBody as RawErrorBody | undefined)?.error;
    const rawCode =
      typeof errObj?.code === 'string'
        ? errObj.code.toLowerCase()
        : typeof errObj?.status === 'string'
          ? errObj.status.toLowerCase()
          : `http_${response.status}`;
    const errMsg =
      typeof errObj?.message === 'string' && errObj.message.trim()
        ? errObj.message.trim()
        : `HTTP ${response.status} ${response.statusText || 'Error'}`;

    const isSafety = SAFETY_ERROR_CODES.has(rawCode);
    const isImageFetch = isImageUriRetrievalError(response.status, rawCode, errMsg);
    const isRetryable =
      response.status === 429 || response.status === 503 || response.status === 504;
    const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));

    throw new DecisionApiError({
      message: errMsg,
      httpStatus: response.status,
      errorCode: rawCode,
      isSafetyBlock: isSafety,
      isImageFetchFailure: isImageFetch,
      retryable: isRetryable,
      retryAfterMs,
    });
  }

  const data = (parsedBody ?? {}) as RawDecisionResponse;

  // Defensive check: API reference also defines prompt_feedback.block_reason with empty answers on 200
  const blockReason = data.prompt_feedback?.block_reason?.toLowerCase();
  if (blockReason) {
    throw new DecisionApiError({
      message:
        data.prompt_feedback?.block_reason_message ||
        `输入内容被安全策略拦截（${blockReason}）`,
      httpStatus: 200,
      errorCode: blockReason,
      isSafetyBlock: true,
      retryable: false,
    });
  }

  const answers = normalizeAnswers(data.answers);
  const expectedCount = Object.keys(params.request.questions).length;
  if (expectedCount > 0 && Object.keys(answers).length === 0) {
    throw new DecisionApiError({
      message: 'Gemini Decisions API 返回空答案（可能触发输入安全过滤）',
      httpStatus: 200,
      errorCode: 'content_blocked',
      isSafetyBlock: true,
      retryable: false,
    });
  }

  return {
    answers,
    usage: normalizeUsage(data.usage),
  };
}

/**
 * Calls `POST /v1beta/decisions` with:
 * - Automatic URI -> inline base64 fallback on external image fetch errors
 * - Exponential backoff + jitter on 429 / 503 / 504 / transient network failures
 * - Strict no-retry on 401 / 402 / 403 / safety blocks
 */
export async function callDecisionsApi(options: CallDecisionsOptions): Promise<DecisionCallResult> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) {
    throw new DecisionApiError({
      message: '未配置 Gemini API Key',
      httpStatus: 401,
      errorCode: 'authentication',
      retryable: false,
    });
  }

  const endpoint = options.endpoint ?? GEMINI_API_CONFIG.DECISIONS_ENDPOINT;
  const timeoutMs = options.timeoutMs ?? 15000;
  const maxRetries = options.maxRetries ?? 2;
  const fetchImpl = resolveFetch(options.fetchImpl);
  const sleepImpl = options.sleepImpl ?? defaultSleep;

  let currentRequest = options.request;
  let didInlineImageFallback = false;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await executeSingleDecisionFetch({
        endpoint,
        apiKey,
        request: currentRequest,
        timeoutMs,
        fetchImpl,
      });
    } catch (err: unknown) {
      if (!(err instanceof DecisionApiError)) {
        throw err;
      }

      // Automatic image URI -> inline base64 fallback (once per request)
      if (
        err.isImageFetchFailure &&
        !didInlineImageFallback &&
        Array.isArray(currentRequest.input) &&
        hasUriImageBlocks(currentRequest.input)
      ) {
        didInlineImageFallback = true;
        const convertedInput = await convertUriImagesToInlineBase64(
          currentRequest.input,
          timeoutMs,
          fetchImpl,
        );
        currentRequest = {
          ...currentRequest,
          input: convertedInput,
        };
        // Retry immediately without consuming backoff retry budget
        attempt--;
        continue;
      }

      // Never retry 401 / 402 / 403 / 400 / safety blocks
      if (!err.retryable || attempt >= maxRetries) {
        throw err;
      }

      const baseMs = 500 * Math.pow(2, attempt);
      const jitterMs = Math.floor(Math.random() * 400);
      const computedBackoff = Math.min(8000, baseMs + jitterMs);
      const delayMs =
        typeof err.retryAfterMs === 'number'
          ? Math.min(Math.max(err.retryAfterMs, 250), Math.max(timeoutMs, 10000))
          : computedBackoff;

      await sleepImpl(delayMs);
    }
  }

  throw new DecisionApiError({
    message: 'Gemini Decisions API 重试耗尽',
    httpStatus: 503,
    errorCode: 'service_unavailable',
    retryable: false,
  });
}

/**
 * Lightweight 1-question probe against `POST /v1beta/decisions` to validate an API key
 * and return actionable Chinese diagnostics (including 2026 Authorization Key rules).
 */
export async function testApiKey(
  apiKey: string,
  options?: {
    endpoint?: string;
    model?: DecisionModelId;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  },
): Promise<ApiKeyTestResult> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return {
      valid: false,
      latencyMs: 0,
      message: '请先输入 Gemini API Key。',
    };
  }

  const model: DecisionModelId =
    options?.model && options.model in GEMINI_API_CONFIG.DECISION_MODELS
      ? options.model
      : GEMINI_API_CONFIG.DECISION_MODEL;
  const startedAt = Date.now();
  try {
    const res = await callDecisionsApi({
      apiKey: trimmed,
      endpoint: options?.endpoint,
      timeoutMs: options?.timeoutMs ?? 10000,
      maxRetries: 0,
      fetchImpl: options?.fetchImpl,
      request: {
        model,
        input: 'XPurify connectivity check: This is a normal developer status update.',
        questions: {
          health_check: {
            type: 'noul',
            instructions: 'Is this message a brief connectivity check?',
          },
        },
      },
    });

    const latencyMs = Math.max(1, Date.now() - startedAt);
    const tokens = res.usage.totalInputTokens;
    return {
      valid: true,
      latencyMs,
      message: `连接成功！${model} 正常响应（耗时 ${latencyMs} ms，本次探测消耗 ${tokens} 输入 tokens，0 输出 tokens）。`,
      tierHint: '若需启用“联网核查”（Google Search Grounding），请确认该 Key 所属项目已开启付费层（Paid Tier）。',
    };
  } catch (err: unknown) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    if (err instanceof DecisionApiError) {
      if (err.httpStatus === 401 || err.errorCode === 'authentication') {
        return {
          valid: false,
          latencyMs,
          message:
            '认证失败（401）：API Key 无效、已过期，或为未受限的旧版标准 Key。注意：2026 年起 Gemini API 拒绝未受限标准 Key，请在 Google AI Studio 重新创建默认“Authorization Key”（或将标准 Key 限制为仅访问 Generative Language API）。',
        };
      }
      if (err.httpStatus === 403 || err.errorCode === 'permission_denied') {
        return {
          valid: false,
          latencyMs,
          message:
            '权限不足（403）：当前 API Key 或所属 Google Cloud 项目受限，请检查是否已将 Key 限制到 Generative Language API、完成项目验证或确认地区可用性。',
        };
      }
      if (err.httpStatus === 402 || err.errorCode === 'payment_required') {
        return {
          valid: false,
          latencyMs,
          message:
            '余额不足（402）：所属账号 Prepay 预付额度已耗尽，请前往 Google AI Studio 充值后再试。',
        };
      }
      if (err.httpStatus === 429) {
        return {
          valid: false,
          latencyMs,
          message:
            '触发速率或配额限制（429）：当前项目已超出 RPM / TPM / RPD 限额（免费层限制为 200 RPM / 50K TPM）。请稍后重试或升级至 Tier 1。',
        };
      }
      return {
        valid: false,
        latencyMs,
        message: `连接失败（HTTP ${err.httpStatus || '网络错误'} / ${err.errorCode}）：${err.message}`,
      };
    }

    return {
      valid: false,
      latencyMs,
      message: `连接异常：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
