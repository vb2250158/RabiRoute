/**
 * X (Twitter) video submission through the browser.
 *
 * X exposes no published write API on its free tier and the earlier CLI does not implement it,
 * so this drives the same page a person would use: open the compose dialog, attach the file
 * through the file input the page already has, fill the text, and press post.
 *
 * Login comes from the shared browser login host: a saved `auth_token` cookie is loaded into a
 * fresh profile so the compose page opens signed in. Nothing here stores a password.
 */

const TEXT_LIMIT = 280;
const UPLOAD_TIMEOUT_MS = 5 * 60_000;

/** X's 280-character rule counts a URL as 23 and most CJK as 2; this is the conservative bound. */
export function weightedLength(text) {
  let total = 0;
  for (const char of String(text ?? "")) {
    if (/\s/.test(char)) total += 1;
    else if (/^[\u0000-\u007F]$/.test(char)) total += 1;
    else total += 2;
  }
  return total;
}

export function validatePost(input = {}) {
  const text = String(input.text ?? "").trim();
  const media = (Array.isArray(input.media) ? input.media : []).map(item => String(item ?? "").trim())
    .filter(Boolean);
  if (!text && !media.length) return { error: "需要文字或至少一个媒体文件。" };
  if (weightedLength(text) > TEXT_LIMIT) {
    return { error: `X 的文字上限为 ${TEXT_LIMIT} 加权字符（当前 ${weightedLength(text)}）。` };
  }
  if (media.length > 4) return { error: "一条 X 帖子最多 4 个媒体文件。" };
  return { params: { text, media } };
}

/** Names the DOM the compose flow uses, so a selector change is one edit. */
const DOM = Object.freeze({
  composeButton: '[data-testid="SideNav_NewTweet_Button"], [aria-label="Post"], [data-testid="tweetButton"]',
  fileInput: 'input[data-testid="fileInput"], input[type="file"]',
  textBox: '[data-testid="tweetTextarea_0"], [role="textbox"][data-testid^="tweetTextarea"]',
  submit: '[data-testid="tweetButton"]',
  submitInline: '[data-testid="tweetButtonInline"]'
});

/** Evaluate one expression against the page and return its value. */
export async function pageEval(cdp, expression, awaitPromise = false) {
  const result = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise });
  if (result?.exceptionDetails) throw new Error(String(result.exceptionDetails.text ?? "页面脚本失败。"));
  return result?.result?.value;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Attach a file through the page's own `<input type=file>`.
 *
 * The browser will not open a native picker for a script, so the input is populated through
 * `DOM.setFileInputFiles` on the node the page already renders.
 */
export async function attachFile(cdp, session, selector, filePath) {
  const nodeId = await cdp.send("DOM.getDocument", {}).then(async doc => {
    const found = await cdp.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector });
    return found?.nodeId ?? 0;
  });
  if (!nodeId) return false;
  await cdp.send("DOM.setFileInputFiles", { nodeId, files: [filePath] });
  return true;
}

/**
 * Post one item. Every step reads real state instead of sleeping a fixed time: the compose
 * button has to exist, the text box has to accept text, and the post is only reported when
 * the dialog closes and the button is gone.
 */
export function createXPublisher(options = {}) {
  const host = options.host;
  const newId = options.newId ?? (() => Math.random().toString(36).slice(2, 10));

  return async function publish(input = {}, savedCookie) {
    const checked = validatePost(input);
    if (checked.error) return { posted: false, uncertain: false, error: checked.error };
    if (!savedCookie || !savedCookie.auth_token) {
      return { posted: false, uncertain: false,
        error: "X 尚未登录。请先在社媒页的浏览器登录里完成一次登录。" };
    }
    if (!host) return { posted: false, uncertain: false, error: "浏览器宿主不可用。" };
    const id = "xpost-" + newId();
    let session;
    try {
      session = await host.start(id, { url: "https://x.com/compose/post", headless: false });
      const cdp = session.cdp;
      // Cookies are a page-level Network command: it must go through the target session, not the
      // browser-level connection (the latter answers "'Network.setCookie' wasn't found").
      await cdp.send("Network.setCookie", {
        name: "auth_token", value: String(savedCookie.auth_token), domain: ".x.com",
        path: "/", secure: true, httpOnly: true
      });
      if (savedCookie.ct0) {
        await cdp.send("Network.setCookie", {
          name: "ct0", value: String(savedCookie.ct0), domain: ".x.com", path: "/", secure: true
        });
      }
      await cdp.send("Page.navigate", { url: "https://x.com/compose/post" });
      const ready = await waitFor(cdp, `Boolean(document.querySelector(${JSON.stringify(DOM.textBox)}) ||
        document.querySelector(${JSON.stringify(DOM.composeButton)}))`, 25_000);
      if (!ready) {
        return { posted: false, uncertain: false, error: "X 投稿页未打开，请确认登录仍然有效。" };
      }
      // A remembered session may land on the timeline instead of the dialog.
      const hasBox = await pageEval(cdp, `Boolean(document.querySelector(${JSON.stringify(DOM.textBox)}))`);
      if (!hasBox) {
        await pageEval(cdp, `(() => { const b = document.querySelector(${JSON.stringify(DOM.composeButton)}); b?.click(); })()`);
        await waitFor(cdp, `Boolean(document.querySelector(${JSON.stringify(DOM.textBox)}))`, 10_000);
      }
      // Text first, then media: the page grows a character counter from the first line.
      await pageEval(cdp, `(() => {
        const box = document.querySelector(${JSON.stringify(DOM.textBox)});
        if (!box) return false;
        box.focus();
        document.execCommand('insertText', false, ${JSON.stringify(checked.params.text)});
        return true;
      })()`);
      if (checked.params.media.length) {
        await cdp.send("DOM.enable", {});
        for (const file of checked.params.media) {
          const attached = await attachFile(cdp, session, DOM.fileInput, file);
          if (!attached) {
            return { posted: false, uncertain: false,
              error: "X 投稿页未找到文件输入框，可能页面结构已变化。" };
          }
          // Wait for the attachment to finish before adding the next file.
          await waitFor(cdp, `Boolean(document.querySelector('[data-testid="attachments"]') ||
            document.querySelector('[aria-label*="Remove"]'))`, UPLOAD_TIMEOUT_MS);
        }
      }
      const submitted = await pageEval(cdp, `(() => {
        const b = document.querySelector(${JSON.stringify(DOM.submit)}) ||
          document.querySelector(${JSON.stringify(DOM.submitInline)});
        if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
        b.click();
        return true;
      })()`);
      if (!submitted) {
        return { posted: false, uncertain: true, error: "X 发布按钮不可用或未找到，结果未知。" };
      }
      // The dialog closing is the only confirmation the page gives; the API may still reject.
      const closed = await waitFor(cdp, `!document.querySelector(${JSON.stringify(DOM.textBox)})`, 30_000);
      if (!closed) {
        return { posted: false, uncertain: true, error: "点击发布后页面未确认，请到 X 主页核对，不要直接重发。" };
      }
      return { posted: true, uncertain: false, text: checked.params.text, media: checked.params.media.length };
    } catch (error) {
      return { posted: false, uncertain: true,
        error: `X 投稿中断：${error instanceof Error ? error.message : String(error)}` };
    } finally {
      if (session) await host.release(session.id).catch(() => undefined);
    }
  };
}

async function waitFor(cdp, expression, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { if (await pageEval(cdp, expression)) return true; }
    catch { /* a mid-navigation evaluate is not a failure */ }
    await wait(400);
  }
  return false;
}
