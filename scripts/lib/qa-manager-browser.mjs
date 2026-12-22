import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { chromium } from "playwright";
import { draftFixture, exerciseDraft } from "./qa-manager-draft.mjs";
import { readDraft, scenarios, unexpectedApiFailure } from "./qa-manager-scenarios.mjs";

const sample = {
  id: "weather", title: "天气预报", summary: "整理当天的气温和降水情况。", status: "active",
  updatedAt: "2026-01-02T12:00:00.000Z", keywords: ["天气"]
};

async function nodes(page, state, capture, ready) {
  await page.locator(".lan-agents-page").first().waitFor();
  const toolbar = page.locator('main.shell-main button[aria-label="刷新状态"]:visible').first();
  await ready(toolbar);
  const success = page.getByText("节点和执行实例已刷新", { exact: true }).first();
  const warning = page.getByText("部分状态未能刷新，请重试。", { exact: true }).first();
  // A deferred HTTP response makes the ordering deterministic even on a slow worker.
  state.phase = "delayed";
  await Promise.all([page.waitForRequest(request => new URL(request.url()).pathname === state.endpoint), toolbar.click()]);
  try {
    assert.equal(await success.isVisible(), false, "Refresh succeeded before the response");
    assert.equal(await warning.isVisible(), false, "Refresh completed before the response");
    await capture("01-loading");
  } finally {
    state.release.resolve();
  }
  await warning.waitFor();
  assert.equal(await success.isVisible(), false, "Failed refresh was reported as successful");
  await capture("02-failure");
  await warning.waitFor({ state: "hidden" });
  state.phase = "directory";
  await toolbar.click();
  const hostWarning = page.getByText(/跨设备主机列表暂时不可用/).first();
  await hostWarning.waitFor();
  await warning.waitFor();
  assert.equal(await success.isVisible(), false, "Partial refresh was reported as successful");
  await capture("03-directory");
  await warning.waitFor({ state: "hidden" });
  state.phase = "recover";
  await toolbar.click();
  await success.waitFor();
  await hostWarning.waitFor({ state: "hidden" });
  await capture("04-recovered");
}

async function skills(page, state, capture, ready) {
  const grid = page.locator(".skill-catalog").first();
  await grid.waitFor();
  const card = grid.locator(".skill-card").filter({ hasText: sample.title });
  const refresh = grid.getByRole("button", { name: "刷新技能" });
  await ready(card);
  await capture("01-loaded");
  state.phase = "failure";
  await refresh.click();
  await grid.getByText(/正在显示上次读取的列表/).first().waitFor();
  assert.ok(await card.isVisible(), "Transient failure cleared the previous skills");
  await capture("02-retained");
  state.phase = "forbidden";
  await refresh.click();
  await grid.getByText(/没有读取该角色技能的权限/).first().waitFor();
  await card.waitFor({ state: "detached" });
  await capture("03-denied");
  state.phase = "reauthorize";
  await refresh.click();
  await card.waitFor();
  state.phase = "unauthorized";
  await refresh.click();
  await grid.getByText(/请检查登录状态/).first().waitFor();
  await card.waitFor({ state: "detached" });
  await capture("04-signed-out");
  state.phase = "recover";
  await refresh.click();
  await card.waitFor();
  await card.click();
  await page.getByText("明天出门记得带伞。", { exact: true }).first().waitFor();
  await capture("05-detail");
}

