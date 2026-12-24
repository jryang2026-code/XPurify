import { type DomBlockerTiming, executeDomAction } from '@content/dom-blocker';
import { beforeEach, describe, expect, it } from 'vitest';

const FAST_TIMING: DomBlockerTiming = {
  pollIntervalMs: 5,
  waitTimeoutMs: 80,
  settleDelayMs: 10,
  muteConfirmCheckMs: 15,
};

describe('dom-blocker authentic UI execution & safety checks', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('executes inline visible_tweet block via caret -> block -> confirmationSheetConfirm', async () => {
    let blockConfirmed = false;

    const article = document.createElement('article');
    article.setAttribute('data-testid', 'tweet');
    article.dataset.xpTweetId = '9001';
    article.innerHTML = `
      <div data-testid="User-Name"><span>@BotReplyGuy</span></div>
      <a href="/BotReplyGuy/status/9001"><time>1m</time></a>
      <button data-testid="caret">More</button>
    `;
    document.body.appendChild(article);

    const caret = article.querySelector<HTMLButtonElement>('[data-testid="caret"]')!;
    caret.addEventListener('click', () => {
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      menu.innerHTML = `<div role="menuitem" data-testid="block">Block @BotReplyGuy</div>`;
      document.body.appendChild(menu);

      menu.querySelector<HTMLElement>('[data-testid="block"]')!.addEventListener('click', () => {
        menu.remove();
        const modal = document.createElement('div');
        modal.setAttribute('role', 'dialog');
        modal.innerHTML = `<button data-testid="confirmationSheetConfirm">Block</button>`;
        document.body.appendChild(modal);

        modal
          .querySelector<HTMLElement>('[data-testid="confirmationSheetConfirm"]')!
          .addEventListener('click', () => {
            blockConfirmed = true;
            modal.remove();
          });
      });
    });

    const result = await executeDomAction(
      { action: 'block', handle: 'BotReplyGuy', tweetId: '9001', mode: 'visible_tweet' },
      document,
      { pathname: '/home' },
      FAST_TIMING,
    );

    expect(result).toEqual({
      ok: true,
      executed: true,
      method: 'dom_visible',
    });
    expect(blockConfirmed).toBe(true);
  });

  it('executes inline mute using Chinese menuitem fallback text', async () => {
    let muted = false;

    const article = document.createElement('article');
    article.setAttribute('data-testid', 'tweet');
    article.innerHTML = `
      <a href="/SpamAcc/status/9002"><time>2m</time></a>
      <button data-testid="caret">更多</button>
    `;
    document.body.appendChild(article);

    article
      .querySelector<HTMLButtonElement>('[data-testid="caret"]')!
      .addEventListener('click', () => {
        const menu = document.createElement('div');
        menu.setAttribute('role', 'menu');
        menu.innerHTML = `<div role="menuitem">隐藏 @SpamAcc</div>`;
        document.body.appendChild(menu);

        menu.querySelector<HTMLElement>('[role="menuitem"]')!.addEventListener('click', () => {
          muted = true;
          menu.remove();
        });
      });

    const result = await executeDomAction(
      { action: 'mute', handle: 'SpamAcc', tweetId: '9002', mode: 'visible_tweet' },
      document,
      { pathname: '/home' },
      FAST_TIMING,
    );

    expect(result).toEqual({
      ok: true,
      executed: true,
      method: 'dom_visible',
    });
    expect(muted).toBe(true);
  });

  it('returns not_mounted when target tweet is not currently in DOM', async () => {
    const result = await executeDomAction(
      { action: 'block', handle: 'OffscreenBot', tweetId: '999999', mode: 'visible_tweet' },
      document,
      { pathname: '/home' },
      FAST_TIMING,
    );

    expect(result).toEqual({
      ok: false,
      executed: false,
      method: 'dom_visible',
      error: 'not_mounted',
    });
  });

  it('executes profile_page helper-tab block and detects already-blocked or missing accounts', async () => {
    let profileBlockConfirmed = false;
    const actionsBtn = document.createElement('button');
    actionsBtn.setAttribute('data-testid', 'userActions');
    document.body.appendChild(actionsBtn);

    actionsBtn.addEventListener('click', () => {
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      menu.innerHTML = `<div role="menuitem" data-testid="block">Block @BotProfile</div>`;
      document.body.appendChild(menu);

      menu.querySelector<HTMLElement>('[data-testid="block"]')!.addEventListener('click', () => {
        menu.remove();
        const confirm = document.createElement('button');
        confirm.setAttribute('data-testid', 'confirmationSheetConfirm');
        confirm.addEventListener('click', () => {
          profileBlockConfirmed = true;
          confirm.remove();
        });
        document.body.appendChild(confirm);
      });
    });

    const okRes = await executeDomAction(
      { action: 'block', handle: 'BotProfile', mode: 'profile_page' },
      document,
      { pathname: '/BotProfile' },
      FAST_TIMING,
    );
    expect(okRes).toEqual({ ok: true, executed: true, method: 'dom_helper_tab' });
    expect(profileBlockConfirmed).toBe(true);

    // Already blocked profile
    document.body.innerHTML = `<button data-testid="12345-unblock">Blocked</button>`;
    const alreadyRes = await executeDomAction(
      { action: 'block', handle: 'BotProfile', mode: 'profile_page' },
      document,
      { pathname: '/BotProfile' },
      FAST_TIMING,
    );
    expect(alreadyRes).toEqual({
      ok: true,
      executed: false,
      alreadyApplied: true,
      method: 'dom_helper_tab',
    });

    // Suspended / non-existent account
    document.body.innerHTML = `<div data-testid="emptyState">This account doesn’t exist</div>`;
    const missingRes = await executeDomAction(
      { action: 'block', handle: 'GhostAcc', mode: 'profile_page' },
      document,
      { pathname: '/GhostAcc' },
      FAST_TIMING,
    );
    expect(missingRes).toEqual({
      ok: false,
      executed: false,
      method: 'dom_helper_tab',
      httpStatus: 404,
      error: 'not_found',
    });
  });

  it('detects Arkose challenge walls and post-action rate-limit toasts immediately', async () => {
    // 1. Challenge wall path
    const challengePathRes = await executeDomAction(
      { action: 'block', handle: 'Bot1', mode: 'profile_page' },
      document,
      { pathname: '/account/access' },
      FAST_TIMING,
    );
    expect(challengePathRes).toMatchObject({
      ok: false,
      executed: false,
      challengeDetected: true,
      httpStatus: 403,
      error: 'challenge_detected',
    });

    // 2. Arkose iframe
    document.body.innerHTML = `<iframe src="https://client-api.arkoselabs.com/fc/challenge"></iframe>`;
    const arkoseRes = await executeDomAction(
      { action: 'block', handle: 'Bot1', mode: 'profile_page' },
      document,
      { pathname: '/Bot1' },
      FAST_TIMING,
    );
    expect(arkoseRes).toMatchObject({
      ok: false,
      challengeDetected: true,
      error: 'challenge_detected',
    });

    // 3. Post-click rate-limit toast
    document.body.innerHTML = `
      <article data-testid="tweet" data-xp-tweet-id="777">
        <a href="/RateBot/status/777"><time>1m</time></a>
        <button data-testid="caret">More</button>
      </article>
    `;
    document
      .querySelector<HTMLButtonElement>('[data-testid="caret"]')!
      .addEventListener('click', () => {
        const menu = document.createElement('div');
        menu.setAttribute('role', 'menu');
        menu.innerHTML = `<div role="menuitem" data-testid="mute">Mute @RateBot</div>`;
        document.body.appendChild(menu);

        menu.querySelector<HTMLElement>('[data-testid="mute"]')!.addEventListener('click', () => {
          menu.remove();
          const toast = document.createElement('div');
          toast.setAttribute('data-testid', 'toast');
          toast.textContent = 'Rate limit exceeded. Please try again later.';
          document.body.appendChild(toast);
        });
      });

    const rateRes = await executeDomAction(
      { action: 'mute', handle: 'RateBot', tweetId: '777', mode: 'visible_tweet' },
      document,
      { pathname: '/home' },
      FAST_TIMING,
    );
    expect(rateRes).toMatchObject({
      ok: false,
      executed: false,
      httpStatus: 429,
      error: 'rate_limited',
    });
  });

  it('waits on reused profile helper tab until pathname matches handleLower before touching buttons', async () => {
    let oldUserClicked = false;
    let targetUserConfirmed = false;

    // Helper tab initially still shows the PREVIOUS user's profile (/OldUser)
    const oldBtn = document.createElement('button');
    oldBtn.setAttribute('data-testid', 'userActions');
    oldBtn.addEventListener('click', () => {
      oldUserClicked = true;
    });
    document.body.appendChild(oldBtn);

    const mutableLoc = { pathname: '/OldUser' };

    // Simulate Chrome tab finishing navigation to /TargetBot after 30ms
    setTimeout(() => {
      mutableLoc.pathname = '/TargetBot';
      document.body.innerHTML = '';
      const targetBtn = document.createElement('button');
      targetBtn.setAttribute('data-testid', 'userActions');
      targetBtn.addEventListener('click', () => {
        const menu = document.createElement('div');
        menu.setAttribute('role', 'menu');
        menu.innerHTML = `<div role="menuitem" data-testid="block">Block @TargetBot</div>`;
        document.body.appendChild(menu);

        menu.querySelector<HTMLElement>('[data-testid="block"]')!.addEventListener('click', () => {
          menu.remove();
          const confirm = document.createElement('button');
          confirm.setAttribute('data-testid', 'confirmationSheetConfirm');
          confirm.addEventListener('click', () => {
            targetUserConfirmed = true;
            confirm.remove();
          });
          document.body.appendChild(confirm);
        });
      });
      document.body.appendChild(targetBtn);
    }, 30);

    const res = await executeDomAction(
      { action: 'block', handle: 'TargetBot', mode: 'profile_page' },
      document,
      mutableLoc,
      { pollIntervalMs: 5, waitTimeoutMs: 250, settleDelayMs: 10, muteConfirmCheckMs: 15 },
    );

    expect(oldUserClicked).toBe(false);
    expect(targetUserConfirmed).toBe(true);
    expect(res).toEqual({ ok: true, executed: true, method: 'dom_helper_tab' });
  });

  it('executes block & mute on live 2026 XDS DOM (xds-menu-trigger + xds-menu-content, ignoring hidden menus)', async () => {
    let xdsBlockConfirmed = false;

    // Hidden unrelated menu from another extension must be ignored
    const hiddenMenu = document.createElement('div');
    hiddenMenu.setAttribute('role', 'menu');
    hiddenMenu.setAttribute('aria-hidden', 'true');
    hiddenMenu.innerHTML = `<div role="menuitem">Unblock @XdsBot</div>`;
    document.body.appendChild(hiddenMenu);

    const cell = document.createElement('div');
    cell.setAttribute('role', 'article');
    cell.dataset.xpTweetId = '2026888';
    cell.innerHTML = `
      <a href="/XdsBot/status/2026888"></a>
      <article role="none">
        <div id="x1-author"><a href="/XdsBot">XDS Bot</a><span>@XdsBot</span></div>
        <button data-slot="xds-menu-trigger" aria-haspopup="menu">More</button>
      </article>
    `;
    document.body.appendChild(cell);

    cell
      .querySelector<HTMLButtonElement>('button[data-slot="xds-menu-trigger"]')!
      .addEventListener('click', () => {
        const menu = document.createElement('div');
        menu.setAttribute('data-slot', 'xds-menu-content');
        menu.setAttribute('role', 'menu');
        menu.innerHTML = `<div role="menuitem">屏蔽 @XdsBot</div>`;
        document.body.appendChild(menu);

        menu.querySelector<HTMLElement>('[role="menuitem"]')!.addEventListener('click', () => {
          menu.remove();
          const dialog = document.createElement('div');
          dialog.setAttribute('role', 'dialog');
          dialog.innerHTML = `<button type="button">屏蔽</button>`;
          document.body.appendChild(dialog);
          dialog.querySelector<HTMLButtonElement>('button')!.addEventListener('click', () => {
            xdsBlockConfirmed = true;
            dialog.remove();
          });
        });
      });

    const inlineRes = await executeDomAction(
      { action: 'block', handle: 'XdsBot', tweetId: '2026888', mode: 'visible_tweet' },
      document,
      { pathname: '/home' },
      FAST_TIMING,
    );
    expect(inlineRes).toEqual({ ok: true, executed: true, method: 'dom_visible' });
    expect(xdsBlockConfirmed).toBe(true);

    // Also test 2026 XDS profile_page menu trigger inside <main> (skipping tweet triggers)
    let profileMuted = false;
    document.body.innerHTML = `
      <main>
        <div class="profile-header">
          <button id="profile-more" data-slot="xds-menu-trigger" aria-haspopup="menu">Profile More</button>
        </div>
        <div role="article">
          <button id="tweet-more" data-slot="xds-menu-trigger" aria-haspopup="menu">Tweet More</button>
        </div>
      </main>
    `;
    document.getElementById('profile-more')!.addEventListener('click', () => {
      const menu = document.createElement('div');
      menu.setAttribute('data-slot', 'xds-menu-content');
      menu.setAttribute('role', 'menu');
      menu.innerHTML = `<div role="menuitem">Mute @XdsProfile</div>`;
      document.body.appendChild(menu);
      menu.querySelector<HTMLElement>('[role="menuitem"]')!.addEventListener('click', () => {
        profileMuted = true;
        menu.remove();
      });
    });

    const profileRes = await executeDomAction(
      { action: 'mute', handle: 'XdsProfile', mode: 'profile_page' },
      document,
      { pathname: '/XdsProfile' },
      FAST_TIMING,
    );
    expect(profileRes).toEqual({ ok: true, executed: true, method: 'dom_helper_tab' });
    expect(profileMuted).toBe(true);
  });
});
