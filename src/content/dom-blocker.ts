// ============================================================================
// XPurify Authentic DOM Blocker / Muter
// Executes native X UI menu clicks (`caret` / `userActions` -> `block` / `mute`
// -> `confirmationSheetConfirm`) so X's own frontend bundle signs every write
// request with authentic `x-client-transaction-id`, `ct0`, and telemetry.
// Detects already-applied states, missing/suspended accounts, rate-limit toasts,
// and Arkose/login/lock challenge walls.
// ============================================================================

import { normalizeHandle } from '@shared/storage';
import type { DomActionResponse } from '@shared/types';
import { extractTweetIdFromArticle } from './dom-extractor';

export interface ExecuteDomActionParams {
  action: 'block' | 'mute';
  handle: string;
  tweetId?: string;
  mode: 'visible_tweet' | 'profile_page';
}

export interface DomBlockerTiming {
  pollIntervalMs?: number;
  waitTimeoutMs?: number;
  settleDelayMs?: number;
  muteConfirmCheckMs?: number;
}

const DEFAULT_TIMING: Required<DomBlockerTiming> = {
  pollIntervalMs: 50,
  waitTimeoutMs: 3500,
  settleDelayMs: 220,
  muteConfirmCheckMs: 180,
};

const CHALLENGE_PATH_FRAGMENTS = [
  '/account/access',
  '/account/login_challenge',
  '/i/flow/login',
  '/i/flow/consent_flow',
];

const CHALLENGE_TEXT_RE =
  /verify your identity|account has been locked|suspicious activity|confirm you.?re human|验证你的身份|账号已被锁定|账号暂时受限|异常活动/i;

const RATE_LIMIT_TEXT_RE =
  /rate limit|limit exceeded|try again later|too many requests|超出限制|频率受限|操作过于频繁|请稍后再试/i;

const NOT_FOUND_TEXT_RE =
  /account doesn.t exist|this account doesn.t exist|account suspended|用户不存在|此账号不存在|账号已冻结|账号已被暂停/i;

const BLOCK_TEXT_RE = /^(?:block|屏蔽)\s+@?/i;
const UNBLOCK_TEXT_RE = /^(?:unblock|取消屏蔽|解除屏蔽)\s*@?/i;
const MUTE_TEXT_RE = /^(?:mute|隐藏|静音)\s+@?/i;
const UNMUTE_TEXT_RE = /^(?:unmute|取消隐藏|取消静音)\s*@?/i;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCondition<T>(
  check: () => T | null | undefined,
  timeoutMs: number,
  pollIntervalMs: number,
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const res = check();
    if (res !== null && res !== undefined) return res;
    if (Date.now() >= deadline) return null;
    await sleep(pollIntervalMs);
  }
}

function dispatchEscapeKey(doc: Document): void {
  try {
    const evt = new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    (doc.activeElement ?? doc.body ?? doc.documentElement)?.dispatchEvent(evt);
  } catch {
    // Ignore in constrained environments
  }
}

function simulateClick(el: HTMLElement): void {
  if (typeof el.click === 'function') {
    el.click();
  } else {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  }
}

