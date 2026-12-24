import type { NormalizedTweet } from './types';

// ============================================================================
// Zero-Cost ($0) Local Keyword & Regex Mute Matcher
// Supports plain case-insensitive substring/phrase matching and /pattern/ or
// /pattern/i (and optional 'u') regex syntax with safe validation & ReDoS guards.
// ============================================================================

export const MAX_MUTED_KEYWORD_LENGTH = 160;
export const MAX_MUTED_KEYWORDS_COUNT = 200;

const ALLOWED_REGEX_FLAGS = new Set(['i', 'u']);

/**
 * Lightweight static guard against common catastrophic-backtracking nested
 * quantifiers such as `(a+)+`, `(.*)*`, `([a-z]+)+`, `(a|aa)+`.
 */
const UNSAFE_NESTED_QUANTIFIER_RE = /\([^)]*[+*}][^)]*\)\s*(?:[+*]|\{\d*,?\d*\})/;

export interface ParsedRegexLiteral {
  isRegex: boolean;
  source?: string;
  flags?: string;
}

export interface MutedKeywordValidationResult {
  ok: boolean;
  normalized: string;
  isRegex: boolean;
  errorZh?: string;
  errorEn?: string;
}

/**
 * Detects whether a trimmed entry uses `/pattern/` or `/pattern/flags` syntax.
 */
export function parseRegexLiteral(trimmed: string): ParsedRegexLiteral {
  if (!trimmed.startsWith('/')) {
    return { isRegex: false };
  }
  // Empty regex like `//` or `//i`
  const emptyMatch = /^\/\/([a-zA-Z]*)$/.exec(trimmed);
  if (emptyMatch) {
    return {
      isRegex: true,
      source: '',
      flags: emptyMatch[1] ?? '',
    };
  }
  const match = /^\/(.+)\/([a-zA-Z]*)$/.exec(trimmed);
  if (!match) {
    return { isRegex: false };
  }
  return {
    isRegex: true,
    source: match[1] ?? '',
    flags: match[2] ?? '',
  };
}

function validateRegexFlags(flags: string): boolean {
  const seen = new Set<string>();
  for (const ch of flags) {
    if (!ALLOWED_REGEX_FLAGS.has(ch) || seen.has(ch)) {
      return false;
    }
    seen.add(ch);
  }
  return true;
}

/**
 * Validates a user-supplied plain keyword or `/regex/` pattern.
 * Provides bilingual Chinese + English error messages for inline UI feedback.
 */
export function validateMutedKeyword(raw: string): MutedKeywordValidationResult {
  const normalized = typeof raw === 'string' ? raw.trim() : '';
  if (!normalized) {
    return {
      ok: false,
      normalized: '',
      isRegex: false,
      errorZh: '请输入关键词、短语或 /正则表达式/',
      errorEn: 'Please enter a keyword, phrase, or /regex/ pattern.',
    };
  }

  if (normalized.length > MAX_MUTED_KEYWORD_LENGTH) {
    return {
      ok: false,
      normalized,
      isRegex: parseRegexLiteral(normalized).isRegex,
      errorZh: `单条规则长度不能超过 ${MAX_MUTED_KEYWORD_LENGTH} 个字符`,
      errorEn: `Pattern must be at most ${MAX_MUTED_KEYWORD_LENGTH} characters.`,
    };
  }

  const parsed = parseRegexLiteral(normalized);
  if (!parsed.isRegex) {
    return {
      ok: true,
      normalized,
      isRegex: false,
    };
  }

  const source = parsed.source ?? '';
  const flags = parsed.flags ?? '';

  if (source.length === 0) {
    return {
      ok: false,
      normalized,
      isRegex: true,
      errorZh: '正则表达式内容不能为空（例如 /airdrop|giveaway/i）',
      errorEn: 'Regex pattern cannot be empty (e.g. /airdrop|giveaway/i).',
    };
  }

  if (!validateRegexFlags(flags)) {
    return {
      ok: false,
      normalized,
      isRegex: true,
      errorZh: '仅支持 /pattern/、/pattern/i 或 /pattern/u 修饰符',
      errorEn: 'Only /pattern/, /pattern/i, or /pattern/u flags are supported.',
    };
  }

  if (UNSAFE_NESTED_QUANTIFIER_RE.test(source)) {
    return {
      ok: false,
      normalized,
      isRegex: true,
      errorZh: '正则表达式包含嵌套量词，存在性能回溯风险，请简化表达式',
      errorEn: 'Regex contains nested quantifiers that may cause slow backtracking; please simplify it.',
    };
  }

  try {
    new RegExp(source, flags);
  } catch {
    return {
      ok: false,
      normalized,
      isRegex: true,
      errorZh: '正则表达式语法无效，请检查括号或转义符',
      errorEn: 'Invalid regex syntax. Please check brackets or escape characters.',
    };
  }

  return {
    ok: true,
    normalized,
    isRegex: true,
  };
}

