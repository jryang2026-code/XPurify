// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..', '..', '..');
const BUILD_SCRIPT = resolve(ROOT, 'scripts', 'build-extension.mjs');
const RUNTIME_BUNDLES = ['background.js', 'content-isolated.js', 'content-main.js'] as const;

function runBuild(args: string[] = [], envOverrides: Record<string, string | undefined> = {}): void {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.XP_DEBUG;
  delete env.XP_OUT_DIR;
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  execFileSync(process.execPath, [BUILD_SCRIPT, ...args], {
    cwd: ROOT,
    env,
    stdio: 'pipe',
  });
}

function collectMapFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const maps: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      maps.push(...collectMapFiles(fullPath));
    } else if (entry.name.endsWith('.map')) {
      maps.push(fullPath);
    }
  }
  return maps;
}

function getRuntimeBundleSizes(outDir: string): Record<(typeof RUNTIME_BUNDLES)[number], number> {
  return {
    'background.js': statSync(resolve(outDir, 'background.js')).size,
    'content-isolated.js': statSync(resolve(outDir, 'content-isolated.js')).size,
    'content-main.js': statSync(resolve(outDir, 'content-main.js')).size,
  };
}

describe('MV3 extension build script (scripts/build-extension.mjs)', () => {
  let tempRoot = '';
  let debugDir = '';
  let envDebugDir = '';
  let prodDir = '';
  let debugSizes: Record<(typeof RUNTIME_BUNDLES)[number], number> | null = null;

  beforeAll(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'xpurify-build-test-'));
    debugDir = resolve(tempRoot, 'dist-debug');
    envDebugDir = resolve(tempRoot, 'dist-env-debug');
    prodDir = resolve(tempRoot, 'dist-prod');
  });

  afterAll(() => {
    if (tempRoot) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it(
    'produces readable unminified bundles with .js.map files in --debug mode without touching repo dist/',
    () => {
      runBuild(['--debug', '--outdir', debugDir]);

      debugSizes = getRuntimeBundleSizes(debugDir);
      const totalBytes = Object.values(debugSizes).reduce((sum, n) => sum + n, 0);
      expect(totalBytes).toBeGreaterThan(250_000);

      for (const file of RUNTIME_BUNDLES) {
        const bundlePath = resolve(debugDir, file);
        const mapPath = resolve(debugDir, `${file}.map`);
        expect(existsSync(bundlePath)).toBe(true);
        expect(existsSync(mapPath)).toBe(true);

        const content = readFileSync(bundlePath, 'utf8');
        expect(content.split('\n').length).toBeGreaterThan(100);
        expect(content).toContain(`//# sourceMappingURL=${file}.map`);
      }
    },
    30_000,
  );

  it(
    'produces readable unminified bundles with .js.map files when XP_DEBUG=1 and XP_OUT_DIR are set',
    () => {
      runBuild([], { XP_DEBUG: '1', XP_OUT_DIR: envDebugDir });

      for (const file of RUNTIME_BUNDLES) {
        expect(existsSync(resolve(envDebugDir, `${file}.map`))).toBe(true);
      }
    },
    30_000,
  );

  it(
    'produces minified production bundles (>=25% smaller than debug) with zero .map files, single-file IIFEs, and zero .innerHTML',
    () => {
      if (!debugSizes) {
        runBuild(['--debug', '--outdir', debugDir]);
        debugSizes = getRuntimeBundleSizes(debugDir);
      }

      runBuild(['--outdir', prodDir]);

      const prodSizes = getRuntimeBundleSizes(prodDir);
      const debugTotalBytes = Object.values(debugSizes).reduce((sum, n) => sum + n, 0);
      const prodTotalBytes = Object.values(prodSizes).reduce((sum, n) => sum + n, 0);

      // Minified production runtime JS must be at least 25% smaller than debug & under a realistic ceiling
      expect(prodTotalBytes).toBeLessThan(debugTotalBytes * 0.75);
      expect(prodTotalBytes).toBeLessThan(350_000);
      for (const file of RUNTIME_BUNDLES) {
        expect(prodSizes[file]).toBeLessThan(debugSizes[file]);
      }

      expect(collectMapFiles(prodDir)).toEqual([]);

      // Verify single-file IIFE self-containment & Trusted Types (0 .innerHTML) for content scripts
      for (const file of ['content-main.js', 'content-isolated.js'] as const) {
        const src = readFileSync(resolve(prodDir, file), 'utf8');
        const trimmed = src.trim();
        expect(/^\s*(?:import|export)\s+/m.test(src)).toBe(false);
        expect(trimmed).toMatch(/^("use strict";\s*)?\(\(\)\s*=>\s*\{/);
        expect(trimmed).toMatch(/\}\)\(\);$/);
        expect(src).not.toContain('.innerHTML');
      }

      // Verify explicit DecisionApiError name is preserved and no node: imports exist in service worker
      const bgSrc = readFileSync(resolve(prodDir, 'background.js'), 'utf8');
      expect(bgSrc).toContain('DecisionApiError');
      expect(/\bnode:[a-z]/i.test(bgSrc)).toBe(false);
    },
    30_000,
  );
});
