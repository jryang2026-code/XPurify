import type { NormalizedTweet } from './types';

// ============================================================================
// Zero-Cost ($0) Local Keyword & Regex Mute Matcher
// Supports plain case-insensitive substring/phrase matching and /pattern/ or
// /pattern/i (and optional 'u') regex syntax with structural ReDoS protection
// and a bounded compiled-matcher cache.
// ============================================================================

export const MAX_MUTED_KEYWORD_LENGTH = 160;
export const MAX_MUTED_REGEX_PATTERN_LENGTH = 120;
export const MAX_MUTED_KEYWORDS_COUNT = 200;
export const MAX_MUTED_KEYWORD_CACHE_SIZE = 500;

const ALLOWED_REGEX_FLAGS = new Set(['i', 'u']);
const MAX_UNBOUNDED_QUANTIFIERS = 2;
const MAX_UNBOUNDED_WILDCARDS = 1;
const MAX_BOUNDED_REPETITION = 50;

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
}

interface ParsedQuantifier {
  endIndex: number;
  unbounded: boolean;
  isRepetition: boolean;
  exceedsMaxBound: boolean;
}

interface GroupFrame {
  hasQuantifier: boolean;
  hasAlternation: boolean;
}

interface RegexSafetyResult {
  safe: boolean;
  errorZh?: string;
}

type CompiledMatcher = (text: string) => boolean;

const compiledMatcherCache = new Map<string, CompiledMatcher | null>();

/**
 * Clears the bounded compiled-matcher cache (primarily for unit tests).
 */
export function clearMutedKeywordMatcherCache(): void {
  compiledMatcherCache.clear();
}

/**
 * Returns the current number of cached compiled matchers (primarily for tests).
 */
