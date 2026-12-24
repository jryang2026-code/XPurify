// ============================================================================
// XPurify Shared Tweet Media URL Allowlist
// Pure TypeScript (zero Chrome APIs) for MAIN world, ISOLATED world, and SW.
// ============================================================================

export const ALLOWED_TWEET_MEDIA_HOSTS: ReadonlySet<string> = new Set([
  'pbs.twimg.com',
  'video.twimg.com',
  'abs.twimg.com',
]);

/**
 * Validates that a tweet media URL is an HTTPS URL on an exact X media CDN host
 * without embedded credentials or non-default ports.
 */
export function isAllowedTweetMediaUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') {
    return false;
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return false;
  }

  if (parsed.port !== '') {
    return false;
  }

  return ALLOWED_TWEET_MEDIA_HOSTS.has(parsed.hostname.toLowerCase());
}
