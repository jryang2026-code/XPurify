import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mergeSettingsPatch } from '@shared/storage';
import { OptionsApp } from '@ui/options/OptionsApp';
import {
  clickEl,
  createMockSettings,
  createMockSnapshot,
  installChromeMock,
  renderUi,
  setInputValue,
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

describe('OptionsApp (v0.4 Calm Focus 3-Tab Studio)', () => {
  it('renders 3 core tabs, supports 3-level intensity presets, 4 plain-language toggles, calmPillStyle, and advanced Dimensions drawer', async () => {
    let settings = createMockSettings();
    const ctrl = installChromeMock((msg) => {
      if (msg.type === 'GET_SETTINGS') {
        return { ok: true, settings };
      }
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot: createMockSnapshot({ settings }) };
      }
      if (msg.type === 'UPDATE_SETTINGS') {
        settings = mergeSettingsPatch(settings, msg.patch);
        return { ok: true, settings };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<OptionsApp />);
    const { container } = harness;

    // Streamlined 3-tab sidebar navigation, defaulting to 净化策略
    expect(container.querySelectorAll('nav[aria-label="设置分类导航"] button')).toHaveLength(3);
    expect(container.querySelector('[data-testid="options-section-strategy"]')).not.toBeNull();

    // 3-level intensity selector defaults to balanced
    const balancedBtn = container.querySelector(
      '[data-testid="btn-intensity-balanced"]',
    ) as HTMLButtonElement;
    const strictBtn = container.querySelector(
      '[data-testid="btn-intensity-strict"]',
    ) as HTMLButtonElement;
    const gentleBtn = container.querySelector(
      '[data-testid="btn-intensity-gentle"]',
    ) as HTMLButtonElement;
    expect(balancedBtn.getAttribute('aria-pressed')).toBe('true');

    // Click 洁癖 -> dispatches buildIntensityPresetPatch('strict')
    await clickEl(strictBtn);
    expect(settings.filter.intensityPreset).toBe('strict');
    expect(settings.filter.dimensions.clickbait_hype.threshold).toBe(0.56);
    expect(settings.filter.dimensions.ai_reply_bot.threshold).toBe(0.78);
    expect(settings.filter.builderProtectionThreshold).toBe(0.72);
    expect(strictBtn.getAttribute('aria-pressed')).toBe('true');

    // Click 轻度 -> dispatches buildIntensityPresetPatch('gentle')
    await clickEl(gentleBtn);
    expect(settings.filter.intensityPreset).toBe('gentle');
    expect(settings.filter.dimensions.ai_reply_bot.threshold).toBe(0.9);

    // 4 plain-language toggles:
    // 1) Hype group toggles 4 dimensions together
    await clickEl(container.querySelector('[data-testid="toggle-group-hype"]'));
    expect(settings.filter.dimensions.clickbait_hype.enabled).toBe(false);
    expect(settings.filter.dimensions.implausible_tech.enabled).toBe(false);
    expect(settings.filter.dimensions.rehashed_old_tech.enabled).toBe(false);
    expect(settings.filter.dimensions.engagement_bait.enabled).toBe(false);
    // Re-enable hype group
    await clickEl(container.querySelector('[data-testid="toggle-group-hype"]'));
    expect(settings.filter.dimensions.implausible_tech.enabled).toBe(true);

    // 2) AI reply bot & 3) Toxic shill slop
    await clickEl(container.querySelector('[data-testid="toggle-group-ai-bot"]'));
    expect(settings.filter.dimensions.ai_reply_bot.enabled).toBe(false);
    await clickEl(container.querySelector('[data-testid="toggle-group-shill"]'));
    expect(settings.filter.dimensions.toxic_shill_slop.enabled).toBe(false);

    // 4) Promoted ads card rendered strictly ONCE across Options
    expect(container.querySelectorAll('[data-testid="card-hide-promoted-ads"]')).toHaveLength(1);
    const adToggle = container.querySelector(
      '[data-testid="toggle-hide-promoted-ads"]',
    ) as HTMLButtonElement;
    expect(adToggle.getAttribute('aria-checked')).toBe('true');
    await clickEl(adToggle);
    expect(settings.filter.scope.hidePromotedAds).toBe(false);

    // Calm pill grayscale visual toggle (default ON)
    const calmToggle = container.querySelector(
      '[data-testid="toggle-calm-pill-style"]',
    ) as HTMLButtonElement;
    expect(calmToggle.getAttribute('aria-checked')).toBe('true');
    await clickEl(calmToggle);
    expect(settings.filter.calmPillStyle).toBe(false);

    // Advanced Dimensions <details> drawer starts closed; expanding reveals sliders & Builder card
    const dimDrawer = container.querySelector(
      '[data-testid="drawer-advanced-dimensions"]',
    ) as HTMLDetailsElement;
    expect(dimDrawer.open).toBe(false);
    dimDrawer.open = true;

    expect(container.querySelector('[data-testid="options-section-dimensions"]')).not.toBeNull();
    expect(container.textContent).toContain('以一线开源作者与硬核工程师的实战内容为校准基准');

    // Fine-tuning implausible_tech slider transitions preset to 'custom' & shows 自定义 badge
    const slider = container.querySelector(
      '[data-testid="slider-dim-implausible_tech"]',
    ) as HTMLInputElement;
    await setInputValue(slider, '0.85');
    expect(
      ctrl.sentMessages.some(
        (m) =>
          m.type === 'UPDATE_SETTINGS' &&
          m.patch.filter?.dimensions?.implausible_tech?.threshold === 0.85,
      ),
    ).toBe(true);
    expect(settings.filter.intensityPreset).toBe('custom');
    expect(container.querySelector('[data-testid="badge-intensity-custom"]')?.textContent).toBe(
      '自定义',
    );
  });

  it('supports API key testing + advanced Decision 2/1 drawer, Custom Rules CRUD, and Lists & Data tab', async () => {
    let settings = createMockSettings({ api: { geminiApiKey: '' } });
    const ctrl = installChromeMock((msg) => {
      if (msg.type === 'GET_SETTINGS') {
        return { ok: true, settings };
      }
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot: createMockSnapshot({ settings }) };
      }
      if (msg.type === 'UPDATE_SETTINGS') {
        settings = mergeSettingsPatch(settings, msg.patch);
        return { ok: true, settings };
      }
      if (msg.type === 'TEST_API_KEY') {
        const model = msg.decisionModel ?? settings.api.decisionModel;
        return {
          ok: true,
          valid: true,
          latencyMs: 142,
          message: `${model} 连通性验证通过`,
          tierHint: 'Paid Tier',
        };
      }
      if (msg.type === 'IMPORT_CONFIG') {
        return { ok: false, error: '配置文件不是有效的 JSON 格式' };
      }
      if (msg.type === 'CLEAR_CACHE') {
        return { ok: true, cleared: true };
      }
      if (msg.type === 'RESET_CIRCUIT_BREAKER') {
        return { ok: true, circuitBreaker: { tripped: false } };
      }
      if (msg.type === 'EXPORT_CONFIG') {
        return { ok: true, json: JSON.stringify({ app: 'xpurify', settings }) };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<OptionsApp />);
    const { container } = harness;

    // 1. Custom Rules CRUD directly on Strategy tab (default active)
    await clickEl(container.querySelector('[data-testid="btn-preset-preset_ai_prompt_course"]'));
    expect(settings.filter.customRules).toHaveLength(1);

    await setInputValue(
      container.querySelector('[data-testid="input-rule-name"]') as HTMLInputElement,
      '过滤币圈土狗喊单',
    );
    await setInputValue(
      container.querySelector('[data-testid="input-rule-instruction"]') as HTMLTextAreaElement,
      '判断该推文是否在推荐土狗币、合约带单或拉群喊单',
    );
    await setInputValue(
      container.querySelector('[data-testid="select-rule-action"]') as HTMLSelectElement,
      'stage_block',
    );
    await clickEl(container.querySelector('[data-testid="btn-submit-rule"]'));
    expect(settings.filter.customRules).toHaveLength(2);
    const createdRule = settings.filter.customRules[1];
    expect(createdRule?.name).toBe('过滤币圈土狗喊单');

    await clickEl(container.querySelector(`[data-testid="btn-edit-rule-${createdRule?.id}"]`));
    await setInputValue(
      container.querySelector('[data-testid="input-rule-name"]') as HTMLInputElement,
      '过滤土狗与合约带单',
    );
    await clickEl(container.querySelector('[data-testid="btn-submit-rule"]'));
    expect(settings.filter.customRules[1]?.name).toBe('过滤土狗与合约带单');

    await clickEl(
      container.querySelector('[data-testid="btn-delete-rule-preset_ai_prompt_course"]'),
    );
    expect(settings.filter.customRules).toHaveLength(1);

    // 2. Navigate to API 与模型 tab
    await clickEl(container.querySelector('[data-testid="options-nav-api"]'));
    expect(container.querySelector('[data-testid="options-section-api"]')).not.toBeNull();

    // Advanced API drawer collapsed by default with live summary
    const apiDrawer = container.querySelector(
      '[data-testid="drawer-advanced-api"]',
    ) as HTMLDetailsElement;
    expect(apiDrawer.open).toBe(false);
    expect(apiDrawer.querySelector('summary')?.textContent).toContain(
      'gemini-decision-2 · 低清审图 · gemini-helium 核查',
    );

    // Test API key forwards default gemini-decision-2
    const keyInput = container.querySelector(
      '[data-testid="input-gemini-api-key"]',
    ) as HTMLInputElement;
    await setInputValue(keyInput, 'test-gemini-auth-key-999');
    await clickEl(container.querySelector('[data-testid="btn-test-api-key"]'));
    expect(
      ctrl.sentMessages.some(
        (m) =>
          m.type === 'TEST_API_KEY' &&
          m.apiKey === 'test-gemini-auth-key-999' &&
          m.decisionModel === 'gemini-decision-2',
      ),
    ).toBe(true);
    expect(container.querySelector('[data-testid="api-key-test-result"]')?.textContent).toContain(
      '142 ms',
    );

    // Expand advanced API drawer -> switch to gemini-decision-1 and re-test
    apiDrawer.open = true;
    const dec1Btn = container.querySelector(
      '[data-testid="btn-decision-model-gemini-decision-1"]',
    ) as HTMLButtonElement;
    await clickEl(dec1Btn);
    expect(settings.api.decisionModel).toBe('gemini-decision-1');
    await clickEl(container.querySelector('[data-testid="btn-test-api-key"]'));
    expect(
      ctrl.sentMessages.some(
        (m) => m.type === 'TEST_API_KEY' && m.decisionModel === 'gemini-decision-1',
      ),
    ).toBe(true);

    // 3. Navigate to 名单与数据 tab
    await clickEl(container.querySelector('[data-testid="options-nav-lists_data"]'));
    expect(container.querySelector('[data-testid="options-section-lists-data"]')).not.toBeNull();

    // Healthy state: NO top circuit breaker banner, and NO duplicate promoted-ad card
    expect(container.querySelector('[data-testid="circuit-breaker-banner"]')).toBeNull();
    expect(container.querySelectorAll('[data-testid="card-hide-promoted-ads"]')).toHaveLength(0);
    expect(container.textContent).toContain('已关注好友的转推（RT）将按原帖作者独立判定');

    // Quiet preferences: showBadgeCount defaults OFF, toggling dispatches UPDATE_SETTINGS
    const badgeToggle = container.querySelector(
      '[data-testid="toggle-show-badge-count"]',
    ) as HTMLButtonElement;
    expect(badgeToggle.getAttribute('aria-checked')).toBe('false');
    await clickEl(badgeToggle);
    expect(settings.safety.showBadgeCount).toBe(true);

    // Data Maintenance: export includeApiKey defaults false, invalid JSON error toast, cache clear
    const includeKeyCb = container.querySelector(
      '[data-testid="checkbox-export-include-key"]',
    ) as HTMLInputElement;
    expect(includeKeyCb.checked).toBe(false);

    await setInputValue(
      container.querySelector('[data-testid="textarea-import-json"]') as HTMLTextAreaElement,
      '{bad json',
    );
    await clickEl(container.querySelector('[data-testid="btn-import-json"]'));
    expect(container.querySelector('[data-testid="toast-banner"]')?.textContent).toContain(
      '配置文件不是有效的 JSON 格式',
    );

    await clickEl(container.querySelector('[data-testid="btn-clear-decisions-cache"]'));
    expect(
      ctrl.sentMessages.some((m) => m.type === 'CLEAR_CACHE' && m.target === 'decisions'),
    ).toBe(true);

    // Two-step Clear All confirm guard
    await clickEl(container.querySelector('[data-testid="btn-clear-all-request"]'));
    expect(ctrl.sentMessages.some((m) => m.type === 'CLEAR_CACHE' && m.target === 'all')).toBe(
      false,
    );
    await clickEl(container.querySelector('[data-testid="btn-clear-all-confirm"]'));
    expect(ctrl.sentMessages.some((m) => m.type === 'CLEAR_CACHE' && m.target === 'all')).toBe(
      true,
    );

    // Advanced Safety <details> drawer starts closed; opening reveals SafetyEscalationSection
    const safetyDrawer = container.querySelector(
      '[data-testid="drawer-advanced-safety"]',
    ) as HTMLDetailsElement;
    expect(safetyDrawer.open).toBe(false);
    safetyDrawer.open = true;
    const resetBtn = Array.from(safetyDrawer.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('重置状态'),
    );
    await clickEl(resetBtn ?? null);
    expect(ctrl.sentMessages.some((m) => m.type === 'RESET_CIRCUIT_BREAKER')).toBe(true);
  });

  it('safely renders legacy v4 settings missing intensityPreset/calmPillStyle/showBadgeCount and custom preset without crashing', async () => {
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
      if (msg.type === 'GET_SETTINGS') {
        return { ok: true, settings: currentSettings };
      }
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot: createMockSnapshot({ settings: currentSettings }) };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<OptionsApp />);
    expect(
      harness.container.querySelector('[data-testid="btn-intensity-balanced"]')?.getAttribute(
        'aria-pressed',
      ),
    ).toBe('true');
    expect(
      harness.container.querySelector('[data-testid="toggle-calm-pill-style"]')?.getAttribute(
        'aria-checked',
      ),
    ).toBe('true');
    await harness.unmount();
    harness = null;

    // Custom preset renders 自定义 pill and drawer summary cleanly
    currentSettings = createMockSettings({
      filter: {
        dimensions: { clickbait_hype: { threshold: 0.81 } },
      },
    });
    harness = await renderUi(<OptionsApp />);
    expect(
      harness.container.querySelector('[data-testid="badge-intensity-custom"]')?.textContent,
    ).toBe('自定义');
    expect(
      harness.container
        .querySelector('[data-testid="drawer-advanced-dimensions"] summary')
        ?.textContent,
    ).toContain('自定义阈值');
  });

  it('renders ToastBanner in a fixed pointer-events-safe viewport overlay and keeps error toasts visible for 6000ms', async () => {
    let settings = createMockSettings();
    let failUpdates = true;
    installChromeMock((msg) => {
      if (msg.type === 'GET_SETTINGS') {
        return { ok: true, settings };
      }
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot: createMockSnapshot({ settings }) };
      }
      if (msg.type === 'UPDATE_SETTINGS') {
        if (failUpdates) {
          return { ok: false, error: '保存配置失败：磁盘已满' };
        }
        settings = mergeSettingsPatch(settings, msg.patch);
        return { ok: true, settings };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<OptionsApp />);
    const { container } = harness;

    vi.useFakeTimers();
    try {
      // Trigger an error toast via failed intensity update
      const strictBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="btn-intensity-strict"]',
      );
      await act(async () => {
        strictBtn?.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      const overlay = container.querySelector('[data-testid="toast-overlay"]');
      const banner = container.querySelector('[data-testid="toast-banner"]');
      expect(overlay?.className).toContain('fixed');
      expect(overlay?.className).toContain('pointer-events-none');
      expect(banner?.className).toContain('pointer-events-auto');
      expect(banner?.getAttribute('data-tone')).toBe('error');
      expect(banner?.textContent).toContain('保存配置失败：磁盘已满');

      // Error toast stays visible past 3600ms and clears at 6000ms
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(container.querySelector('[data-testid="toast-banner"]')).not.toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      expect(container.querySelector('[data-testid="toast-banner"]')).toBeNull();

      // Success toast clears at 3600ms
      failUpdates = false;
      const gentleBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="btn-intensity-gentle"]',
      );
      await act(async () => {
        gentleBtn?.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(container.querySelector('[data-testid="toast-banner"]')?.getAttribute('data-tone')).toBe(
        'success',
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3700);
      });
      expect(container.querySelector('[data-testid="toast-banner"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps Tab 1 calm and supports $0 local mutedKeywords & /regex/ CRUD inside Tab 3 collapsed drawer with Chinese copy', async () => {
    let settings = createMockSettings();
    const ctrl = installChromeMock((msg) => {
      if (msg.type === 'GET_SETTINGS') {
        return { ok: true, settings };
      }
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot: createMockSnapshot({ settings }) };
      }
      if (msg.type === 'UPDATE_SETTINGS') {
        settings = mergeSettingsPatch(settings, msg.patch);
        return { ok: true, settings };
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<OptionsApp />);
    const { container } = harness;

    // Tab 1 (净化策略) remains uncluttered — MutedKeywordsSection is NOT mounted there
    expect(container.querySelector('[data-testid="options-section-muted-keywords"]')).toBeNull();
    expect(container.querySelector('[data-testid="drawer-muted-keywords"]')).toBeNull();

    // Switch to Tab 3 (名单与数据) where muted keywords live in a collapsed drawer
    await clickEl(container.querySelector('[data-testid="options-nav-lists_data"]'));
    const drawer = container.querySelector(
      '[data-testid="drawer-muted-keywords"]',
    ) as HTMLDetailsElement;
    expect(drawer).not.toBeNull();
    expect(drawer.open).toBe(false);
    expect(drawer.textContent).not.toContain('添加 / Add');
    expect(drawer.textContent).not.toContain('$0 Local Filter');

    drawer.open = true;
    expect(container.querySelector('[data-testid="options-section-muted-keywords"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="muted-keywords-empty"]')).not.toBeNull();

    const input = container.querySelector('[data-testid="input-muted-keyword"]') as HTMLInputElement;
    const addBtn = container.querySelector(
      '[data-testid="btn-add-muted-keyword"]',
    ) as HTMLButtonElement;
    expect(input.className).toContain('xp-field');
    expect(addBtn.textContent?.trim()).toBe('添加');

    // 1. Invalid regex shows inline Chinese validation error without dispatching UPDATE_SETTINGS
    await setInputValue(input, '/[invalid_regex/i');
    await clickEl(addBtn);
    const errorBox = container.querySelector('[data-testid="muted-keyword-error"]');
    expect(errorBox).not.toBeNull();
    expect(errorBox?.textContent).toContain('正则表达式语法无效');
    expect(ctrl.sentMessages.some((m) => m.type === 'UPDATE_SETTINGS')).toBe(false);

    // 2. Unsafe ReDoS regex is blocked inline before persisting
    await setInputValue(input, '/(a|aa)+/');
    await clickEl(addBtn);
    expect(container.querySelector('[data-testid="muted-keyword-error"]')?.textContent).toContain(
      '回溯风险',
    );
    expect(ctrl.sentMessages.some((m) => m.type === 'UPDATE_SETTINGS')).toBe(false);

    // 3. Add plain keyword
    await setInputValue(input, '#giveaway');
    await clickEl(addBtn);
    expect(container.querySelector('[data-testid="muted-keyword-error"]')).toBeNull();
    expect(settings.filter.mutedKeywords).toEqual(['#giveaway']);

    // 4. Duplicate (case-insensitive) shows inline validation error
    await setInputValue(input, '#GIVEAWAY');
    await clickEl(addBtn);
    expect(container.querySelector('[data-testid="muted-keyword-error"]')?.textContent).toContain(
      '已存在',
    );
    expect(settings.filter.mutedKeywords).toEqual(['#giveaway']);

    // 5. Add valid /regex/i pattern
    await setInputValue(input, '/\\b(airdrop|presale)\\b/i');
    await clickEl(addBtn);
    expect(settings.filter.mutedKeywords).toEqual(['#giveaway', '/\\b(airdrop|presale)\\b/i']);
    expect(container.querySelectorAll('[data-testid="muted-keyword-chip"]')).toHaveLength(2);
    expect(container.querySelector('[data-testid="badge-muted-keywords-count"]')?.textContent).toBe(
      '2',
    );
    expect(
      container.querySelector('[data-testid="badge-muted-keywords-summary"]')?.textContent,
    ).toContain('已配置 2 条规则');

    // 6. Remove keyword
    await clickEl(container.querySelector('[data-testid="btn-remove-muted-keyword-#giveaway"]'));
    expect(settings.filter.mutedKeywords).toEqual(['/\\b(airdrop|presale)\\b/i']);
    expect(container.querySelectorAll('[data-testid="muted-keyword-chip"]')).toHaveLength(1);
  });

  it('supports one-click Export JSON (redacting key by default) and Import JSON via paste and file upload with clear feedback', async () => {
    const { exportSettingsJson, importSettingsJson } = await import('@shared/storage');
    let settings = createMockSettings({
      api: { geminiApiKey: 'local-secret-api-key-999' },
      filter: {
        whitelistHandles: ['alice_dev'],
        localMuteHandles: ['spam_bot'],
      },
    });

    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const createObjectURLSpy = vi.fn(() => 'blob:mock-config');
    const revokeObjectURLSpy = vi.fn();
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    URL.createObjectURL = createObjectURLSpy;
    URL.revokeObjectURL = revokeObjectURLSpy;

    const ctrl = installChromeMock((msg) => {
      if (msg.type === 'GET_SETTINGS') {
        return { ok: true, settings };
      }
      if (msg.type === 'GET_DASHBOARD_SNAPSHOT') {
        return { ok: true, snapshot: createMockSnapshot({ settings }) };
      }
      if (msg.type === 'EXPORT_CONFIG') {
        return { ok: true, json: exportSettingsJson(settings, Boolean(msg.includeApiKey)) };
      }
      if (msg.type === 'IMPORT_CONFIG') {
        try {
          settings = importSettingsJson(msg.json, settings);
          return { ok: true, settings };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    try {
      harness = await renderUi(<OptionsApp />);
      const { container } = harness;

      // Switch to 名单与数据 tab
      await clickEl(container.querySelector('[data-testid="options-nav-lists_data"]'));
      expect(container.querySelector('[data-testid="export-config-summary"]')?.textContent).toContain(
        '白名单：1',
      );
      expect(container.querySelector('[data-testid="export-config-summary"]')?.textContent).toContain(
        '本地屏蔽：1',
      );

      // 1. One-click Export JSON (API key excluded by default)
      await clickEl(container.querySelector('[data-testid="btn-export-config"]'));
      expect(
        ctrl.sentMessages.some((m) => m.type === 'EXPORT_CONFIG' && m.includeApiKey === false),
      ).toBe(true);
      expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectURLSpy).toHaveBeenCalledTimes(1);
      expect(
        container.querySelector('[data-testid="config-export-feedback"]')?.textContent,
      ).toContain('已自动剔除 API Key');

      // 2. Import invalid JSON -> actionable inline + toast error, local state intact
      await setInputValue(
        container.querySelector('[data-testid="textarea-import-json"]') as HTMLTextAreaElement,
        JSON.stringify({ app: 'xpurify', settings: { filter: { intensityPreset: 'invalid_preset' } } }),
      );
      await clickEl(container.querySelector('[data-testid="btn-import-json"]'));
      expect(
        container.querySelector('[data-testid="config-import-feedback"]')?.textContent,
      ).toContain('filter.intensityPreset');
      expect(settings.api.geminiApiKey).toBe('local-secret-api-key-999');

      // 3. Import valid partial config via textarea -> updates UI summary & preserves local API key
      const validBackup = JSON.stringify({
        app: 'xpurify',
        schemaVersion: 5,
        settings: {
          filter: {
            intensityPreset: 'strict',
            whitelistHandles: ['@alice_dev', '@bob_builder'],
            localMuteHandles: ['@spam_bot', '@reply_bot'],
            customRules: [
              {
                name: '币圈喊单',
                instruction: '判断是否在推广山寨币或合约带单',
                threshold: 0.78,
                action: 'stage_block',
              },
            ],
          },
        },
      });
      await setInputValue(
        container.querySelector('[data-testid="textarea-import-json"]') as HTMLTextAreaElement,
        validBackup,
      );
      await clickEl(container.querySelector('[data-testid="btn-import-json"]'));
      expect(
        container.querySelector('[data-testid="config-import-feedback"]')?.textContent,
      ).toContain('配置导入成功并已立即生效');
      expect(container.querySelector('[data-testid="export-config-summary"]')?.textContent).toContain(
        '自定义规则：1',
      );
      expect(container.querySelector('[data-testid="export-config-summary"]')?.textContent).toContain(
        '白名单：2',
      );
      expect(settings.api.geminiApiKey).toBe('local-secret-api-key-999');
      expect(settings.filter.intensityPreset).toBe('strict');

      // 4. Import valid config via file input upload
      const fileInput = container.querySelector(
        '[data-testid="input-import-file"]',
      ) as HTMLInputElement;
      const mockFile = {
        name: 'xpurify-backup.json',
        size: 128,
        text: async () =>
          JSON.stringify({
            app: 'xpurify',
            settings: {
              filter: {
                intensityPreset: 'gentle',
                whitelistHandles: ['@carol_dev'],
              },
            },
          }),
      } as unknown as File;
      Object.defineProperty(fileInput, 'files', {
        configurable: true,
        value: [mockFile],
      });
      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(settings.filter.intensityPreset).toBe('gentle');
      expect(settings.filter.whitelistHandles).toEqual(['carol_dev']);
      expect(settings.api.geminiApiKey).toBe('local-secret-api-key-999');
    } finally {
      anchorClickSpy.mockRestore();
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});