export function getMutedKeywordMatcherCacheSize(): number {
  return compiledMatcherCache.size;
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

function parseQuantifierAt(source: string, index: number): ParsedQuantifier | null {
  const ch = source[index];
  if (ch === '*' || ch === '+') {
    const end = source[index + 1] === '?' ? index + 2 : index + 1;
    return {
      endIndex: end,
      unbounded: true,
      isRepetition: true,
      exceedsMaxBound: false,
    };
  }
  if (ch === '?') {
    const end = source[index + 1] === '?' ? index + 2 : index + 1;
    return {
      endIndex: end,
      unbounded: false,
      isRepetition: false,
      exceedsMaxBound: false,
    };
  }
  if (ch === '{') {
    const slice = source.slice(index);
    const match = /^\{(\d+)(?:,(\d*))?\}/.exec(slice);
    if (!match) return null;

    const min = Number(match[1]);
    const hasComma = match[0].includes(',');
    const maxStr = match[2];
    const unbounded = hasComma && maxStr === '';
    const max = unbounded ? Infinity : hasComma ? Number(maxStr) : min;

    let end = index + match[0].length;
    if (source[end] === '?') {
      end += 1;
    }

    return {
      endIndex: end,
      unbounded,
      isRepetition: unbounded || max > 1,
      exceedsMaxBound:
        min > MAX_BOUNDED_REPETITION || (!unbounded && max > MAX_BOUNDED_REPETITION),
    };
  }
  return null;
}

function isWildcardCharClass(content: string): boolean {
  const trimmed = content.trim();
  if (trimmed === '^') return true;
  return /\\s\\S|\\S\\s|\\w\\W|\\W\\w|\\d\\D|\\D\\d/.test(trimmed);
}

/**
 * Structural O(n) static scanner guarding against catastrophic/polynomial ReDoS:
 * - Rejects patterns longer than MAX_MUTED_REGEX_PATTERN_LENGTH (120 chars)
 * - Rejects backreferences (\1-\9, \k<...>) and lookarounds ((?=, (?!, (?<=, (?<!)
 * - Rejects nested quantifiers at any parenthesis depth (e.g. (a+)+, ((a+))+, (a{1,5})+)
 * - Rejects quantified alternations inside any repeated group (e.g. (a|aa)+, (ab|a)+)
 * - Rejects >2 unbounded quantifiers (`*`, `+`, `{m,}`), >1 unbounded wildcard (`.*`, `.+`), or huge `{m,n}` bounds
 */
function checkRegexSafety(source: string): RegexSafetyResult {
  if (source.length > MAX_MUTED_REGEX_PATTERN_LENGTH) {
    return {
      safe: false,
      errorZh: `正则表达式内容不能超过 ${MAX_MUTED_REGEX_PATTERN_LENGTH} 个字符`,
    };
  }

  const groupStack: GroupFrame[] = [];
  let unboundedQuantifiers = 0;
  let unboundedWildcards = 0;
  let lastAtomWasWildcard = false;
  let i = 0;

  while (i < source.length) {
    const ch = source[i]!;

    // 1. Escaped token
    if (ch === '\\') {
      const next = source[i + 1];
      if (next === undefined) {
        i += 1;
        continue;
      }
      if (next >= '1' && next <= '9') {
        return {
          safe: false,
          errorZh: '不支持反向引用（如 \\1），请简化正则表达式',
        };
      }
      if (next === 'k' && source[i + 2] === '<') {
        return {
          safe: false,
          errorZh: '不支持命名反向引用（\\k<...>），请简化正则表达式',
        };
      }
      if ((next === 'p' || next === 'P') && source[i + 2] === '{') {
        const closeBrace = source.indexOf('}', i + 3);
        i = closeBrace === -1 ? source.length : closeBrace + 1;
      } else if (next === 'u' && source[i + 2] === '{') {
        const closeBrace = source.indexOf('}', i + 3);
        i = closeBrace === -1 ? source.length : closeBrace + 1;
      } else {
        i += 2;
      }
      lastAtomWasWildcard = false;
      continue;
    }

    // 2. Character class [...]
    if (ch === '[') {
      const startContent = i + 1;
      i += 1;
      while (i < source.length) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === ']') {
          break;
        }
        i += 1;
      }
      const classContent = source.slice(startContent, i);
      if (i < source.length && source[i] === ']') {
        i += 1;
      }
      lastAtomWasWildcard = isWildcardCharClass(classContent);
      continue;
    }

    // 3. Opening parenthesis / group
    if (ch === '(') {
      if (source[i + 1] === '?') {
        if (
          source.startsWith('(?=', i) ||
          source.startsWith('(?!', i) ||
          source.startsWith('(?<=', i) ||
          source.startsWith('(?<!', i)
        ) {
          return {
            safe: false,
            errorZh: '不支持前瞻/后顾断言（(?= / (?! / (?<= / (?<!），请简化正则表达式',
          };
        }
        if (source.startsWith('(?:', i)) {
          i += 3;
        } else if (source.startsWith('(?<', i)) {
          const closeAngle = source.indexOf('>', i + 3);
          i = closeAngle === -1 ? i + 2 : closeAngle + 1;
        } else {
          i += 2;
        }
      } else {
        i += 1;
      }
      groupStack.push({ hasQuantifier: false, hasAlternation: false });
      lastAtomWasWildcard = false;
      continue;
    }

    // 4. Alternation pipe
    if (ch === '|') {
      const currentGroup = groupStack[groupStack.length - 1];
      if (currentGroup) {
        currentGroup.hasAlternation = true;
      }
      lastAtomWasWildcard = false;
      i += 1;
      continue;
    }

    // 5. Closing parenthesis + trailing quantifier check
    if (ch === ')') {
      const frame = groupStack.pop();
      const parent = groupStack[groupStack.length - 1];
      const quant = parseQuantifierAt(source, i + 1);

      if (quant) {
        if (quant.exceedsMaxBound) {
          return {
            safe: false,
            errorZh: `正则重复次数不能超过 ${MAX_BOUNDED_REPETITION}，请简化表达式`,
          };
        }
        if (quant.unbounded) {
          unboundedQuantifiers += 1;
          if (unboundedQuantifiers > MAX_UNBOUNDED_QUANTIFIERS) {
            return {
              safe: false,
              errorZh: '正则表达式包含过多无界量词，存在性能回溯风险，请简化表达式',
            };
          }
        }
        if (quant.isRepetition && frame) {
          if (frame.hasQuantifier) {
            return {
              safe: false,
              errorZh: '正则表达式包含嵌套量词，存在性能回溯风险，请简化表达式',
            };
          }
          if (frame.hasAlternation) {
            return {
              safe: false,
              errorZh: '重复分组内包含分支选择（如 (a|aa)+），存在性能回溯风险，请简化表达式',
            };
          }
        }
        if (parent) {
          parent.hasQuantifier = true;
        }
        i = quant.endIndex;
      } else {
        i += 1;
      }

      if (frame && parent) {
        if (frame.hasQuantifier) parent.hasQuantifier = true;
        if (frame.hasAlternation) parent.hasAlternation = true;
      }
      lastAtomWasWildcard = false;
      continue;
    }

    // 6. Quantifier on non-group atom
    const quant = parseQuantifierAt(source, i);
    if (quant) {
      if (quant.exceedsMaxBound) {
        return {
          safe: false,
          errorZh: `正则重复次数不能超过 ${MAX_BOUNDED_REPETITION}，请简化表达式`,
        };
      }
      const currentGroup = groupStack[groupStack.length - 1];
      if (currentGroup) {
        currentGroup.hasQuantifier = true;
      }
      if (quant.unbounded) {
        unboundedQuantifiers += 1;
        if (unboundedQuantifiers > MAX_UNBOUNDED_QUANTIFIERS) {
          return {
            safe: false,
            errorZh: '正则表达式包含过多无界量词，存在性能回溯风险，请简化表达式',
          };
        }
        if (lastAtomWasWildcard) {
          unboundedWildcards += 1;
          if (unboundedWildcards > MAX_UNBOUNDED_WILDCARDS) {
            return {
              safe: false,
              errorZh: '正则表达式包含多个无界通配符（.* / .+），存在回溯风险，请简化表达式',
            };
          }
        }
      }
      lastAtomWasWildcard = false;
      i = quant.endIndex;
      continue;
    }

    // 7. Plain character or dot wildcard
    lastAtomWasWildcard = ch === '.';
    i += 1;
  }

  return { safe: true };
}

