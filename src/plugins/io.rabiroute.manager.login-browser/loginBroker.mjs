import { EventEmitter } from "node:events";
import { createBrowserLoginHost } from "./browserHost.mjs";
import { goto, loggedIn, recipeFor } from "./recipes.mjs";

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Idle timeout: a login attempt that nobody completes must not keep a browser alive. */
const idleTimeout = 3 * 60_000;
const maxLifetime = 10 * 60_000;
const tickInterval = 1_200;

/**
 * Rabi owns the whole lifecycle of a login browser: one session per attempt, automatic success
 * detection, automatic release on success, failure, cancellation, idle timeout or shutdown.
 *
 * Callers never touch the browser process; they only start, read, cancel and await the cookie
 * hand-off. That keeps "when to enable, when to release" in one place.
 *
 * Session state is one of:
 *   { state: "starting" | "waiting", qrCodeDataUrl?, scanned?, hint?, methods }
 *   { state: "ready", cookies, release: true }
 *   { state: "failed", message }
 *   { state: "cancelled" }
 */
export function createLoginBroker(options = {}) {
  const host = options.host ?? createBrowserLoginHost(options);
  const sessions = new Map();
  const timers = new Set();
  let closing = false;

  function schedule(fn, ms) {
    const timer = setTimeout(() => { timers.delete(timer); void fn(); }, ms);
    timers.add(timer);
    timer.unref?.();
    return timer;
  }

  function setState(session, next) {
    session.state = next;
    session.lastActivityAt = Date.now();
    session.updates.emit("changed");
  }

  async function finish(session, next) {
    if (session.finished) return;
    session.finished = true;
    setState(session, next);
    await host.release(session.id).catch(() => undefined);
    // Keep the terminal receipt readable for a short while so a late reader still sees the outcome.
    schedule(() => sessions.delete(session.id), 2 * 60_000);
  }

  async function cookiesFor(session, recipe) {
    // `Network.*` is a page command: ask the attached target session, not the browser connection.
    const result = await session.cdp.send("Network.getAllCookies");
    const all = Array.isArray(result?.cookies) ? result.cookies : [];
    const selected = all.filter(cookie => cookie.domain.replace(/^\./, "").endsWith(recipe.cookieDomain));
    const map = {};
    for (const cookie of selected) map[cookie.name] = cookie.value;
    return { map, complete: recipe.requires.every(name => typeof map[name] === "string" && map[name].length > 0) };
  }

  /** Poll the page until the platform's own login surface confirms a session. */
  async function watch(session, recipe) {
    const deadline = Date.now() + maxLifetime;
    while (!session.finished && !closing) {
      await wait(tickInterval);
      if (session.finished || closing) return;
      if (Date.now() > deadline) { await finish(session, { state: "failed", message: "登录超时，请重新开始。" }); return; }
      if (Date.now() - session.lastActivityAt > idleTimeout) {
        await finish(session, { state: "failed", message: "长时间没有完成登录，已自动关闭登录窗口。" });
        return;
      }
      let logged;
      try { logged = await loggedIn(session.cdp, recipe); }
      catch { await finish(session, { state: "failed", message: "登录窗口已关闭。" }); return; }
      if (!logged) {
        try {
          const view = await recipe.read(session.cdp);
          const changed = view.state !== session.state.state
            || view.scanned !== session.state.scanned
            || Boolean(view.qrCodeDataUrl) !== Boolean(session.state.qrCodeDataUrl);
          if (changed) setState(session, { ...view, methods: recipe.methods });
        } catch { /* a mid-navigation read is not a failure */ }
        continue;
      }
      // The page reports a session; only hand over cookies that the platform actually needs.
      const { map, complete } = await cookiesFor(session, recipe);
      if (!complete) { await wait(1500); continue; }
      // Persist at the moment login succeeds, not only when a caller later polls the state:
      // a session nobody happens to read must still leave a usable credential behind.
      const readyState = { state: "ready", cookies: map, release: true };
      try { options.onReady?.(session, readyState); } catch { /* a sink failure must not lose the login */ }
      await finish(session, readyState);
      return;
    }
  }

  return {
    async start(platform, id) {
      if (closing) throw new Error("登录服务正在关闭。");
      const existing = sessions.get(id);
      if (existing) return existing;
      const recipe = recipeFor(platform);
      const session = {
        id, platform, finished: false, startedAt: Date.now(), lastActivityAt: Date.now(),
        state: { state: "starting", methods: recipe.methods },
        updates: new EventEmitter().setMaxListeners(0)
      };
      sessions.set(id, session);
      try {
        const browserSession = await host.start(id, { url: recipe.url, headless: false });
        session.connection = browserSession.connection;
        session.cdp = browserSession.cdp;
        await goto(session.cdp, recipe.url);
        const view = await recipe.read(session.cdp);
        // A platform without a QR code (X) never yields a data URL: its page is already waiting
        // for the user, so `starting` would look like a hung spinner in every caller.
        setState(session, { ...view, state: "waiting", methods: recipe.methods });
        void watch(session, recipe);
      } catch (error) {
        await finish(session, { state: "failed",
          message: error instanceof Error && error.message ? error.message : "无法打开登录页面。" });
      }
      return session;
    },

    get(id) { return sessions.get(id); },

    async cancel(id) {
      const session = sessions.get(id);
      if (!session) return undefined;
      await finish(session, { state: "cancelled" });
      return session.state;
    },

    /** A compact view so a card can show what is currently open. */
    list() {
      return [...sessions.values()].map(session => ({
        id: session.id, platform: session.platform, state: session.state.state, startedAt: session.startedAt
      }));
    },

    async shutdown() {
      closing = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      await Promise.allSettled([...sessions.keys()].map(id => this.cancel(id)));
      await host.shutdown();
    },

    /** One browser lifespan for every browser-driven feature; the publisher uses the same host. */
    browserHost: host
  };
}
