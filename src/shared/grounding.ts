// ============================================================================
// XPurify Shared Grounding Chip & HTTP(S) URL Sanitization Helpers
// INVARIANT: ZERO `.innerHTML` usage (100% Trusted Types CSP compliant).
// ============================================================================

import type { FactCheckResult } from './types';

export interface GroundingChip {
  label: string;
  url: string;
}

export interface ExtractGroundingChipsOptions {
  maxChips?: number;
  maxLabelLength?: number;
  fallbackLabelToUrl?: boolean;
}

/**
 * Validates and normalizes an HTTP or HTTPS URL.
 * Returns the normalized `URL.href` string, or `null` for invalid/non-HTTP(S) URLs.
 */
export function sanitizeHttpUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Returns `true` if `rawUrl` parses as a valid `http:` or `https:` URL.
 */
export function isSafeHttpUrl(rawUrl: string): boolean {
  return sanitizeHttpUrl(rawUrl) !== null;
}

function applyLabelLimit(label: string, maxLabelLength?: number): string {
  if (typeof maxLabelLength === 'number' && maxLabelLength > 0) {
    return label.slice(0, maxLabelLength);
  }
  return label;
}

function resolveChipLabel(
  rawLabel: string,
  safeUrl: string,
  options: ExtractGroundingChipsOptions,
): string | null {
  const trimmed = rawLabel.trim();
  const baseLabel = trimmed || (options.fallbackLabelToUrl ? safeUrl : '');
  if (!baseLabel) return null;
  return applyLabelLimit(baseLabel, options.maxLabelLength);
}

/**
 * Safely extracts validated Google Search grounding chips from `searchEntryPointHtml`
 * (using `DOMParser` first with a Trusted Types-safe regex fallback) and falls back
 * to `searchQueries` Google Search links when HTML extraction yields no chips.
 */
export function extractGroundingChips(
  result: Pick<FactCheckResult, 'searchEntryPointHtml' | 'searchQueries'>,
  options: ExtractGroundingChipsOptions = {},
): GroundingChip[] {
  const chips: GroundingChip[] = [];
  const seen = new Set<string>();

  if (result.searchEntryPointHtml) {
    const rawHtml = result.searchEntryPointHtml;
    let parsedViaDom = false;

    if (typeof DOMParser === 'function') {
      try {
        const parsed = new DOMParser().parseFromString(rawHtml, 'text/html');
        const anchors = parsed.querySelectorAll<HTMLAnchorElement>('a[href]');
        for (const anchor of Array.from(anchors)) {
          const safeUrl = sanitizeHttpUrl(anchor.getAttribute('href') ?? '');
          if (!safeUrl || seen.has(safeUrl)) continue;
          const label = resolveChipLabel(anchor.textContent ?? '', safeUrl, options);
          if (!label) continue;
          seen.add(safeUrl);
          chips.push({ label, url: safeUrl });
        }
        parsedViaDom = true;
      } catch {
        // Trusted Types (`require-trusted-types-for 'script'`) blocks DOMParser string input
      }
    }

    if (!parsedViaDom) {
      const anchorRe = /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let match: RegExpExecArray | null = anchorRe.exec(rawHtml);
      while (match) {
        const safeUrl = sanitizeHttpUrl(match[1] ?? '');
        if (safeUrl && !seen.has(safeUrl)) {
          const rawLabel = (match[2] ?? '').replace(/<[^>]*>/g, '');
          const label = resolveChipLabel(rawLabel, safeUrl, options);
          if (label) {
            seen.add(safeUrl);
            chips.push({ label, url: safeUrl });
          }
        }
        match = anchorRe.exec(rawHtml);
      }
    }
  }

  if (chips.length === 0 && Array.isArray(result.searchQueries)) {
    for (const query of result.searchQueries) {
      const trimmed = query.trim();
      if (!trimmed) continue;
      const safeUrl = sanitizeHttpUrl(
        `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`,
      );
      if (!safeUrl || seen.has(safeUrl)) continue;
      const label = applyLabelLimit(trimmed, options.maxLabelLength);
      if (!label) continue;
      seen.add(safeUrl);
      chips.push({ label, url: safeUrl });
    }
  }

  if (typeof options.maxChips === 'number') {
    return chips.slice(0, Math.max(0, options.maxChips));
  }

  return chips;
}
