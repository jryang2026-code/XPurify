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

describe('OptionsApp', () => {
  it('tests API key connectivity and updates dimension thresholds & builder protection', async () => {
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
      return { ok: false, error: `Unhandled ${msg.type}` };
    });

    harness = await renderUi(<OptionsApp />);
    const { container } = harness;

    // Section 1: API & Model -> enter API key, verify Decision 2 default & model switch + test connectivity
    const dec2Btn = container.querySelector(
      '[data-testid="btn-decision-model-gemini-decision-2"]',
    ) as HTMLButtonElement;
    const dec1Btn = container.querySelector(
      '[data-testid="btn-decision-model-gemini-decision-1"]',
    ) as HTMLButtonElement;
    expect(dec2Btn).not.toBeNull();
    expect(dec1Btn).not.toBeNull();
    expect(dec2Btn.getAttribute('aria-pressed')).toBe('true');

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
    const testResult = container.querySelector('[data-testid="api-key-test-result"]');
    expect(testResult?.textContent).toContain('连接正常');
    expect(testResult?.textContent).toContain('142 ms');
    expect(testResult?.textContent).toContain('gemini-decision-2');

    // Switch Stage-1 model to gemini-decision-1 and re-test
    await clickEl(dec1Btn);
    expect(
      ctrl.sentMessages.some(
        (m) => m.type === 'UPDATE_SETTINGS' && m.patch.api?.decisionModel === 'gemini-decision-1',
      ),
    ).toBe(true);
    expect(dec1Btn.getAttribute('aria-pressed')).toBe('true');

    await clickEl(container.querySelector('[data-testid="btn-test-api-key"]'));
    expect(
      ctrl.sentMessages.some(
        (m) =>
          m.type === 'TEST_API_KEY' &&
          m.apiKey === 'test-gemini-auth-key-999' &&
          m.decisionModel === 'gemini-decision-1',
      ),
    ).toBe(true);

    // Section 2: Dimensions & Builder Protection
    await clickEl(container.querySelector('[data-testid="options-nav-dimensions"]'));
    expect(container.querySelector('[data-testid="options-section-dimensions"]')).not.toBeNull();
    expect(container.textContent).toContain('以一线开源作者与硬核工程师的实战内容为校准基准');

    // Update implausible_tech threshold slider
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
    expect(
      container.querySelector('[data-testid="threshold-value-implausible_tech"]')?.textContent,
    ).toBe('85%');

    // Switch implausible_tech action to stage_block
    const dimCard = container.querySelector('[data-testid="dimension-card-implausible_tech"]');
    const stageBtn = Array.from(dimCard?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('折叠+进队列'),
    );
    await clickEl(stageBtn ?? null);
    expect(
      ctrl.sentMessages.some(
        (m) =>
          m.type === 'UPDATE_SETTINGS' &&
          m.patch.filter?.dimensions?.implausible_tech?.action === 'stage_block',
      ),
    ).toBe(true);
  });

  it('supports full Custom Natural-Language Rules CRUD and Data Maintenance import/cache actions', async () => {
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

    // Navigate to Custom Rules section
    await clickEl(container.querySelector('[data-testid="options-nav-custom_rules"]'));
    expect(container.querySelector('[data-testid="options-section-custom-rules"]')).not.toBeNull();

    // 1. Apply one-click preset template
    await clickEl(container.querySelector('[data-testid="btn-preset-preset_ai_prompt_course"]'));
    expect(settings.filter.customRules).toHaveLength(1);
    expect(container.textContent).toContain('过滤卖 AI 提示词/付费课营销号');

    // 2. Create custom rule via form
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
    expect(createdRule?.action).toBe('stage_block');

    // 3. Edit the newly created rule
    await clickEl(
      container.querySelector(`[data-testid="btn-edit-rule-${createdRule?.id}"]`),
    );
    await setInputValue(
      container.querySelector('[data-testid="input-rule-name"]') as HTMLInputElement,
      '过滤土狗与合约带单',
    );
    await clickEl(container.querySelector('[data-testid="btn-submit-rule"]'));
    expect(settings.filter.customRules[1]?.name).toBe('过滤土狗与合约带单');

    // 4. Delete the preset rule
    await clickEl(
      container.querySelector('[data-testid="btn-delete-rule-preset_ai_prompt_course"]'),
    );
    expect(settings.filter.customRules).toHaveLength(1);

    // 5. Navigate to Data & Maintenance -> test invalid JSON import error & Clear Cache
    await clickEl(container.querySelector('[data-testid="options-nav-data"]'));
    expect(container.querySelector('[data-testid="options-section-data"]')).not.toBeNull();

    // Checkbox include API key defaults to unchecked
    const includeKeyCb = container.querySelector(
      '[data-testid="checkbox-export-include-key"]',
    ) as HTMLInputElement;
    expect(includeKeyCb.checked).toBe(false);

    // Invalid JSON import displays error toast
    await setInputValue(
      container.querySelector('[data-testid="textarea-import-json"]') as HTMLTextAreaElement,
      '{bad json',
    );
    await clickEl(container.querySelector('[data-testid="btn-import-json"]'));
    expect(container.querySelector('[data-testid="toast-banner"]')?.textContent).toContain(
      '配置文件不是有效的 JSON 格式',
    );

    // Clear decisions cache
    await clickEl(container.querySelector('[data-testid="btn-clear-decisions-cache"]'));
    expect(
      ctrl.sentMessages.some((m) => m.type === 'CLEAR_CACHE' && m.target === 'decisions'),
    ).toBe(true);

    // Two-step Clear All confirm guard
    await clickEl(container.querySelector('[data-testid="btn-clear-all-request"]'));
    expect(
      ctrl.sentMessages.some((m) => m.type === 'CLEAR_CACHE' && m.target === 'all'),
    ).toBe(false);
    await clickEl(container.querySelector('[data-testid="btn-clear-all-confirm"]'));
    expect(
      ctrl.sentMessages.some((m) => m.type === 'CLEAR_CACHE' && m.target === 'all'),
    ).toBe(true);

    // Navigate to Scope & Display section -> verify v0.2 hidePromotedAds toggle & protectFollowing copy
    await clickEl(container.querySelector('[data-testid="options-nav-scope"]'));
    const scopeSection = container.querySelector('[data-testid="options-section-scope"]');
    expect(scopeSection).not.toBeNull();
    expect(container.querySelectorAll('[data-testid="card-hide-promoted-ads"]')).toHaveLength(1);
    expect(scopeSection?.textContent).toContain('自动本地折叠 X 推广广告（$0 成本）');
    expect(scopeSection?.textContent).toContain('已关注好友的转推（RT）将按原帖作者独立判定');

    const adToggle = container.querySelector(
      '[data-testid="toggle-hide-promoted-ads"]',
    ) as HTMLButtonElement;
    expect(adToggle.getAttribute('aria-checked')).toBe('true');
    await clickEl(adToggle);
    expect(
      ctrl.sentMessages.some(
        (m) => m.type === 'UPDATE_SETTINGS' && m.patch.filter?.scope?.hidePromotedAds === false,
      ),
    ).toBe(true);
    expect(settings.filter.scope.hidePromotedAds).toBe(false);

    // Navigate to Safety section and reset circuit breaker
    await clickEl(container.querySelector('[data-testid="options-nav-safety"]'));
    expect(container.querySelector('[data-testid="options-section-safety"]')).not.toBeNull();
    const resetBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('重置状态'),
    );
    await clickEl(resetBtn ?? null);
    expect(ctrl.sentMessages.some((m) => m.type === 'RESET_CIRCUIT_BREAKER')).toBe(true);
  });
});
