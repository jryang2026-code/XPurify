import { isAllowedTweetMediaUrl } from '@shared/media-url';
import { describe, expect, it } from 'vitest';

describe('shared/media-url', () => {
  it('accepts HTTPS URLs on exact X media CDN hosts with default port and no credentials', () => {
    expect(isAllowedTweetMediaUrl('https://pbs.twimg.com/media/abc123?format=jpg&name=large')).toBe(
      true,
    );
    expect(isAllowedTweetMediaUrl('https://PBS.TWIMG.COM/media/abc123.png')).toBe(true);
    expect(isAllowedTweetMediaUrl('https://pbs.twimg.com:443/media/abc123.jpg')).toBe(true);
    expect(
      isAllowedTweetMediaUrl('https://video.twimg.com/ext_tw_video/123/pu/vid/poster.jpg'),
    ).toBe(true);
    expect(isAllowedTweetMediaUrl('https://abs.twimg.com/sticky/media/thumb.webp')).toBe(true);
  });

  it('rejects HTTP, loopback, non-CDN hosts, substring spoofs, credentials, non-default ports, and non-HTTP schemes', () => {
    const rejected = [
      '',
      'not-a-url',
      'http://pbs.twimg.com/media/abc.jpg',
      'http://127.0.0.1/healthz',
      'http://127.0.0.1:8080/healthz',
      'https://127.0.0.1/healthz',
      'https://localhost/healthz',
      'https://x.com/i/api/graphql/secret',
      'https://twitter.com/i/api/secret',
      'https://example.com/?pbs.twimg.com/media/a.jpg',
      'https://example.com/pbs.twimg.com/media/a.jpg',
      'https://pbs.twimg.com.evil.com/media/a.jpg',
      'https://evil-pbs.twimg.com/media/a.jpg',
      'https://user:pass@pbs.twimg.com/media/a.jpg',
      'https://user@pbs.twimg.com/media/a.jpg',
      'https://pbs.twimg.com:8443/media/a.jpg',
      'https://pbs.twimg.com:80/media/a.jpg',
      'data:image/png;base64,iVBORw0KGgo=',
      'javascript:alert(1)',
      'file:///etc/passwd',
    ];

    for (const url of rejected) {
      expect(isAllowedTweetMediaUrl(url), `expected ${url} to be rejected`).toBe(false);
    }
  });
});