export function detectChallengeOrRateLimit(
  doc: Document,
  loc: Pick<Location, 'pathname'>,
  method: DomActionResponse['method'],
): DomActionResponse | null {
  const pathname = (loc.pathname || '').toLowerCase();
  if (CHALLENGE_PATH_FRAGMENTS.some((frag) => pathname.includes(frag))) {
    return {
      ok: false,
      executed: false,
      method,
      challengeDetected: true,
      httpStatus: 403,
      error: 'challenge_detected',
    };
  }

  // Arkose / FunCaptcha / OCF challenge DOM nodes
  if (
    doc.querySelector(
      'iframe[src*="arkose"], iframe[src*="funcaptcha"], [data-testid="ocfEnterTextTextInput"]',
    )
  ) {
    return {
      ok: false,
      executed: false,
      method,
      challengeDetected: true,
      httpStatus: 403,
      error: 'challenge_detected',
    };
  }

  // Check rate-limit or challenge toasts/alerts
  const alerts = doc.querySelectorAll('[data-testid="toast"], [role="alert"]');
  for (const alert of alerts) {
    const txt = (alert.textContent ?? '').trim();
    if (!txt) continue;
    if (CHALLENGE_TEXT_RE.test(txt)) {
      return {
        ok: false,
        executed: false,
        method,
        challengeDetected: true,
        httpStatus: 403,
        error: 'challenge_detected',
      };
    }
    if (RATE_LIMIT_TEXT_RE.test(txt)) {
      return {
        ok: false,
        executed: false,
        method,
        httpStatus: 429,
        error: 'rate_limited',
      };
    }
  }

  // Check modal dialogs for lock/challenge walls
  const dialogs = doc.querySelectorAll('[role="dialog"]');
  for (const dialog of dialogs) {
    const txt = (dialog.textContent ?? '').trim();
    if (txt && CHALLENGE_TEXT_RE.test(txt)) {
      return {
        ok: false,
        executed: false,
        method,
        challengeDetected: true,
        httpStatus: 403,
        error: 'challenge_detected',
      };
    }
  }

  return null;
}

function isInsideAttachmentsOrQuote(node: Element, root: Element): boolean {
  const att = node.closest('[id$="-attachments"]');
  if (att && att !== root && root.contains(att)) return true;
  const qt = node.closest('[data-testid="quoteTweet"]');
  if (qt && qt !== root && root.contains(qt)) return true;
  return false;
}

function findMountedTweetContainer(
  doc: Document,
  handleLower: string,
  tweetId?: string,
): HTMLElement | null {
  const candidates: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();

  // Legacy tweets
  for (const article of doc.querySelectorAll<HTMLElement>('article[data-testid="tweet"]')) {
    seen.add(article);
    candidates.push(article);
  }

  // Live 2026 XDS top-level tweet containers (`div[role="article"]`)
  for (const divArt of doc.querySelectorAll<HTMLElement>('div[role="article"]')) {
    if (seen.has(divArt)) continue;
    if (divArt.parentElement?.closest('div[role="article"], [id$="-attachments"]')) continue;
    seen.add(divArt);
    candidates.push(divArt);
  }

  // Priority 1: exact tweetId match
  if (tweetId) {
    for (const el of candidates) {
      if (el.dataset.xpTweetId === tweetId) return el;
      const permalink = extractTweetIdFromArticle(el);
      if (permalink?.tweetId === tweetId) return el;
    }
  }

  // Priority 2: author handle match
  if (handleLower) {
    for (const el of candidates) {
      const permalink = extractTweetIdFromArticle(el);
      if (permalink && permalink.handle.toLowerCase() === handleLower) {
        return el;
      }
      const authorBlocks = el.querySelectorAll('[data-testid="User-Name"], [id$="-author"]');
      for (const block of authorBlocks) {
        if (isInsideAttachmentsOrQuote(block, el)) continue;
        const spans = block.querySelectorAll('span');
        for (const span of spans) {
          const txt = (span.textContent ?? '').trim().toLowerCase();
          if (txt === `@${handleLower}`) return el;
        }
        const links = block.querySelectorAll<HTMLAnchorElement>('a[href]');
        for (const link of links) {
          const href = (link.getAttribute('href') ?? '').toLowerCase();
          if (href === `/${handleLower}` || href === `/${handleLower}/`) return el;
        }
      }
    }
  }

  return null;
}

