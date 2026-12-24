import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const { chromium } = createRequire(import.meta.url)("playwright");
const executablePath = [
  process.env.CHROME_PATH, chromium.executablePath(),
  process.env.ProgramFiles && process.env.ProgramFiles + "/Google/Chrome/Application/chrome.exe",
  process.env["ProgramFiles(x86)"] && process.env["ProgramFiles(x86)"] + "/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find(path => path && existsSync(path));
const read = name => readFileSync(new URL("../resources/web/" + name, import.meta.url), "utf8");
const html = read("mobile-home.html")
  .replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, name) => "<style>" + read(name) + "</style>")
  .replace(/<script src="([^"]+)"><\/script>/g, (_, name) => "<script>" + read(name) + "</script>");

test("only visible conversations request native avatars on navigation, scroll, search and account change",
  {skip: !executablePath && "Chromium is unavailable"}, async t => {
    const browser = await chromium.launch({headless:true, executablePath});
    t.after(() => browser.close());
    const page = await browser.newPage({viewport:{width:340, height:640}, reducedMotion:"reduce"});
    const errors = [], downloads = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      downloads.push(route.request().url());
      return route.abort();
    });
    await page.setContent(html);
    await page.evaluate(() => {
      window.events = [];
      window.mobileWorkspace = {postMessage: raw => window.events.push(JSON.parse(raw))};
    });
    const conversations = Array.from({length:100}, (_, i) => ({
      id:"item-" + i, title:"Contact " + i, time:1000 - i, avatarTicket:i + 1,
    }));
    const render = (tab, rows = conversations) => page.evaluate(snapshot => {
      window.renderMobileHome(snapshot);
    }, {conversations:rows, page:tab, nativeNavigation:true});
    const avatars = () => page.evaluate(async () => {
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
      return window.events.splice(0).filter(e => e.action === "avatar");
    });
    await render("devices");
    assert.deepEqual(await avatars(), []);
    await render("home");
    const hero = await avatars();
    assert.ok(hero.length && hero.length < 10);
    await render("messages");
    const first = await avatars();
    assert.ok(first.length > 1 && first.length < 20);
    assert.ok(first.every(event => event.id === "item-" + (event.ticket - 1) && event.ticket < 20));
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const bottom = await avatars();
    assert.ok(bottom.some(event => event.ticket === 100) && bottom.length < 20);
    await page.locator("#search").fill("Contact 50");
    assert.deepEqual((await avatars()).map(e => e.ticket), [51]);
    const next = conversations.map(item => ({...item, avatarTicket:item.avatarTicket + 100}));
    await render("messages", next);
    assert.deepEqual((await avatars()).map(e => e.ticket), [151]);
    await render("messages", next.map(({id,title}) => ({id,title})));
    assert.deepEqual(await avatars(), []);
    assert.deepEqual(downloads, []);
    assert.deepEqual(errors, []);
  });
