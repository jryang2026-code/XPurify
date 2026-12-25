import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { build as viteBuild } from 'vite';
import { generateAllIcons } from './generate-icons.mjs';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(__dirname, '..');
const DEFAULT_DIST = resolve(ROOT, 'dist');
const PUBLIC_DIR = resolve(ROOT, 'public');
const ICONS_DIR = resolve(PUBLIC_DIR, 'icons');

function resolveOutDir(argv = process.argv, env = process.env) {
  let rawOutDir;
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--outdir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing directory value for --outdir');
      }
      rawOutDir = next;
      i++;
    } else if (arg.startsWith('--outdir=')) {
      const val = arg.slice('--outdir='.length).trim();
      if (!val) {
        throw new Error('Missing directory value for --outdir=');
      }
      rawOutDir = val;
    }
  }

  if (!rawOutDir && typeof env.XP_OUT_DIR === 'string' && env.XP_OUT_DIR.trim()) {
    rawOutDir = env.XP_OUT_DIR.trim();
  }

  const outDir = rawOutDir ? resolve(rawOutDir) : DEFAULT_DIST;
  if (outDir === ROOT) {
    throw new Error(`Refusing to use repository root as build output directory: ${outDir}`);
  }
  return outDir;
}

const SHARED_ALIAS = {
  '@shared': resolve(ROOT, 'src/shared'),
  '@background': resolve(ROOT, 'src/background'),
  '@content': resolve(ROOT, 'src/content'),
  '@ui': resolve(ROOT, 'src/ui'),
};

function aliasPlugin() {
  const prefixes = Object.entries(SHARED_ALIAS);
  return {
    name: 'xpurify-path-alias',
    setup(build) {
      for (const [alias, targetDir] of prefixes) {
        const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`^${escaped}(?:/(.*))?$`);
        build.onResolve({ filter: re }, async (args) => {
          const match = args.path.match(re);
          const subpath = match?.[1] ?? '';
          const base = subpath ? resolve(targetDir, subpath) : targetDir;
          const candidates = [
            base,
            `${base}.ts`,
            `${base}.tsx`,
            `${base}.js`,
            resolve(base, 'index.ts'),
            resolve(base, 'index.tsx'),
          ];
          for (const candidate of candidates) {
            if (existsSync(candidate) && statSync(candidate).isFile()) {
              return { path: candidate };
            }
          }
          return { path: base };
        });
      }
    },
  };
}

function ensureIcons() {
  const required = [16, 32, 48, 128].map((s) => resolve(ICONS_DIR, `icon${s}.png`));
  if (required.some((p) => !existsSync(p))) {
    generateAllIcons(ICONS_DIR);
  }
}