function findTweetMenuTrigger(container: HTMLElement): HTMLElement | null {
  const legacyCaret = container.querySelector<HTMLElement>('[data-testid="caret"]');
  if (legacyCaret && !isInsideAttachmentsOrQuote(legacyCaret, container)) {
    return legacyCaret;
  }
  const xdsTriggers = container.querySelectorAll<HTMLElement>(
    'button[data-slot="xds-menu-trigger"][aria-haspopup="menu"]',
  );
  for (const trigger of xdsTriggers) {
    if (isInsideAttachmentsOrQuote(trigger, container)) continue;
    return trigger;
  }
  return null;
}

function findProfileMenuTrigger(doc: Document): HTMLElement | null {
  const legacyBtn = doc.querySelector<HTMLElement>('[data-testid="userActions"]');
  if (legacyBtn) return legacyBtn;

  const mainTriggers = doc.querySelectorAll<HTMLElement>(
    'main button[data-slot="xds-menu-trigger"][aria-haspopup="menu"]',
  );
  for (const btn of mainTriggers) {
    if (btn.closest('div[role="article"], article[data-testid="tweet"]')) continue;
    return btn;
  }

  const fallbackTriggers = doc.querySelectorAll<HTMLElement>(
    'button[data-slot="xds-menu-trigger"][aria-haspopup="menu"]',
  );
  for (const btn of fallbackTriggers) {
    if (btn.closest('div[role="article"], article[data-testid="tweet"]')) continue;
    return btn;
  }
  return null;
}

function isMenuVisible(menu: HTMLElement, doc: Document): boolean {
  if (menu.hidden) return false;
  if (menu.getAttribute('aria-hidden') === 'true') return false;
  if (menu.getAttribute('data-state') === 'closed') return false;
  if (menu.style.display === 'none' || menu.style.visibility === 'hidden') return false;
  if (typeof getComputedStyle === 'function') {
    const cs = getComputedStyle(menu);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  }
  // In real browsers (where body has non-zero layout width), ignore collapsed 0x0 menus
  if (doc.body && typeof doc.body.getBoundingClientRect === 'function') {
    const bodyRect = doc.body.getBoundingClientRect();
    if (bodyRect.width > 0) {
      const rect = menu.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
    }
  }
  return true;
}

interface MenuSearchResult {
  kind: 'found' | 'already_applied';
  element?: HTMLElement;
}

function inspectMenuElement(menu: HTMLElement, action: 'block' | 'mute'): MenuSearchResult | null {
  if (action === 'block') {
    const directUnblock = menu.querySelector<HTMLElement>('[data-testid="unblock"]');
    if (directUnblock) return { kind: 'already_applied' };

    const directBlock = menu.querySelector<HTMLElement>('[data-testid="block"]');
    if (directBlock) return { kind: 'found', element: directBlock };
  } else {
    const directUnmute = menu.querySelector<HTMLElement>('[data-testid="unmute"]');
    if (directUnmute) return { kind: 'already_applied' };

    const directMute = menu.querySelector<HTMLElement>('[data-testid="mute"]');
    if (directMute) return { kind: 'found', element: directMute };
  }

  // Fallback: inspect [role="menuitem"] labels in English and Chinese
  const items = menu.querySelectorAll<HTMLElement>('[role="menuitem"]');
  for (const item of items) {
    const label = (item.textContent ?? '').trim();
    if (!label) continue;

    if (action === 'block') {
      if (UNBLOCK_TEXT_RE.test(label)) return { kind: 'already_applied' };
      if (BLOCK_TEXT_RE.test(label)) return { kind: 'found', element: item };
    } else {
      if (UNMUTE_TEXT_RE.test(label)) return { kind: 'already_applied' };
      if (MUTE_TEXT_RE.test(label)) return { kind: 'found', element: item };
    }
  }

  return null;
}

