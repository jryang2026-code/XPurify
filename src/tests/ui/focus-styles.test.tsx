import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FormInput,
  FormSelect,
  FormTextarea,
  ToggleSwitch,
} from '@ui/shared/components';
import { renderUi, type RenderedHarness } from './testUtils';

let harness: RenderedHarness | null = null;

afterEach(async () => {
  if (harness) {
    await harness.unmount();
    harness = null;
  }
});

describe('Centralized high-contrast focus styles', () => {
  it('defines two-color focus tokens, .xp-field, .xp-slider :focus-visible, and forced-colors rules in src/ui/shared.css without outline: none', () => {
    const sharedCss = readFileSync(resolve(process.cwd(), 'src/ui/shared.css'), 'utf-8');

    expect(sharedCss).toContain('--xp-focus-ring:');
    expect(sharedCss).toContain('--xp-focus-offset-color:');
    expect(sharedCss).toContain('.xp-focus-ring:focus-visible');
    expect(sharedCss).toContain('.xp-field:focus-visible');
    expect(sharedCss).toContain('input[type="range"].xp-slider:focus-visible');
    expect(sharedCss).toContain('input[type="range"].xp-slider:focus-visible::-webkit-slider-thumb');
    expect(sharedCss).toContain('@media (forced-colors: active)');
    expect(sharedCss).not.toMatch(/outline\s*:\s*none/);
  });

  it('defines theme-aware :focus-visible and forced-colors rules for in-feed controls in src/content/content.css', () => {
    const contentCss = readFileSync(resolve(process.cwd(), 'src/content/content.css'), 'utf-8');

    expect(contentCss).toContain('--xp-focus-ring:');
    expect(contentCss).toContain('--xp-focus-offset-color:');
    expect(contentCss).toContain('.xp-btn:focus-visible');
    expect(contentCss).toContain('.xp-fc-citation-link:focus-visible');
    expect(contentCss).toContain('.xp-fc-chip:focus-visible');
    expect(contentCss).toContain('@media (forced-colors: active)');
  });

  it('removes unguarded focus:outline-none across Options and SidePanel form components', () => {
    const files = [
      'src/ui/options/ApiModelSection.tsx',
      'src/ui/options/CustomRulesSection.tsx',
      'src/ui/options/MutedKeywordsSection.tsx',
      'src/ui/options/ScopeDisplaySection.tsx',
      'src/ui/options/DataMaintenanceSection.tsx',
      'src/ui/sidepanel/AuthorsAndListsTab.tsx',
      'src/ui/shared/HandleListEditor.tsx',
      'src/ui/shared/components.tsx',
    ];

    for (const relPath of files) {
      const source = readFileSync(resolve(process.cwd(), relPath), 'utf-8');
      expect(source, `${relPath} should not contain focus:outline-none`).not.toContain(
        'focus:outline-none',
      );
    }
  });

  it('renders shared form primitives and ToggleSwitch with centralized focus classes', async () => {
    harness = await renderUi(
      <div>
        <FormInput data-testid="test-input" className="w-full" />
        <FormSelect data-testid="test-select" className="w-full">
          <option value="a">A</option>
        </FormSelect>
        <FormTextarea data-testid="test-textarea" className="w-full" />
        <ToggleSwitch checked={true} onChange={() => {}} testId="test-toggle" label="Toggle" />
      </div>,
    );

    const { container } = harness;
    const input = container.querySelector('[data-testid="test-input"]');
    const select = container.querySelector('[data-testid="test-select"]');
    const textarea = container.querySelector('[data-testid="test-textarea"]');
    const toggle = container.querySelector('[data-testid="test-toggle"]');

    expect(input?.className).toContain('xp-field');
    expect(select?.className).toContain('xp-field');
    expect(textarea?.className).toContain('xp-field');
    expect(toggle?.className).toContain('xp-focus-ring');
    expect(toggle?.className).not.toContain('focus:outline-none');
  });
});