function flattenUiHtmlFiles(outDir) {
  const pages = ['popup', 'sidepanel', 'options'];
  for (const page of pages) {
    const nestedPath = resolve(outDir, 'src', 'ui', page, 'index.html');
    const flatPath = resolve(outDir, `${page}.html`);
    if (!existsSync(nestedPath)) {
      throw new Error(`Expected Vite HTML output missing: ${nestedPath}`);
    }
    let html = readFileSync(nestedPath, 'utf8');
    // Normalize relative asset links from <outDir>/src/ui/<page>/index.html to <outDir>/<page>.html
    html = html.replace(/(["'])(?:\.\.\/)+assets\//g, '$1./assets/');
    html = html.replace(/(["'])\/assets\//g, '$1./assets/');
    writeFileSync(flatPath, html, 'utf8');
  }
  rmSync(resolve(outDir, 'src'), { recursive: true, force: true });
}

async function bundleScript({ entryPoint, outfile, format, isDebug }) {
  await esbuild.build({
    entryPoints: [entryPoint],
    outfile,
    bundle: true,
    splitting: false,
    format,
    platform: 'browser',
    target: ['chrome120'],
    charset: 'utf8',
    minify: !isDebug,
    sourcemap: isDebug,
    legalComments: 'none',
    plugins: [aliasPlugin()],
    define: {
      'process.env.NODE_ENV': JSON.stringify(isDebug ? 'development' : 'production'),
    },
  });
}

function copyStaticAssets(outDir) {
  copyFileSync(resolve(PUBLIC_DIR, 'manifest.json'), resolve(outDir, 'manifest.json'));
  copyFileSync(resolve(ROOT, 'src', 'content', 'content.css'), resolve(outDir, 'content.css'));

  const distIcons = resolve(outDir, 'icons');
  mkdirSync(distIcons, { recursive: true });
  for (const size of [16, 32, 48, 128]) {
    copyFileSync(
      resolve(ICONS_DIR, `icon${size}.png`),
      resolve(distIcons, `icon${size}.png`),
    );
  }
}

function verifyArtifacts(outDir) {
  const requiredFiles = [
    'manifest.json',
    'content-main.js',
    'content-isolated.js',
    'content.css',
    'background.js',
    'popup.html',
    'sidepanel.html',
    'options.html',
    'icons/icon16.png',
    'icons/icon32.png',
    'icons/icon48.png',
    'icons/icon128.png',
  ];

  const missing = requiredFiles.filter((rel) => !existsSync(resolve(outDir, rel)));
  if (missing.length > 0) {
    throw new Error(`MV3 build verification failed; missing files: ${missing.join(', ')}`);
  }

  // Verify MAIN and ISOLATED content scripts contain zero static import statements (must be self-contained IIFE)
  for (const file of ['content-main.js', 'content-isolated.js']) {
    const src = readFileSync(resolve(outDir, file), 'utf8');
    if (/^\s*import\s+/m.test(src)) {
      throw new Error(`Content script ${file} contains top-level ES import; must be self-contained IIFE.`);
    }
  }

  const displayDir = relative(ROOT, outDir) || outDir;
  console.log(`\n[XPurify Build] Verified MV3 ${displayDir}/ artifacts:`);
  for (const rel of requiredFiles) {
    const bytes = statSync(resolve(outDir, rel)).size;
    console.log(`  - ${displayDir}/${rel} (${bytes} bytes)`);
  }
}

async function main() {
  const isDebug = process.argv.includes('--debug') || process.env.XP_DEBUG === '1';
  const outDir = resolveOutDir(process.argv, process.env);
  const displayDir = relative(ROOT, outDir) || outDir;

  console.log(`[XPurify Build] Mode: ${isDebug ? 'debug (unminified + sourcemaps)' : 'production (minified)'}`);
  console.log(`[XPurify Build] Cleaning ${displayDir}/...`);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  console.log('[XPurify Build] Ensuring PNG icons...');
  ensureIcons();

  console.log('[XPurify Build] Building React UI pages with Vite...');
  await viteBuild({
    configFile: resolve(ROOT, 'vite.config.ts'),
    logLevel: 'info',
    build: {
      outDir,
    },
  });
  flattenUiHtmlFiles(outDir);

  console.log('[XPurify Build] Bundling MV3 scripts with esbuild...');
  await Promise.all([
    bundleScript({
      entryPoint: resolve(ROOT, 'src', 'content', 'main-hook.ts'),
      outfile: resolve(outDir, 'content-main.js'),
      format: 'iife',
      isDebug,
    }),
    bundleScript({
      entryPoint: resolve(ROOT, 'src', 'content', 'isolated.ts'),
      outfile: resolve(outDir, 'content-isolated.js'),
      format: 'iife',
      isDebug,
    }),
    bundleScript({
      entryPoint: resolve(ROOT, 'src', 'background', 'index.ts'),
      outfile: resolve(outDir, 'background.js'),
      format: 'esm',
      isDebug,
    }),
  ]);

  console.log('[XPurify Build] Copying manifest, CSS, and icons...');
  copyStaticAssets(outDir);
  verifyArtifacts(outDir);
  console.log('[XPurify Build] Done!');
}

main().catch((err) => {
  console.error('[XPurify Build] Failed:', err);
  process.exit(1);
});