function findMenuActionItem(doc: Document, action: 'block' | 'mute'): MenuSearchResult | null {
  const orderedSelectors = [
    '[data-slot="xds-menu-content"][role="menu"]',
    '[data-testid="Dropdown"]',
    '[role="menu"]',
  ];
  const checked = new Set<HTMLElement>();

  for (const selector of orderedSelectors) {
    const menus = doc.querySelectorAll<HTMLElement>(selector);
    for (const menu of menus) {
      if (checked.has(menu)) continue;
      checked.add(menu);
      if (!isMenuVisible(menu, doc)) continue;
      const found = inspectMenuElement(menu, action);
      if (found) return found;
    }
  }

  return null;
}

function findConfirmButton(doc: Document, action: 'block' | 'mute'): HTMLElement | null {
  const direct = doc.querySelector<HTMLElement>('[data-testid="confirmationSheetConfirm"]');
  if (direct) return direct;

  // 2026 XDS dialog fallback (confirm button inside dialog/alertdialog)
  const dialogs = doc.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]');
  const confirmRe =
    action === 'block' ? /^(?:block|屏蔽|confirm|确认)$/i : /^(?:mute|隐藏|静音|confirm|确认)$/i;
  for (const dialog of dialogs) {
    const buttons = dialog.querySelectorAll<HTMLElement>('button');
    for (const btn of buttons) {
      const txt = (btn.textContent ?? '').trim();
      if (confirmRe.test(txt)) return btn;
    }
  }
  return null;
}

async function clickMenuAndConfirm(
  doc: Document,
  loc: Pick<Location, 'pathname'>,
  action: 'block' | 'mute',
  method: DomActionResponse['method'],
  timing: Required<DomBlockerTiming>,
): Promise<DomActionResponse> {
  // Wait for menu to render and expose target item
  const menuResult = await waitForCondition(
    () => findMenuActionItem(doc, action),
    timing.waitTimeoutMs,
    timing.pollIntervalMs,
  );

  if (!menuResult) {
    dispatchEscapeKey(doc);
    const guard = detectChallengeOrRateLimit(doc, loc, method);
    if (guard) return guard;
    return {
      ok: false,
      executed: false,
      method,
      error: 'ui_changed',
    };
  }

  if (menuResult.kind === 'already_applied') {
    dispatchEscapeKey(doc);
    return {
      ok: true,
      executed: false,
      alreadyApplied: true,
      method,
    };
  }

  simulateClick(menuResult.element!);

  if (action === 'block') {
    const confirmBtn = await waitForCondition(
      () => findConfirmButton(doc, 'block'),
      timing.waitTimeoutMs,
      timing.pollIntervalMs,
    );
    if (!confirmBtn) {
      dispatchEscapeKey(doc);
      const guard = detectChallengeOrRateLimit(doc, loc, method);
      if (guard) return guard;
      return {
        ok: false,
        executed: false,
        method,
        error: 'ui_changed',
      };
    }
    simulateClick(confirmBtn);
  } else {
    // Mute usually executes directly, but click confirm dialog if an X experiment shows one
    const maybeConfirm = await waitForCondition(
      () => findConfirmButton(doc, 'mute'),
      timing.muteConfirmCheckMs,
      timing.pollIntervalMs,
    );
    if (maybeConfirm) {
      simulateClick(maybeConfirm);
    }
  }

  await sleep(timing.settleDelayMs);

  // Post-action safety check for rate-limit toasts or lock modals
  const postGuard = detectChallengeOrRateLimit(doc, loc, method);
  if (postGuard) return postGuard;

  return {
    ok: true,
    executed: true,
    method,
  };
}

