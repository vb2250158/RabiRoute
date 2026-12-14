/**
 * Per-platform login recipes for the shared browser login host.
 *
 * Each recipe only declares what the platform's own web login page exposes. The shared host owns
 * the browser, the session lifetime and the cookie hand-off, so adding a platform never adds a new
 * browser implementation.
 */

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Snapshot a data-URL QR image the platform rendered itself, without re-implementing its signing. */
async function readQrDataUrl(cdp) {
  const result = await cdp.send("Runtime.evaluate", {
    returnByValue: true, awaitPromise: false,
    expression: `(() => {
      const images = [...document.querySelectorAll('img')];
      const qr = images.find(image => /^data:image\\//.test(image.src) && image.naturalWidth >= 90);
      return qr ? qr.src : '';
    })()`
  });
  return typeof result?.result?.value === "string" ? result.result.value : "";
}

async function pageText(cdp) {
  const result = await cdp.send("Runtime.evaluate", {
    returnByValue: true, expression: "document.body ? document.body.innerText.slice(0, 4000) : ''"
  });
  return typeof result?.result?.value === "string" ? result.result.value : "";
}

async function loggedIn(cdp, spec) {
  // httpOnly session cookies are invisible to document.cookie, which is what this used to check:
  // a real sign-in would then never be detected. Ask CDP for the cookie jar instead.
  const result = await cdp.send("Network.getAllCookies");
  const cookies = Array.isArray(result?.cookies) ? result.cookies : [];
  const now = Date.now();
  const present = new Set();
  for (const cookie of cookies) {
    const host = String(cookie?.domain ?? "").replace(/^\./, "");
    if (host !== spec.cookieDomain && !host.endsWith("." + spec.cookieDomain)) continue;
    // A cookie with an expiry already in the past is not a session.
    if (typeof cookie.expires === "number" && cookie.expires > 0 && cookie.expires * 1000 <= now) continue;
    present.add(cookie.name);
  }
  return spec.requires.every(name => present.has(name));
}

async function goto(cdp, url) {
  await cdp.send("Page.navigate", { url });
  // Wait for the login surface to render; a slow first paint must not read an empty page.
  for (let attempt = 0; attempt < 60; attempt++) {
    const text = await pageText(cdp);
    if (text.trim().length > 0) return;
    await wait(250);
  }
}

/**
 * Recipes are declarative. `cookies` names the origin whose cookies the platform treats as the
 * credential, and `requires` lists the cookie names that must all be present.
 *
 * The visible (non-headless) window is required: both platforms gate their login surface behind
 * anti-automation checks that a headless context fails, and the user must be able to scan or type
 * into the page anyway.
 */
export const loginRecipes = Object.freeze({
  xiaohongshu: Object.freeze({
    label: "小红书",
    url: "https://www.xiaohongshu.com/explore",
    cookieDomain: "xiaohongshu.com",
    requires: ["web_session"],
    /** The explore page opens the login dialog itself: QR on one tab, phone code on the other. */
    methods: ["qr", "sms"],
    loginSelector: null,
    async read(cdp) {
      const dataUrl = await readQrDataUrl(cdp);
      const text = await pageText(cdp);
      return {
        state: dataUrl ? "waiting" : "starting",
        qrCodeDataUrl: dataUrl || undefined,
        scanned: /扫码成功|扫描成功|请在手机上确认/.test(text),
        hint: dataUrl ? "请用小红书 App 扫码登录。" : "正在打开小红书登录页…"
      };
    }
  }),
  douyin: Object.freeze({
    label: "抖音",
    url: "https://creator.douyin.com/",
    cookieDomain: "douyin.com",
    requires: ["sessionid"],
    /**
     * The consumer site hides its login dialog behind internal router state, while the creator
     * platform renders a dedicated sign-in card with QR, phone-code and password tabs.
     */
    methods: ["qr", "sms", "password"],
    loginSelector: null,
    async read(cdp) {
      const dataUrl = await readQrDataUrl(cdp);
      const text = await pageText(cdp);
      return {
        state: dataUrl ? "waiting" : "starting",
        qrCodeDataUrl: dataUrl || undefined,
        scanned: /扫码成功|扫描成功|请在手机上确认/.test(text),
        hint: dataUrl ? "请用抖音 App 扫码登录。" : "正在打开抖音登录页…"
      };
    }
  }),
  /**
   * X has no QR sign-in on the web flow: `x.com/i/flow/login` renders its own onboarding page
   * with phone, Google, Apple, or email/username + password — verified against the live page.
   * Rabi therefore opens the visible window and lets the user finish in it, then reads the
   * `auth_token` session cookie. Availability of a QR code is a platform fact, not a Rabi limit.
   */
  x: Object.freeze({
    label: "X",
    url: "https://x.com/i/flow/login",
    cookieDomain: "x.com",
    requires: ["auth_token"],
    methods: ["sms", "password"],
    qrSupported: false,
    loginSelector: null,
    async read(cdp) {
      const dataUrl = await readQrDataUrl(cdp);
      // No QR surface on this platform: the page itself is already waiting for the user.
      return {
        state: "waiting",
        qrCodeDataUrl: dataUrl || undefined,
        scanned: false,
        hint: dataUrl
          ? "请用 X App 扫码登录。"
          : "X 网页登录没有二维码：请在弹出的窗口里用手机号、邮箱或 Google/Apple 继续登录。"
      };
    }
  })
});

export function recipeFor(platform) {
  const recipe = loginRecipes[platform];
  if (!recipe) throw new Error("这个平台还没有配置浏览器登录。");
  return recipe;
}

export { goto, loggedIn, pageText, readQrDataUrl };