// Only synthetic QA Managers are passed here. No system browser profile, external network,
// WebSocket, host commands, clipboard, third-party account or mutable server action is needed.
export async function exercisePage({ manager, roleId, scenario, artifacts, signal }) {
  const browser = await chromium.launch({ headless: true, timeout: 45_000,
    ...(process.env.RABIROUTE_QA_CHROMIUM ? { executablePath: process.env.RABIROUTE_QA_CHROMIUM } : {}) });
  const cancel = () => { void browser.close().catch(() => {}); };
  const state = { phase: "start", release: Promise.withResolvers(), endpoint: scenario.endpoint(roleId) };
  const captures = [], modules = [], errors = [], requests = [], fixtures = new Set();
  const forwarded = new WeakSet();
  let page;
  const capture = async label => {
    await page.screenshot({ path: path.join(artifacts, label + ".png"), animations: "disabled", timeout: 12_000 });
    captures.push(label + ".png");
  };
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", cancel, { once: true });
    const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1440, height: 900 },
      serviceWorkers: "block", acceptDownloads: false });
    await ctx.routeWebSocket("**/*", route => route.close());
    const endpoint = scenario.endpoint(roleId);
    const initial = scenario === scenarios.draft ? await readDraft(manager, roleId, signal) : undefined;
    if (initial) {
      state.draft = draftFixture(initial);
      fixtures.add("in-browser-role-configuration");
    }
    await ctx.route("**/*", async route => {
      const req = route.request();
      const { origin, pathname } = new URL(req.url());
      if (origin !== manager.baseUrl) return route.abort();
      // Mirror only the test persona preference in this browser. The read-only
      // Manager must never receive a real settings write.
      if (state.draft && pathname === endpoint && ["GET", "PUT"].includes(req.method())) {
        requests.push(state.phase);
        return route.fulfill(await state.draft.respond(req, state.phase === "delayed"));
      }
      if ((scenario === scenarios.skills || state.draft) && pathname === "/api/desktop/settings" && req.method() === "PATCH") {
        const change = req.postDataJSON();
        if (change?.lastRoleSelection?.roleId === roleId && Object.keys(change).length === 1) {
          fixtures.add("persona-selection");
          return route.fulfill({ json: { code: 0, data: change } });
        }
      }
      if (!["GET", "HEAD"].includes(req.method())) return route.abort();
      // An isolated Manager has no Relay credentials. Test the peer directory
      // separately from the actual local instance list, including partial failure.
      if (scenario === scenarios.nodes && pathname === "/api/rabilink/peer/servers") {
        fixtures.add("peer-directory");
        if (state.phase === "directory") return route.fulfill({ status: 502, json: { code: -1, message: "QA" } });
        return route.fulfill({ json: { selectedDeviceId: "", peers: [] } });
      }
      if (req.resourceType() === "eventsource") return route.fulfill({ status: 204 });
      if (pathname === endpoint) {
        const phase = state.phase;
        requests.push(phase);
        if (phase === "delayed") {
          await state.release.promise;
        }
        const failure = { delayed: 503, failure: 503, forbidden: 403, unauthorized: 401 }[phase];
        if (failure) return route.fulfill({ status: failure, json: { code: -1, message: "QA" } });
        if (scenario === scenarios.skills) {
          fixtures.add("skill-catalog");
          return route.fulfill({ json: { code: 0, data: [sample] } });
        }
      }
      if (scenario === scenarios.skills && pathname === endpoint + "/" + sample.id) {
        return route.fulfill({ json: { code: 0, data: { ...sample, content: "明天出门记得带伞。" } } });
      }
      forwarded.add(req);
      await route.continue();
    });
    page = await ctx.newPage();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", error => errors.push(error.name));
    page.on("response", response => {
      const failure = unexpectedApiFailure(forwarded, response);
      if (failure) errors.push(failure);
      const pathname = new URL(response.url()).pathname;
      if (!pathname.startsWith("/api/plugins/modules/") || !pathname.endsWith(".mjs")) return;
      if (response.status() !== 200) errors.push("HTTP " + response.status() + " " + pathname);
      if (/\/(RabiLinkPage|PersonaTemplatePage)-/.test(pathname)) modules.push(response);
    });
    const t0 = performance.now();
    const res = await page.goto(manager.baseUrl + "/#" + scenario.route(roleId), { waitUntil: "domcontentloaded" });
    assert.equal(res.status(), 200);
    await page.locator("main.shell-main").waitFor();
    const shellMs = Math.round(performance.now() - t0);
    let draft, actionableMs;
    const ready = async target => {
      // Playwright waits for visibility, stability, enabled state and hit testing.
      await target.click({ trial: true });
      actionableMs = Math.round(performance.now() - t0);
    };
    if (state.draft) {
      await exerciseDraft(page, state, capture, ready);
      const after = await readDraft(manager, roleId, signal);
      assert.equal(after.revision, initial.revision, "A browser write reached the Manager");
      assert.deepEqual(after.config, initial.config);
      draft = { saves: state.draft.saves.length, serverUnchanged: true };
    } else {
      await (scenario === scenarios.nodes ? nodes : skills)(page, state, capture, ready);
    }
    assert.ok(requests.includes("recover"), "Recovery request missing");
    assert.equal(await page.getByText(/角色选择保存失败/).first().isVisible(), false, "Persona selection failed");
    const required = scenario === scenarios.nodes ? "/RabiLinkPage-" : "/PersonaTemplatePage-";
    const entry = modules.find(r => new URL(r.url()).pathname.includes(required));
    assert.ok(entry, "No page module loaded for " + required);
    const sha256 = createHash("sha256").update(await entry.body()).digest("hex");
    assert.deepEqual(errors, []);
    assert.ok(Number.isFinite(actionableMs) && actionableMs >= shellMs);
    return { version: browser.version(), draft, shellMs, actionableMs, elapsedMs: Math.round(performance.now() - t0), requests, captures, fixtures: [...fixtures],
      module: new URL(entry.url()).pathname, sha256 };
  } catch (error) {
    if (page && !page.isClosed()) await capture("failed").catch(() => {});
    throw error;
  } finally {
    state.release.resolve();
    state.draft?.read.resolve();
    state.draft?.write.resolve();
    signal.removeEventListener("abort", cancel);
    await browser.close();
  }
}
