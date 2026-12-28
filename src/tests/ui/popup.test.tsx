import { afterEach, describe, expect, it, vi } from 'vitest';
import { mergeSettingsPatch } from '@shared/storage';
import { PopupApp } from '@ui/popup/PopupApp';
import {
  clickEl,
  createMockSettings,
  createMockSnapshot,
  installChromeMock,
  renderUi,
  type RenderedHarness,
} from './testUtils';

let harness: RenderedHarness | null = null;

afterEach(async () => {
  if (harness) {
    await harness.unmount();
    harness = null;
  }
  vi.unstubAllGlobals();
});

describe('PopupApp', () => {
  it('renders live metrics, API tier status, and handles quick toggles & CTAs', async () => {
    let snapshot = createMockSnapshot();
    const ctrl = installChromeMock((msg) => {
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot };
      }
      if (msg.type === 'UPDATE_SETTINGS') {
        snapshot = {
          ...snapshot,
          settings: mergeSettingsPatch(snapshot.settings, msg.patch),
        };
        return { ok: true, settings: snapshot.settings };
      }
      if (msg.type === 'OPEN_SIDE_PANEL') {
        return { ok: true, opened: true };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<PopupApp />);
    const { container } = harness;

    expect(container.querySelector('[data-testid="api-status"]')?.textContent).toContain(
      '已连接 · 付费层',
    );
    expect(container.querySelector('[data-testid="metric-today-hidden"]')?.textContent).toBe('28');
    expect(container.querySelector('[data-testid="metric-pending-queue"]')?.textContent).toBe('2');
    expect(container.querySelector('[data-testid="metric-today-cost"]')?.textContent).toBe(
      '$0.0054',
    );

    // Quick 3-level intensity segmented control defaults to balanced -> switching to strict works
    const balancedBtn = container.querySelector(
      '[data-testid="popup-intensity-balanced"]',
    ) as HTMLButtonElement;
    const strictBtn = container.querySelector(
      '[data-testid="popup-intensity-strict"]',
    ) as HTMLButtonElement;
    expect(balancedBtn.getAttribute('aria-pressed')).toBe('true');
    await clickEl(strictBtn);
    expect(
      ctrl.sentMessages.some(
        (m) =>
          m.type === 'UPDATE_SETTINGS' &&
          m.patch.filter?.intensityPreset === 'strict' &&
          m.patch.filter?.dimensions?.clickbait_hype?.threshold === 0.56,
      ),
    ).toBe(true);
    expect(strictBtn.getAttribute('aria-pressed')).toBe('true');

    // Master toggle
    await clickEl(container.querySelector('[data-testid="popup-master-toggle"]'));
    expect(
      ctrl.sentMessages.some(
        (m) => m.type === 'UPDATE_SETTINGS' && m.patch.enabled === false,
      ),
    ).toBe(true);

    // Toggle For You & Image Vision
    await clickEl(container.querySelector('[data-testid="toggle-scan-for-you"]'));
    expect(
      ctrl.sentMessages.some(
        (m) => m.type === 'UPDATE_SETTINGS' && m.patch.filter?.scope?.scanForYou === false,
      ),
    ).toBe(true);

    await clickEl(container.querySelector('[data-testid="toggle-image-vision"]'));
    expect(
      ctrl.sentMessages.some(
        (m) => m.type === 'UPDATE_SETTINGS' && m.patch.api?.imageResolution === 'off',
      ),
    ).toBe(true);

    // Primary & secondary CTAs
    await clickEl(container.querySelector('[data-testid="btn-open-sidepanel"]'));
    expect(
      ctrl.sentMessages.some((m) => m.type === 'OPEN_SIDE_PANEL' && m.tabId === 42),
    ).toBe(true);

    await clickEl(container.querySelector('[data-testid="btn-open-options"]'));
    expect(ctrl.openOptionsPageSpy).toHaveBeenCalledTimes(1);
  });

  it('shows missing API key warning and reacts live to circuit breaker broadcasts', async () => {
    const snapshot = createMockSnapshot({
      settings: createMockSettings({ api: { geminiApiKey: '' } }),
    });

    const ctrl = installChromeMock((msg) => {
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot };
      }
      if (msg.type === 'RESET_CIRCUIT_BREAKER') {
        return { ok: true, circuitBreaker: { tripped: false } };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<PopupApp />);
    const { container } = harness;

    expect(container.querySelector('[data-testid="api-status"]')?.textContent).toContain(
      '未配置 Key',
    );
    expect(container.textContent).toContain('尚未配置 Gemini API Key');
    expect(container.querySelector('[data-testid="circuit-breaker-banner"]')).toBeNull();

    // Broadcast a tripped circuit breaker live
    await ctrl.emitBroadcast({
      type: 'XP_BROADCAST_CIRCUIT_BREAKER',
      state: {
        tripped: true,
        httpStatus: 429,
        reason: 'X 接口返回 HTTP 429 频控',
        resumeAt: Date.now() + 3_600_000,
      },
    });

    const banner = container.querySelector('[data-testid="circuit-breaker-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('风控熔断保护已触发');

    // Click reset inside banner
    const resetBtn = banner?.querySelector('button') ?? null;
    await clickEl(resetBtn);
    expect(ctrl.sentMessages.some((m) => m.type === 'RESET_CIRCUIT_BREAKER')).toBe(true);
    expect(container.querySelector('[data-testid="circuit-breaker-banner"]')).toBeNull();
  });

  it('calls chrome.sidePanel.open synchronously inside click gesture when sidePanel API is available', async () => {
    const snapshot = createMockSnapshot();
    const ctrl = installChromeMock(
      (msg) => {
        if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
          return { ok: true, snapshot };
        }
        return { ok: false, error: `Unhandled ${msg.type}` };
      },
      { enableSidePanelApi: true },
    );

    harness = await renderUi(<PopupApp />);
    const { container } = harness;

    const btn = container.querySelector('[data-testid="btn-open-sidepanel"]') as HTMLButtonElement;
    // Dispatch click synchronously and verify chrome.sidePanel.open was invoked immediately
    // on the same call stack (before any microtask/await) to preserve Chrome MV3 user gesture!
    let calledSynchronously = false;
    ctrl.sidePanelOpenSpy.mockImplementationOnce(() => {
      calledSynchronously = true;
      return Promise.resolve();
    });

    await clickEl(btn);
    expect(calledSynchronously).toBe(true);
    expect(ctrl.sidePanelOpenSpy).toHaveBeenCalledWith({ windowId: 7 });
    // Did NOT need to fall back to runtime OPEN_SIDE_PANEL message
    expect(ctrl.sentMessages.some((m) => m.type === 'OPEN_SIDE_PANEL')).toBe(false);
  });

  it('safely handles legacy v4 settings missing intensityPreset/calmPillStyle/showBadgeCount and custom preset without crashing', async () => {
    const baseSettings = createMockSettings();
    const legacyV4Settings = {
      ...baseSettings,
      schemaVersion: 4,
      filter: {
        ...baseSettings.filter,
        intensityPreset: undefined,
        calmPillStyle: undefined,
      },
      safety: {
        ...baseSettings.safety,
        showBadgeCount: undefined,
      },
    } as unknown as typeof baseSettings;

    let currentSettings = legacyV4Settings;
    installChromeMock((msg) => {
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot: createMockSnapshot({ settings: currentSettings }) };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<PopupApp />);
    expect(harness.container.querySelector('[data-testid="popup-intensity-bar"]')?.textContent).toContain(
      '平衡 · 推荐',
    );
    await harness.unmount();
    harness = null;

    // Also verify custom preset renders 自定义 pill without throwing
    currentSettings = createMockSettings({
      filter: {
        dimensions: { implausible_tech: { threshold: 0.83 } },
      },
    });
    harness = await renderUi(<PopupApp />);
    expect(
      harness.container.querySelector('[data-testid="popup-intensity-custom"]')?.textContent,
    ).toBe('自定义');
  });

  it('surfaces failed toggleEnabled and updateSettings outcomes in actionError banner and clears on success', async () => {
    let snapshot = createMockSnapshot();
    let shouldFail = true;
    installChromeMock((msg) => {
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot };
      }
      if (msg.type === 'UPDATE_SETTINGS') {
        if (shouldFail) {
          return { ok: false, error: 'storage quota exceeded' };
        }
        snapshot = {
          ...snapshot,
          settings: mergeSettingsPatch(snapshot.settings, msg.patch),
        };
        return { ok: true, settings: snapshot.settings };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<PopupApp />);
    const { container } = harness;

    // Master toggle failure
    await clickEl(container.querySelector('[data-testid="popup-master-toggle"]'));
    expect(container.querySelector('[data-testid="popup-action-error"]')?.textContent).toContain(
      'storage quota exceeded',
    );

    // Quick toggle failure (For You / Replies / Image Vision / Intensity)
    await clickEl(container.querySelector('[data-testid="popup-intensity-strict"]'));
    expect(container.querySelector('[data-testid="popup-action-error"]')?.textContent).toContain(
      'storage quota exceeded',
    );

    await clickEl(container.querySelector('[data-testid="toggle-scan-for-you"]'));
    expect(container.querySelector('[data-testid="popup-action-error"]')?.textContent).toContain(
      'storage quota exceeded',
    );

    await clickEl(container.querySelector('[data-testid="toggle-scan-replies"]'));
    expect(container.querySelector('[data-testid="popup-action-error"]')?.textContent).toContain(
      'storage quota exceeded',
    );

    await clickEl(container.querySelector('[data-testid="toggle-image-vision"]'));
    expect(container.querySelector('[data-testid="popup-action-error"]')?.textContent).toContain(
      'storage quota exceeded',
    );

    // Subsequent successful mutation clears actionError banner
    shouldFail = false;
    await clickEl(container.querySelector('[data-testid="toggle-scan-for-you"]'));
    expect(container.querySelector('[data-testid="popup-action-error"]')).toBeNull();
  });

  it('counts pending and failed staging queue items while excluding in_progress and terminal items', async () => {
    const base = createMockSnapshot();
    const first = base.stagingQueue[0]!;
    const snapshot = createMockSnapshot({
      stagingQueue: [
        { ...first, handleLower: 'p1', handle: 'P1', status: 'pending' },
        { ...first, handleLower: 'f1', handle: 'F1', status: 'failed' },
        { ...first, handleLower: 'ip1', handle: 'IP1', status: 'in_progress' },
        { ...first, handleLower: 'b1', handle: 'B1', status: 'blocked' },
      ],
    });

    installChromeMock((msg) => {
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<PopupApp />);
    expect(harness.container.querySelector('[data-testid="metric-pending-queue"]')?.textContent).toBe(
      '2',
    );
  });

  it('supports one-click temporary pause (15m / 1h), displays remaining snooze time, resumes immediately, and clears snooze on master toggle', async () => {
    let snapshot = createMockSnapshot();
    const ctrl = installChromeMock((msg) => {
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot };
      }
      if (msg.type === 'UPDATE_SETTINGS') {
        snapshot = {
          ...snapshot,
          settings: mergeSettingsPatch(snapshot.settings, msg.patch),
        };
        return { ok: true, settings: snapshot.settings };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<PopupApp />);
    const { container } = harness;

    // Active & not snoozed -> shows quick-pause buttons, hides snoozed banner
    expect(container.querySelector('[data-testid="popup-snooze-bar"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="popup-snoozed-banner"]')).toBeNull();
    expect(container.querySelector('[data-testid="btn-snooze-15m"]')?.textContent).toBe(
      '暂停 15 分钟',
    );
    expect(container.querySelector('[data-testid="btn-snooze-60m"]')?.textContent).toBe(
      '暂停 1 小时',
    );

    // Click "暂停 15 分钟" -> sends UPDATE_SETTINGS with future snoozeUntil and switches to snoozed banner
    const beforeClick = Date.now();
    await clickEl(container.querySelector('[data-testid="btn-snooze-15m"]'));
    const snoozeMsg = ctrl.sentMessages.find(
      (m) => m.type === 'UPDATE_SETTINGS' && typeof m.patch.snoozeUntil === 'number' && m.patch.snoozeUntil > beforeClick,
    );
    expect(snoozeMsg).toBeDefined();
    expect(container.querySelector('[data-testid="popup-snooze-bar"]')).toBeNull();
    expect(container.querySelector('[data-testid="popup-snoozed-banner"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="popup-snooze-remaining"]')?.textContent).toContain(
      '已暂停 · 剩余',
    );
    expect(container.querySelector('[data-testid="popup-master-status"]')?.textContent).toBe(
      '暂休中',
    );

    // Click "立即恢复" -> clears snoozeUntil and restores quick-pause bar
    await clickEl(container.querySelector('[data-testid="btn-snooze-resume"]'));
    expect(
      ctrl.sentMessages.some(
        (m) => m.type === 'UPDATE_SETTINGS' && m.patch.snoozeUntil === 0,
      ),
    ).toBe(true);
    expect(container.querySelector('[data-testid="popup-snoozed-banner"]')).toBeNull();
    expect(container.querySelector('[data-testid="popup-snooze-bar"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="popup-master-status"]')?.textContent).toBe(
      '已开启',
    );

    // Activate 1-hour snooze, then toggle master switch off -> cancels snooze and hides snooze bar
    await clickEl(container.querySelector('[data-testid="btn-snooze-60m"]'));
    expect(container.querySelector('[data-testid="popup-snoozed-banner"]')).not.toBeNull();

    await clickEl(container.querySelector('[data-testid="popup-master-toggle"]'));
    expect(
      ctrl.sentMessages.some(
        (m) =>
          m.type === 'UPDATE_SETTINGS' &&
          m.patch.enabled === false &&
          m.patch.snoozeUntil === 0,
      ),
    ).toBe(true);
    expect(snapshot.settings.enabled).toBe(false);
    expect(snapshot.settings.snoozeUntil).toBeUndefined();
    expect(container.querySelector('[data-testid="popup-snoozed-banner"]')).toBeNull();
    expect(container.querySelector('[data-testid="popup-snooze-bar"]')).toBeNull();
  });
});
