import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractGroundingChips,
  isSafeHttpUrl,
  sanitizeHttpUrl,
  type GroundingChip,
} from '@shared/grounding';
import {
  extractGroundingChips as barrelExtractGroundingChips,
  isSafeHttpUrl as barrelIsSafeHttpUrl,
  sanitizeHttpUrl as barrelSanitizeHttpUrl,
} from '@shared/index';
import { isSafeHttpUrl as runtimeIsSafeHttpUrl } from '@ui/shared/runtime';

describe('shared/grounding', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('re-exports public API from @shared/index and keeps isSafeHttpUrl in @ui/shared/runtime', () => {
    expect(barrelSanitizeHttpUrl).toBe(sanitizeHttpUrl);
    expect(barrelIsSafeHttpUrl).toBe(isSafeHttpUrl);
    expect(barrelExtractGroundingChips).toBe(extractGroundingChips);
    expect(runtimeIsSafeHttpUrl).toBe(isSafeHttpUrl);
  });

  describe('sanitizeHttpUrl & isSafeHttpUrl', () => {
    it('accepts and normalizes valid http and https URLs', () => {
      expect(sanitizeHttpUrl('https://example.com')).toBe('https://example.com/');
      expect(sanitizeHttpUrl('http://example.com/path?a=1#frag')).toBe(
        'http://example.com/path?a=1#frag',
      );
      expect(sanitizeHttpUrl('  https://www.google.com/search?q=test  ')).toBe(
        'https://www.google.com/search?q=test',
      );

      expect(isSafeHttpUrl('https://example.com')).toBe(true);
      expect(isSafeHttpUrl('http://localhost:3000')).toBe(true);
    });

    it('rejects unsafe protocols, relative paths, and malformed URLs', () => {
      const unsafe = [
        '',
        '   ',
        'javascript:alert(1)',
        'JAVASCRIPT:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'file:///etc/passwd',
        'ftp://example.com/file',
        'vbscript:msgbox(1)',
        '/relative/path',
        'not a url',
      ];

      for (const raw of unsafe) {
        expect(sanitizeHttpUrl(raw)).toBeNull();
        expect(isSafeHttpUrl(raw)).toBe(false);
      }
    });
  });

  describe('extractGroundingChips', () => {
    it('extracts valid http/https chips via DOMParser and filters unsafe protocols', () => {
      const html = `
        <div>
          <a href="https://www.google.com/search?q=PostgreSQL+ACID">PostgreSQL ACID</a>
          <a href="javascript:alert(1)">XSS</a>
          <a href="data:text/html,evil">Data</a>
          <a href="http://example.com/docs">HTTP Docs</a>
        </div>
      `;

      const chips: GroundingChip[] = extractGroundingChips({ searchEntryPointHtml: html });
      expect(chips).toEqual([
        { label: 'PostgreSQL ACID', url: 'https://www.google.com/search?q=PostgreSQL+ACID' },
        { label: 'HTTP Docs', url: 'http://example.com/docs' },
      ]);
    });

    it('falls back to Trusted Types-safe regex when DOMParser throws', () => {
      const parseSpy = vi
        .spyOn(DOMParser.prototype, 'parseFromString')
        .mockImplementation(() => {
          throw new TypeError("This document requires 'TrustedHTML' assignment.");
        });

      const html = `
        <div class="chips">
          <a class="chip" href="https://www.google.com/search?q=trusted+types">Trusted Types</a>
          <a href="javascript:alert(1)">Blocked XSS</a>
          <a href='http://example.org/info'><span>Nested</span> Info</a>
        </div>
      `;

      const chips = extractGroundingChips({ searchEntryPointHtml: html });
      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(chips).toEqual([
        { label: 'Trusted Types', url: 'https://www.google.com/search?q=trusted+types' },
        { label: 'Nested Info', url: 'http://example.org/info' },
      ]);
    });

    it('falls back to regex when DOMParser is unavailable', () => {
      const origDOMParser = globalThis.DOMParser;
      // @ts-expect-error simulating environment without DOMParser
      globalThis.DOMParser = undefined;
      try {
        const html = '<a href="https://example.com/a">Alpha</a>';
        expect(extractGroundingChips({ searchEntryPointHtml: html })).toEqual([
          { label: 'Alpha', url: 'https://example.com/a' },
        ]);
      } finally {
        globalThis.DOMParser = origDOMParser;
      }
    });

    it('deduplicates links by normalized URL', () => {
      const html = `
        <a href="https://example.com">First</a>
        <a href="https://example.com/">Duplicate trailing slash</a>
        <a href="https://EXAMPLE.COM/">Duplicate uppercase host</a>
        <a href="https://example.com/other">Other</a>
      `;

      expect(extractGroundingChips({ searchEntryPointHtml: html })).toEqual([
        { label: 'First', url: 'https://example.com/' },
        { label: 'Other', url: 'https://example.com/other' },
      ]);
    });

    it('truncates labels when maxLabelLength is set and preserves full labels otherwise', () => {
      const longLabel = 'A'.repeat(120);
      const html = `<a href="https://example.com/long">${longLabel}</a>`;

      const truncated = extractGroundingChips(
        { searchEntryPointHtml: html },
        { maxLabelLength: 80 },
      );
      expect(truncated[0]?.label).toBe('A'.repeat(80));
      expect(truncated[0]?.label.length).toBe(80);

      const untruncated = extractGroundingChips({ searchEntryPointHtml: html });
      expect(untruncated[0]?.label).toBe(longLabel);
      expect(untruncated[0]?.label.length).toBe(120);
    });

    it('handles empty anchor labels according to fallbackLabelToUrl in both DOMParser and regex paths', () => {
      const html = `
        <a href="https://example.com/empty">   </a>
        <a href="https://example.com/labeled">Labeled</a>
      `;

      expect(
        extractGroundingChips({ searchEntryPointHtml: html }, { fallbackLabelToUrl: false }),
      ).toEqual([{ label: 'Labeled', url: 'https://example.com/labeled' }]);

      expect(
        extractGroundingChips({ searchEntryPointHtml: html }, { fallbackLabelToUrl: true }),
      ).toEqual([
        { label: 'https://example.com/empty', url: 'https://example.com/empty' },
        { label: 'Labeled', url: 'https://example.com/labeled' },
      ]);

      // Verify identical behavior under regex fallback when DOMParser throws
      vi.spyOn(DOMParser.prototype, 'parseFromString').mockImplementation(() => {
        throw new TypeError('Trusted Types blocked');
      });

      expect(
        extractGroundingChips({ searchEntryPointHtml: html }, { fallbackLabelToUrl: false }),
      ).toEqual([{ label: 'Labeled', url: 'https://example.com/labeled' }]);

      expect(
        extractGroundingChips({ searchEntryPointHtml: html }, { fallbackLabelToUrl: true }),
      ).toEqual([
        { label: 'https://example.com/empty', url: 'https://example.com/empty' },
        { label: 'Labeled', url: 'https://example.com/labeled' },
      ]);
    });

    it('falls back to searchQueries when searchEntryPointHtml is missing or yields zero valid chips', () => {
      const fromMissingHtml = extractGroundingChips({
        searchQueries: ['  PostgreSQL ACID  ', '', 'PostgreSQL ACID', 'SQLite WAL'],
      });
      expect(fromMissingHtml).toEqual([
        {
          label: 'PostgreSQL ACID',
          url: 'https://www.google.com/search?q=PostgreSQL%20ACID',
        },
        {
          label: 'SQLite WAL',
          url: 'https://www.google.com/search?q=SQLite%20WAL',
        },
      ]);

      const fromOnlyUnsafeHtml = extractGroundingChips({
        searchEntryPointHtml: '<a href="javascript:alert(1)">XSS</a>',
        searchQueries: ['safe fallback query'],
      });
      expect(fromOnlyUnsafeHtml).toEqual([
        {
          label: 'safe fallback query',
          url: 'https://www.google.com/search?q=safe%20fallback%20query',
        },
      ]);
    });

    it('enforces maxChips caps', () => {
      const html = Array.from({ length: 8 }, (_, idx) => {
        return `<a href="https://example.com/${idx}">Chip ${idx}</a>`;
      }).join('');

      expect(extractGroundingChips({ searchEntryPointHtml: html }, { maxChips: 4 })).toHaveLength(
        4,
      );
      expect(extractGroundingChips({ searchEntryPointHtml: html }, { maxChips: 6 })).toHaveLength(
        6,
      );
      expect(extractGroundingChips({ searchEntryPointHtml: html }, { maxChips: 0 })).toEqual([]);
    });

    it('never writes to innerHTML under strict Trusted Types', () => {
      const origDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!;
      Object.defineProperty(Element.prototype, 'innerHTML', {
        configurable: true,
        get: origDesc.get,
        set() {
          throw new TypeError("This document requires 'TrustedHTML' assignment.");
        },
      });

      try {
        const chips = extractGroundingChips({
          searchEntryPointHtml: '<a href="https://www.google.com/search?q=safe">Safe</a>',
        });
        expect(chips).toEqual([
          { label: 'Safe', url: 'https://www.google.com/search?q=safe' },
        ]);
      } finally {
        Object.defineProperty(Element.prototype, 'innerHTML', origDesc);
      }
    });
  });
});
