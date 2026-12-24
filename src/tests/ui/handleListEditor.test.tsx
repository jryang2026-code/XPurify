import { HandleListEditor } from '@ui/shared/HandleListEditor';
import { AuthorsAndListsTab } from '@ui/sidepanel/AuthorsAndListsTab';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clickEl,
  createMockSettings,
  type RenderedHarness,
  renderUi,
  setInputValue,
} from './testUtils';

let harness: RenderedHarness | null = null;

afterEach(async () => {
  if (harness) {
    await harness.unmount();
    harness = null;
  }
});

describe('HandleListEditor', () => {
  it('clears draft input when async onAdd resolves to true or void, and preserves draft when it resolves to false', async () => {
    const onAdd = vi
      .fn<(handle: string) => Promise<boolean | void>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(undefined);
    const onRemove = vi.fn();

    harness = await renderUi(
      <HandleListEditor
        frameless
        handles={['existing_user']}
        placeholder="输入 @handle"
        badgeCls="border-emerald-500/30 bg-emerald-950/60 text-emerald-200"
        inputTestId="test-handle-input"
        submitTestId="test-handle-submit"
        onAdd={onAdd}
        onRemove={onRemove}
      />,
    );

    const input = harness.container.querySelector(
      '[data-testid="test-handle-input"]',
    ) as HTMLInputElement;
    const submitBtn = harness.container.querySelector(
      '[data-testid="test-handle-submit"]',
    ) as HTMLButtonElement;

    // 1. Failed async onAdd returning false preserves draft text
    await setInputValue(input, '@Alice_Dev');
    await clickEl(submitBtn);
    expect(onAdd).toHaveBeenNthCalledWith(1, 'alice_dev');
    expect(input.value).toBe('@Alice_Dev');

    // 2. Retry succeeds (resolves true) -> clears draft text
    await clickEl(submitBtn);
    expect(onAdd).toHaveBeenNthCalledWith(2, 'alice_dev');
    expect(input.value).toBe('');

    // 3. Async onAdd resolving void -> clears draft text
    await setInputValue(input, '  @Bob_Builder  ');
    await clickEl(submitBtn);
    expect(onAdd).toHaveBeenNthCalledWith(3, 'bob_builder');
    expect(input.value).toBe('');
  });

  it('supports synchronous onAdd returning void/boolean, quickAdds, custom copy, and removeAriaLabel', async () => {
    const onAdd = vi
      .fn<(handle: string) => boolean | void>()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(undefined);
    const onRemove = vi.fn();

    harness = await renderUi(
      <HandleListEditor
        title="白名单"
        subtitle="测试副标题"
        handles={['alice']}
        placeholder="输入 @handle"
        badgeCls="border-sky-500/30 bg-sky-950/50 text-sky-200"
        submitLabel="屏蔽"
        emptyText="空空如也"
        removeAriaLabel={(h) => `取消屏蔽 @${h}`}
        quickAdds={['alice', 'CarOl']}
        inputTestId="sync-handle-input"
        submitTestId="sync-handle-submit"
        onAdd={onAdd}
        onRemove={onRemove}
      />,
    );

    const { container } = harness;
    expect(container.textContent).toContain('白名单');
    expect(container.textContent).toContain('测试副标题');

    const input = container.querySelector('[data-testid="sync-handle-input"]') as HTMLInputElement;
    const submitBtn = container.querySelector(
      '[data-testid="sync-handle-submit"]',
    ) as HTMLButtonElement;
    expect(submitBtn.textContent).toContain('屏蔽');

    // Sync returning false keeps draft
    await setInputValue(input, '@charlie');
    await clickEl(submitBtn);
    expect(onAdd).toHaveBeenNthCalledWith(1, 'charlie');
    expect(input.value).toBe('@charlie');

    // Sync returning void clears draft
    await clickEl(submitBtn);
    expect(onAdd).toHaveBeenNthCalledWith(2, 'charlie');
    expect(input.value).toBe('');

    // Quick add button for existing handle is disabled; non-existing triggers lowercased onAdd
    const quickButtons = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent?.startsWith('+ @'),
    );
    expect(quickButtons).toHaveLength(2);
    expect(quickButtons[0]?.disabled).toBe(true);
    expect(quickButtons[1]?.disabled).toBe(false);
    await clickEl(quickButtons[1] ?? null);
    expect(onAdd).toHaveBeenNthCalledWith(3, 'carol');

    // Remove chip calls onRemove with handle and uses custom aria-label
    const removeBtn = container.querySelector('button[aria-label="取消屏蔽 @alice"]');
    expect(removeBtn).not.toBeNull();
    await clickEl(removeBtn);
    expect(onRemove).toHaveBeenCalledWith('alice');
  });

  it('preserves draft in AuthorsAndListsTab when whitelist mutation fails and clears duplicate Following Override without mutating', async () => {
    const settings = createMockSettings({
      filter: {
        unprotectedFollowingHandles: ['followed_noisy'],
      },
    });
    const onTrust = vi.fn().mockResolvedValueOnce({ ok: false, error: '网络异常' });
    const onUpdateSettings = vi.fn().mockResolvedValue({ ok: true });
    const onNotify = vi.fn();

    harness = await renderUi(
      <AuthorsAndListsTab
        settings={settings}
        repeatOffenders={[]}
        auditLog={[]}
        onStage={vi.fn().mockResolvedValue({ ok: true })}
        onTrust={onTrust}
        onUntrust={vi.fn().mockResolvedValue({ ok: true })}
        onLocalMute={vi.fn().mockResolvedValue({ ok: true })}
        onLocalUnmute={vi.fn().mockResolvedValue({ ok: true })}
        onUpdateSettings={onUpdateSettings}
        onNotify={onNotify}
      />,
    );

    const { container } = harness;
    const listsSubBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('白名单 & 屏蔽'),
    );
    await clickEl(listsSubBtn ?? null);

    // Failed whitelist add keeps user draft text and emits error toast
    const whitelistInput = container.querySelector(
      '[data-testid="input-whitelist-handle"]',
    ) as HTMLInputElement;
    await setInputValue(whitelistInput, '@retry_me');
    await clickEl(container.querySelector('[data-testid="btn-add-whitelist"]'));
    expect(onTrust).toHaveBeenCalledWith({ handle: 'retry_me' });
    expect(whitelistInput.value).toBe('@retry_me');
    expect(onNotify).toHaveBeenCalledWith('error', '网络异常');

    // Duplicate Following Override clears input without calling onUpdateSettings
    const overrideInput = container.querySelector(
      'input[placeholder="输入已关注但需过滤的 @handle"]',
    ) as HTMLInputElement;
    const overrideSubmit = overrideInput.form?.querySelector(
      'button[type="submit"]',
    ) as HTMLButtonElement;
    await setInputValue(overrideInput, '@Followed_Noisy');
    await clickEl(overrideSubmit);
    expect(overrideInput.value).toBe('');
    expect(onUpdateSettings).not.toHaveBeenCalled();
  });
});
