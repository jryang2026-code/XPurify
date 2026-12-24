import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT_PATH = resolve(process.cwd(), 'scripts', 'check-version-parity.mjs');
const tempDirs: string[] = [];

function createFixture({
  pkgVersion,
  manifestVersion,
  lockTopVersion,
  lockRootPkgVersion,
  includeLockfile = true,
}: {
  pkgVersion: string;
  manifestVersion: string;
  lockTopVersion?: string;
  lockRootPkgVersion?: string;
  includeLockfile?: boolean;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'xpurify-version-parity-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'public'), { recursive: true });

  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'xpurify', version: pkgVersion }, null, 2),
    'utf8',
  );
  writeFileSync(
    join(dir, 'public', 'manifest.json'),
    JSON.stringify({ manifest_version: 3, name: 'XPurify', version: manifestVersion }, null, 2),
    'utf8',
  );

  if (includeLockfile) {
    writeFileSync(
      join(dir, 'package-lock.json'),
      JSON.stringify(
        {
          name: 'xpurify',
          version: lockTopVersion ?? pkgVersion,
          lockfileVersion: 3,
          packages: {
            '': {
              name: 'xpurify',
              version: lockRootPkgVersion ?? pkgVersion,
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );
  }

  return dir;
}

function runScript(args: string[]) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    encoding: 'utf8',
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('scripts/check-version-parity.mjs', () => {
  it('passes when package.json, package-lock.json, and public/manifest.json match', () => {
    const dir = createFixture({ pkgVersion: '0.4.2', manifestVersion: '0.4.2' });
    const result = runScript(['--root', dir]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('OK: version 0.4.2');
  });

  it('passes when an optional matching vX.Y.Z tag is provided', () => {
    const dir = createFixture({ pkgVersion: '0.4.3', manifestVersion: '0.4.3' });
    const result = runScript(['--root', dir, 'v0.4.3']);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('and tag v0.4.3');
  });

  it('fails with both versions reported when package.json and public/manifest.json differ', () => {
    const dir = createFixture({ pkgVersion: '0.1.0', manifestVersion: '0.4.2' });
    const result = runScript(['--root', dir]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('0.1.0');
    expect(result.stderr).toContain('0.4.2');
    expect(result.stderr).toContain('Version mismatch');
  });

  it('fails when package-lock.json version differs from package.json', () => {
    const dir = createFixture({
      pkgVersion: '0.4.2',
      manifestVersion: '0.4.2',
      lockTopVersion: '0.4.1',
      lockRootPkgVersion: '0.4.2',
    });
    const result = runScript(['--root', dir]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('package-lock.json');
    expect(result.stderr).toContain('0.4.1');
  });

  it('fails when the release tag differs from the repository version', () => {
    const dir = createFixture({ pkgVersion: '0.4.2', manifestVersion: '0.4.2' });
    const result = runScript(['--root', dir, 'v0.4.3']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Tag mismatch');
    expect(result.stderr).toContain('v0.4.3');
    expect(result.stderr).toContain('0.4.2');
  });

  it('fails when the release tag does not follow vX.Y.Z format', () => {
    const dir = createFixture({ pkgVersion: '0.4.2', manifestVersion: '0.4.2' });
    const result = runScript(['--root', dir, '0.4.2']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('must match vX.Y.Z');
  });

  it('passes against the current repository state', () => {
    const result = runScript([]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('OK: version');
  });
});