function validateAndCompileInternal(raw: string): {
  validation: MutedKeywordValidationResult;
  matcher: CompiledMatcher | null;
} {
  const normalized = typeof raw === 'string' ? raw.trim() : '';
  if (!normalized) {
    return {
      validation: {
        ok: false,
        normalized: '',
        isRegex: false,
        errorZh: '请输入关键词、短语或 /正则表达式/',
      },
      matcher: null,
    };
  }

  if (normalized.length > MAX_MUTED_KEYWORD_LENGTH) {
    return {
      validation: {
        ok: false,
        normalized,
        isRegex: parseRegexLiteral(normalized).isRegex,
        errorZh: `单条规则长度不能超过 ${MAX_MUTED_KEYWORD_LENGTH} 个字符`,
      },
      matcher: null,
    };
  }

  const parsed = parseRegexLiteral(normalized);
  if (!parsed.isRegex) {
    const needleLower = normalized.toLowerCase();
    return {
      validation: {
        ok: true,
        normalized,
        isRegex: false,
      },
      matcher: (text: string) => text.toLowerCase().includes(needleLower),
    };
  }

  const source = parsed.source ?? '';
  const flags = parsed.flags ?? '';

  if (source.length === 0) {
    return {
      validation: {
        ok: false,
        normalized,
        isRegex: true,
        errorZh: '正则表达式内容不能为空（例如 /airdrop|giveaway/i）',
      },
      matcher: null,
    };
  }

  if (!validateRegexFlags(flags)) {
    return {
      validation: {
        ok: false,
        normalized,
        isRegex: true,
        errorZh: '仅支持 /pattern/、/pattern/i 或 /pattern/u 修饰符',
      },
      matcher: null,
    };
  }

  const safety = checkRegexSafety(source);
  if (!safety.safe) {
    return {
      validation: {
        ok: false,
        normalized,
        isRegex: true,
        errorZh: safety.errorZh,
      },
      matcher: null,
    };
  }

  try {
    const regex = new RegExp(source, flags);
    return {
      validation: {
        ok: true,
        normalized,
        isRegex: true,
      },
      matcher: (text: string) => regex.test(text),
    };
  } catch {
    return {
      validation: {
        ok: false,
        normalized,
        isRegex: true,
        errorZh: '正则表达式语法无效，请检查括号或转义符',
      },
      matcher: null,
    };
  }
}

/**
 * Validates a user-supplied plain keyword or `/regex/` pattern.
 * Returns concise Chinese error messages for inline UI feedback.
 */
export function validateMutedKeyword(raw: string): MutedKeywordValidationResult {
  return validateAndCompileInternal(raw).validation;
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
 * Compiles (and caches up to MAX_MUTED_KEYWORD_CACHE_SIZE entries) a single muted
 * keyword or `/regex/` entry into a safe predicate.
 * Gracefully returns `null` for invalid, unsafe, or overly long patterns.
 */
export function compileMutedKeywordMatcher(entry: string): CompiledMatcher | null {
  const key = typeof entry === 'string' ? entry.trim() : '';
  if (!key) return null;

  if (compiledMatcherCache.has(key)) {
    return compiledMatcherCache.get(key) ?? null;
  }

  const { matcher } = validateAndCompileInternal(key);
  if (compiledMatcherCache.size >= MAX_MUTED_KEYWORD_CACHE_SIZE) {
    const oldestKey = compiledMatcherCache.keys().next().value;
    if (oldestKey !== undefined) {
      compiledMatcherCache.delete(oldestKey);
    }
  }
  compiledMatcherCache.set(key, matcher);
  return matcher;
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
 * Gracefully ignores any invalid, unsafe, or overly long regex patterns.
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