/**
 * Normalizes and deduplicates a `mutedKeywords` list for safe storage & loading.
 * - Plain keywords are deduplicated case-insensitively while preserving display casing.
 * - Regex patterns are deduplicated by exact trimmed literal.
 * - Overly long or empty entries are dropped.
 */
export function normalizeMutedKeywordList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > MAX_MUTED_KEYWORD_LENGTH) continue;

    const parsed = parseRegexLiteral(trimmed);
    const dedupeKey = parsed.isRegex ? `re:${trimmed}` : `kw:${trimmed.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;

    seen.add(dedupeKey);
    out.push(trimmed);
    if (out.length >= MAX_MUTED_KEYWORDS_COUNT) break;
  }

  return out;
}

/**
 * Compiles a single muted keyword or `/regex/` entry into a safe predicate.
 * Gracefully returns `null` for invalid, malformed, or overly long patterns.
 */
export function compileMutedKeywordMatcher(entry: string): ((text: string) => boolean) | null {
  const validation = validateMutedKeyword(entry);
  if (!validation.ok) return null;

  if (!validation.isRegex) {
    const needleLower = validation.normalized.toLowerCase();
    return (text: string) => text.toLowerCase().includes(needleLower);
  }

  const parsed = parseRegexLiteral(validation.normalized);
  try {
    const regex = new RegExp(parsed.source ?? '', parsed.flags ?? '');
    return (text: string) => regex.test(text);
  } catch {
    return null;
  }
}

/**
 * Builds the searchable string for a tweet (text + any hashtags not already present).
 */
function buildSearchableTweetText(tweet: Pick<NormalizedTweet, 'text' | 'hashtags'>): string {
  const baseText = tweet.text ?? '';
  if (!tweet.hashtags || tweet.hashtags.length === 0) {
    return baseText;
  }
  const lowerBase = baseText.toLowerCase();
  const extraTags: string[] = [];
  for (const tag of tweet.hashtags) {
    const clean = tag.trim().replace(/^#+/, '');
    if (!clean) continue;
    const hashToken = `#${clean}`;
    if (!lowerBase.includes(hashToken.toLowerCase())) {
      extraTags.push(hashToken);
    }
  }
  return extraTags.length > 0 ? `${baseText} ${extraTags.join(' ')}` : baseText;
}

/**
 * Evaluates a tweet against `mutedKeywords` in order and returns the first
 * matched keyword/pattern string, or `null` if none match.
 * Gracefully ignores any invalid or overly long regex patterns.
 */
export function matchMutedKeyword(
  tweet: Pick<NormalizedTweet, 'text' | 'hashtags'>,
  mutedKeywords: readonly string[] | undefined,
): string | null {
  if (!mutedKeywords || mutedKeywords.length === 0) return null;
  const searchable = buildSearchableTweetText(tweet);
  if (!searchable.trim()) return null;

  for (const rawEntry of mutedKeywords) {
    const matcher = compileMutedKeywordMatcher(rawEntry);
    if (!matcher) continue;
    try {
      if (matcher(searchable)) {
        return rawEntry.trim();
      }
    } catch {
      // Never allow malformed pattern execution to break tweet evaluation
    }
  }

  return null;
}

/**
 * Formats a concise, user-facing short-circuit reason showing the matched local keyword/pattern.
 */
export function formatMutedKeywordReason(matchedPattern: string, maxPatternLen = 36): string {
  const trimmed = matchedPattern.trim();
  const display =
    trimmed.length > maxPatternLen ? `${trimmed.slice(0, maxPatternLen - 1)}…` : trimmed;
  const isRegex = parseRegexLiteral(trimmed).isRegex;
  return isRegex ? `本地正则：${display}` : `本地关键词：${display}`;
}
