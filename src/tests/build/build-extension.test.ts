// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..', '..', '..');
const DIST = resolve(ROOT, 'dist');
const BUILD_SCRIPT = resolve(ROOT, 'scripts', 'build-extension.mjs');
const RUNTIME_BUNDLES = ['background.js', 'content-isolated.js', 'content-main.js'] as const;

function runBuild(args: string[] = [], envOverrides: Record<string, string | undefined> = {}): void {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.XP_DEBUG;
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

function getRuntimeBundleSizes(): Record<(typeof RUNTIME_BUNDLES)[number], number> {
  return {
    'background.js': statSync(resolve(DIST, 'background.js')).size,
    'content-isolated.js': statSync(resolve(DIST, 'content-isolated.js')).size,
    'content-main.js': statSync(resolve(DIST, 'content-main.js')).size,
  };
}

describe('MV3 extension build script (scripts/build-extension.mjs)', () => {
  it(
    'produces readable unminified bundles with .js.map files in --debug mode',
    () => {
      runBuild(['--debug']);

      const sizes = getRuntimeBundleSizes();
      const totalBytes = Object.values(sizes).reduce((sum, n) => sum + n, 0);
      expect(totalBytes).toBeGreaterThan(250_000);

      for (const file of RUNTIME_BUNDLES) {
        const bundlePath = resolve(DIST, file);
        const mapPath = resolve(DIST, `${file}.map`);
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
    'produces readable unminified bundles with .js.map files when XP_DEBUG=1',
    () => {
      runBuild([], { XP_DEBUG: '1' });

      for (const file of RUNTIME_BUNDLES) {
        expect(existsSync(resolve(DIST, `${file}.map`))).toBe(true);
      }
    },
    30_000,
  );

  it(
    'produces minified production bundles under 200,000 bytes total with zero .map files',
    () => {
      runBuild();

      const sizes = getRuntimeBundleSizes();
      const totalBytes = Object.values(sizes).reduce((sum, n) => sum + n, 0);
      expect(totalBytes).toBeLessThan(200_000);

      expect(collectMapFiles(DIST)).toEqual([]);

      // Verify IIFE self-containment for content scripts
      for (const file of ['content-main.js', 'content-isolated.js'] as const) {
        const src = readFileSync(resolve(DIST, file), 'utf8');
        expect(/^\s*import\s+/m.test(src)).toBe(false);
      }

      // Verify explicit DecisionApiError name is preserved after minification
      const bgSrc = readFileSync(resolve(DIST, 'background.js'), 'utf8');
      expect(bgSrc).toContain('DecisionApiError');
    },
    30_000,
  );
});
