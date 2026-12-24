import {
  formatCountdown,
  formatPercent,
  formatTokens,
  formatUsd,
  queryActiveTabTarget,
  scrollToTweetOrOpen,
  sendRuntimeMessage,
} from '@ui/shared/runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockSettings, installChromeMock } from './testUtils';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('UI runtime IPC wrapper & formatters', () => {
  it('unwraps Promise-based chrome.runtime.sendMessage responses cleanly', async () => {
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

  it('captures rejected chrome.runtime.sendMessage promises into { ok: false, error }', async () => {
    const ctrl = installChromeMock(() => ({ ok: true, cleared: true }));
    ctrl.setSendMessageError('Receiving end does not exist.');

    const res = await sendRuntimeMessage({ type: 'CLEAR_CACHE', target: 'decisions' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('Receiving end does not exist.');
    }
  });

  it('handles direct Promise-returning sendMessage mocks', async () => {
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

    const res = await sendRuntimeMessage({
      type: 'TEST_API_KEY',
      apiKey: 'test-gemini-auth-key-001',
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.valid).toBe(true);
      expect(res.data.latencyMs).toBe(145);
    }
  });

  it('falls back to opening a new tab when tabs.sendMessage rejects or reports not found', async () => {
    const ctrl = installChromeMock(() => ({ ok: true, cleared: true }));
    ctrl.tabsSendMessageSpy.mockRejectedValueOnce(new Error('Could not establish connection.'));

    const rejectedRes = await scrollToTweetOrOpen('1880000002', 'Hype_Guru');
    expect(rejectedRes).toEqual({ scrolled: false, openedTab: true });
    expect(ctrl.tabsCreateSpy).toHaveBeenCalledWith({
      url: 'https://x.com/Hype_Guru/status/1880000002',
    });

    ctrl.tabsSendMessageSpy.mockResolvedValueOnce({ ok: true, found: false });
    const notFoundRes = await scrollToTweetOrOpen('1880000003', 'alice_dev');
    expect(notFoundRes).toEqual({ scrolled: false, openedTab: true });
    expect(ctrl.tabsCreateSpy).toHaveBeenCalledWith({
      url: 'https://x.com/alice_dev/status/1880000003',
    });
  });

  it('returns empty active tab target when chrome.tabs.query rejects', async () => {
    const ctrl = installChromeMock(() => ({ ok: true, cleared: true }));
    ctrl.tabsQuerySpy.mockRejectedValueOnce(new Error('Tabs cannot be queried right now.'));

    const target = await queryActiveTabTarget();
    expect(target).toEqual({ tabId: undefined, windowId: undefined });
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
      async sendMessage(this: unknown, _msg: unknown) {
        if (this !== runtimeObj) {
          throw new TypeError('Illegal invocation: chrome.runtime.sendMessage');
        }
        return { ok: true, cleared: true };
      },
    };

    const tabsObj = {
      async query(this: unknown, _info: unknown) {
        if (this !== tabsObj) {
          throw new TypeError('Illegal invocation: chrome.tabs.query');
        }
        return [{ id: 77, windowId: 9, url: 'https://x.com/home' } as chrome.tabs.Tab];
      },
      async sendMessage(this: unknown, _tabId: number, _msg: unknown) {
        if (this !== tabsObj) {
          throw new TypeError('Illegal invocation: chrome.tabs.sendMessage');
        }
        return { ok: true, found: true };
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
