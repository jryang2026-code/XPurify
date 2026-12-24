import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const DEFAULT_ROOT = resolve(__dirname, '..');

const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const TAG_RE = /^v(\d+\.\d+\.\d+)$/;

function readJson(filePath) {
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(`Failed to read ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Failed to parse JSON in ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function parseCliArgs(argv) {
  let rootDir = DEFAULT_ROOT;
  let tag;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      const next = argv[i + 1];
      if (!next) {
        throw new Error('Missing value for --root');
      }
      rootDir = resolve(next);
      i += 1;
    } else if (arg.startsWith('--root=')) {
      const value = arg.slice('--root='.length);
      if (!value) {
        throw new Error('Missing value for --root');
      }
      rootDir = resolve(value);
    } else if (arg === '--tag') {
      const next = argv[i + 1];
      if (!next) {
        throw new Error('Missing value for --tag');
      }
      tag = next;
      i += 1;
    } else if (arg.startsWith('--tag=')) {
      const value = arg.slice('--tag='.length);
      if (!value) {
        throw new Error('Missing value for --tag');
      }
      tag = value;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (tag === undefined) {
      tag = arg;
    } else {
      throw new Error(`Unexpected extra argument: ${arg}`);
    }
  }

  return { rootDir, tag };
}

export function checkVersionParity({ rootDir = DEFAULT_ROOT, tag } = {}) {
  const packageJsonPath = resolve(rootDir, 'package.json');
  const manifestJsonPath = resolve(rootDir, 'public', 'manifest.json');
  const packageLockPath = resolve(rootDir, 'package-lock.json');

  const pkg = readJson(packageJsonPath);
  const manifest = readJson(manifestJsonPath);

  const pkgVersion = typeof pkg.version === 'string' ? pkg.version.trim() : '';
  const manifestVersion = typeof manifest.version === 'string' ? manifest.version.trim() : '';

  const errors = [];

  if (!SEMVER_RE.test(pkgVersion)) {
    errors.push(`package.json version "${pkgVersion || '<missing>'}" is not a valid X.Y.Z SemVer version.`);
  }
  if (!SEMVER_RE.test(manifestVersion)) {
    errors.push(`public/manifest.json version "${manifestVersion || '<missing>'}" is not a valid X.Y.Z SemVer version.`);
  }

  let lockTopVersion = null;
  let lockRootPkgVersion = null;
  const hasLockfile = existsSync(packageLockPath);
  if (hasLockfile) {
    const lock = readJson(packageLockPath);
    lockTopVersion = typeof lock.version === 'string' ? lock.version.trim() : '';
    lockRootPkgVersion =
      typeof lock.packages?.['']?.version === 'string' ? lock.packages[''].version.trim() : '';

    if (!SEMVER_RE.test(lockTopVersion)) {
      errors.push(
        `package-lock.json top-level version "${lockTopVersion || '<missing>'}" is not a valid X.Y.Z SemVer version.`,
      );
    }
    if (!SEMVER_RE.test(lockRootPkgVersion)) {
      errors.push(
        `package-lock.json packages[""].version "${lockRootPkgVersion || '<missing>'}" is not a valid X.Y.Z SemVer version.`,
      );
    }
  }

  if (pkgVersion && manifestVersion && pkgVersion !== manifestVersion) {
    errors.push(
      `Version mismatch: package.json has "${pkgVersion}" but public/manifest.json has "${manifestVersion}".`,
    );
  }

  if (hasLockfile) {
    if (lockTopVersion && pkgVersion && lockTopVersion !== pkgVersion) {
      errors.push(
        `Version mismatch: package-lock.json version is "${lockTopVersion}" but package.json has "${pkgVersion}".`,
      );
    }
    if (lockRootPkgVersion && pkgVersion && lockRootPkgVersion !== pkgVersion) {
      errors.push(
        `Version mismatch: package-lock.json packages[""].version is "${lockRootPkgVersion}" but package.json has "${pkgVersion}".`,
      );
    }
  }

  let normalizedTag = null;
  if (tag !== undefined) {
    const trimmedTag = String(tag).trim();
    const match = trimmedTag.match(TAG_RE);
    if (!match) {
      errors.push(`Release tag "${trimmedTag || '<empty>'}" must match vX.Y.Z (for example, v0.4.2).`);
    } else {
      normalizedTag = trimmedTag;
      const tagVersion = match[1];
      if (pkgVersion && tagVersion !== pkgVersion) {
        errors.push(
          `Tag mismatch: release tag "${trimmedTag}" expects version "${tagVersion}", but package.json has "${pkgVersion}".`,
        );
      }
      if (manifestVersion && tagVersion !== manifestVersion) {
        errors.push(
          `Tag mismatch: release tag "${trimmedTag}" expects version "${tagVersion}", but public/manifest.json has "${manifestVersion}".`,
        );
      }
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      version: pkgVersion || manifestVersion || null,
      tag: normalizedTag,
      errors,
    };
  }

  return {
    ok: true,
    version: pkgVersion,
    tag: normalizedTag ?? `v${pkgVersion}`,
    errors: [],
  };
}

function main() {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[check-version-parity] ${err instanceof Error ? err.message : String(err)}`);
    console.error('Usage: node scripts/check-version-parity.mjs [vX.Y.Z] [--root <dir>]');
    process.exit(1);
  }

  let result;
  try {
    result = checkVersionParity(options);
  } catch (err) {
    console.error(`[check-version-parity] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  if (!result.ok) {
    console.error('[check-version-parity] Version parity check failed:');
    for (const error of result.errors) {
      console.error(`  - ${error}`);
    }
    process.exit(1);
  }

  const tagSummary = options.tag !== undefined ? ` and tag ${result.tag}` : '';
  console.log(
    `[check-version-parity] OK: version ${result.version} matches across package.json, package-lock.json, and public/manifest.json${tagSummary}.`,
  );
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main();
}
