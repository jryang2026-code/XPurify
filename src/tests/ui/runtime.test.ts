import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatCountdown,
  formatPercent,
  formatTokens,
  formatUsd,
  queryActiveTabTarget,
  scrollToTweetOrOpen,
  sendRuntimeMessage,
} from '@ui/shared/runtime';
import { createMockSettings, installChromeMock } from './testUtils';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('UI runtime IPC wrapper & formatters', () => {
  it('unwraps callback-based chrome.runtime.sendMessage responses cleanly', async () => {
    const settings = createMockSettings();
    const ctrl = installChromeMock((msg) => {
      if (msg.type === 'GET_SETTINGS') {
        return { ok: true, settings };
      }
      return { ok: false, error: 'unsupported' };
    });

    const res = await sendRuntimeMessage({ type: 'GET_SETTINGS' });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.settings.api.geminiApiKey).toBe(settings.api.geminiApiKey);
    }
    expect(ctrl.sentMessages).toHaveLength(1);
  });

  it('captures chrome.runtime.lastError into { ok: false, error }', async () => {
    const ctrl = installChromeMock(() => ({ ok: true, cleared: true }));
    ctrl.setLastError('Receiving end does not exist.');

    const res = await sendRuntimeMessage({ type: 'CLEAR_CACHE', target: 'decisions' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('Receiving end does not exist.');
    }
  });

  it('handles Promise-returning sendMessage mocks as well', async () => {
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn().mockResolvedValue({
          ok: true,
          valid: true,
          latencyMs: 145,
          message: 'OK',
        }),
      },
    });

    const res = await sendRuntimeMessage({ type: 'TEST_API_KEY', apiKey: 'test-gemini-auth-key-001' });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.valid).toBe(true);
      expect(res.data.latencyMs).toBe(145);
    }
  });

  it('formats USD, percentages, tokens, and countdowns accurately', () => {
    expect(formatUsd(0)).toBe('$0.0000');
    expect(formatUsd(0.0054)).toBe('$0.0054');
    expect(formatUsd(0.123)).toBe('$0.123');
    expect(formatUsd(2.5)).toBe('$2.50');
    expect(formatPercent(0.914)).toBe('91%');
    expect(formatTokens(5600)).toBe('5,600');
    expect(formatTokens(48200)).toBe('48.2k');
    expect(formatCountdown(10_000 + 45_000, 10_000)).toBe('45秒');
    expect(formatCountdown(10_000 + 125_000, 10_000)).toBe('2分5秒');
  });

  it('preserves chrome.runtime and chrome.tabs `this` receiver to prevent Illegal invocation', async () => {
    const runtimeObj = {
      lastError: undefined as { message: string } | undefined,
      sendMessage(
        this: unknown,
        _msg: unknown,
        cb: (resp: unknown) => void,
      ) {
        if (this !== runtimeObj) {
          throw new TypeError('Illegal invocation: chrome.runtime.sendMessage');
        }
        cb({ ok: true, cleared: true });
      },
    };

    const tabsObj = {
      query(
        this: unknown,
        _info: unknown,
        cb: (tabs: chrome.tabs.Tab[]) => void,
      ) {
        if (this !== tabsObj) {
          throw new TypeError('Illegal invocation: chrome.tabs.query');
        }
        cb([{ id: 77, windowId: 9, url: 'https://x.com/home' } as chrome.tabs.Tab]);
      },
      sendMessage(
        this: unknown,
        _tabId: number,
        _msg: unknown,
        cb: (resp: unknown) => void,
      ) {
        if (this !== tabsObj) {
          throw new TypeError('Illegal invocation: chrome.tabs.sendMessage');
        }
        cb({ ok: true, found: true });
      },
      create: vi.fn(),
    };

    vi.stubGlobal('chrome', { runtime: runtimeObj, tabs: tabsObj });

    const runtimeRes = await sendRuntimeMessage({ type: 'CLEAR_CACHE', target: 'decisions' });
    expect(runtimeRes.ok).toBe(true);

    const target = await queryActiveTabTarget();
    expect(target).toEqual({ tabId: 77, windowId: 9 });

    const scrollRes = await scrollToTweetOrOpen('1999', 'alice');
    expect(scrollRes).toEqual({ scrolled: true, openedTab: false });
  });
});