function detectProfileTerminalState(
  doc: Document,
  loc: Pick<Location, 'pathname'>,
  action: 'block' | 'mute',
  handleLower: string,
):
  | { kind: 'ready'; userActionsBtn: HTMLElement }
  | { kind: 'response'; response: DomActionResponse }
  | null {
  const guard = detectChallengeOrRateLimit(doc, loc, 'dom_helper_tab');
  if (guard) return { kind: 'response', response: guard };

  // Ensure helper tab actually navigated to the target profile before touching any buttons
  const pathname = (loc.pathname || '').toLowerCase();
  const targetPrefix = `/${handleLower}`;
  const isTargetProfile =
    handleLower.length > 0 &&
    (pathname === targetPrefix || pathname.startsWith(`${targetPrefix}/`));
  if (!isTargetProfile) {
    return null;
  }

  // Already blocked button on profile header
  if (action === 'block') {
    const unblockBtn = doc.querySelector<HTMLElement>('[data-testid$="-unblock"]');
    if (unblockBtn) {
      return {
        kind: 'response',
        response: {
          ok: true,
          executed: false,
          alreadyApplied: true,
          method: 'dom_helper_tab',
        },
      };
    }
  }

  // Non-existent or suspended profile empty state
  const emptyState = doc.querySelector<HTMLElement>('[data-testid="emptyState"]');
  if (emptyState && NOT_FOUND_TEXT_RE.test(emptyState.textContent ?? '')) {
    return {
      kind: 'response',
      response: {
        ok: false,
        executed: false,
        method: 'dom_helper_tab',
        httpStatus: 404,
        error: 'not_found',
      },
    };
  }

  const userActionsBtn = findProfileMenuTrigger(doc);
  if (userActionsBtn) {
    return { kind: 'ready', userActionsBtn };
  }

  return null;
}

/**
 * Executes a native X block or mute action via genuine DOM clicks.
 */
export async function executeDomAction(
  params: ExecuteDomActionParams,
  doc: Document = document,
  loc: Pick<Location, 'pathname'> = window.location,
  customTiming?: DomBlockerTiming,
): Promise<DomActionResponse> {
  const timing: Required<DomBlockerTiming> = {
    ...DEFAULT_TIMING,
    ...customTiming,
    waitTimeoutMs:
      customTiming?.waitTimeoutMs !== undefined
        ? customTiming.waitTimeoutMs
        : params.mode === 'profile_page'
          ? Math.max(DEFAULT_TIMING.waitTimeoutMs, 8000)
          : DEFAULT_TIMING.waitTimeoutMs,
  };
  const handleLower = normalizeHandle(params.handle);
  const method: DomActionResponse['method'] =
    params.mode === 'visible_tweet' ? 'dom_visible' : 'dom_helper_tab';

  const preGuard = detectChallengeOrRateLimit(doc, loc, method);
  if (preGuard) return preGuard;

  if (params.mode === 'visible_tweet') {
    const container = findMountedTweetContainer(doc, handleLower, params.tweetId);
    if (!container) {
      return {
        ok: false,
        executed: false,
        method: 'dom_visible',
        error: 'not_mounted',
      };
    }

    try {
      if (typeof container.scrollIntoView === 'function') {
        container.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
      }
    } catch {
      // Ignore scrollIntoView option errors in older engines/jsdom
    }

    const menuTrigger = findTweetMenuTrigger(container);
    if (!menuTrigger) {
      return {
        ok: false,
        executed: false,
        method: 'dom_visible',
        error: 'ui_changed',
      };
    }

    simulateClick(menuTrigger);
    return clickMenuAndConfirm(doc, loc, params.action, 'dom_visible', timing);
  }

  // Profile page helper-tab execution (`mode === 'profile_page'`)
  const profileState = await waitForCondition(
    () => detectProfileTerminalState(doc, loc, params.action, handleLower),
    timing.waitTimeoutMs,
    timing.pollIntervalMs,
  );

  if (!profileState) {
    const lateGuard = detectChallengeOrRateLimit(doc, loc, 'dom_helper_tab');
    if (lateGuard) return lateGuard;
    return {
      ok: false,
      executed: false,
      method: 'dom_helper_tab',
      error: 'ui_changed',
    };
  }

  if (profileState.kind === 'response') {
    return profileState.response;
  }

  simulateClick(profileState.userActionsBtn);
  return clickMenuAndConfirm(doc, loc, params.action, 'dom_helper_tab', timing);
}
