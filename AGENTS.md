# AGENTS.md — XPurify Local CI Parity & Workflow Guide

This file documents the exact commands and guardrails required for contributors and coding agents working in **XPurify** so local verification matches `.github/workflows/ci.yml`.

## Runtime Requirements

- **Node.js**: 22 (matches `.github/workflows/ci.yml`)
- **Package manager**: `npm`

## Local CI Parity Commands

Run the full CI command set in order before opening or updating a pull request:

```bash
npm ci
npm run check
npm run typecheck
npm test
npm run build
```

Each command maps directly to a step in `.github/workflows/ci.yml` (`verify` job):

1. `npm ci` — Install dependencies cleanly from `package-lock.json` (also registers the Husky git hooks via `prepare`).
2. `npm run check` — Run Biome in strict mode (`biome check .`) across TypeScript, React JSX, JSON, CSS, and ESM scripts. Exits non-zero on any lint, import-order, or formatting violation.
3. `npm run typecheck` — Run strict TypeScript typechecking (`tsc --noEmit`).
4. `npm test` — Run the full Vitest unit test suite (`vitest run`).
5. `npm run build` — Build the Chrome Manifest V3 extension bundle into `dist/` (`node scripts/build-extension.mjs`).

## Formatting & Linting Workflow

Biome (`biome.json`) is the single tool for linting, formatting, and import organization.

- Check everything (lint + format + import sorting, strict):

  ```bash
  npm run check
  ```
- Lint only:

  ```bash
  npm run lint
  ```
- Check formatting only:

  ```bash
  npm run format:check
  ```
- Format files in place:

  ```bash
  npm run format
  ```
- Apply safe lint, format, and import-sorting fixes in place:

  ```bash
  npx biome check --write .
  ```

## Pre-Commit Hook

Husky is configured in `.husky/pre-commit` to run:

```bash
npx --no-install biome check --staged --no-errors-on-unmatched
```

Commits containing staged files with Biome lint or formatting violations are rejected until fixed. If hooks are not active after cloning, run `npm run prepare`.

## Guardrails

- Do **not** weaken TypeScript strictness settings in `tsconfig.json` (`strict`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch`, `noUncheckedIndexedAccess`).
- Do **not** disable Biome lint rules or suppress errors to make CI pass; fix the underlying code instead.
- Do **not** commit generated build artifacts (`dist/` is excluded from git and Biome).
