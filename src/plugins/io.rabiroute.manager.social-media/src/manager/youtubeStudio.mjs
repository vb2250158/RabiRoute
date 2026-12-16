import { spawn } from "node:child_process";

// The SAU interpreter already contains its Studio uploader. Reopen *only* the profile
// created by openYoutubeWindow, after the user closed the interactive sign-in window.
// Chrome persists the session. Never serialize it to the CLI's plain storage-state file.
export const studioWorker = String.raw`
import asyncio, json, re, sys
from urllib.parse import urlsplit
from patchright.async_api import async_playwright

job = json.loads(sys.stdin.read())
result = {"ok": False, "reason": "start"}
channel_route = re.compile(r"^/channel/(UC[A-Za-z0-9_-]{22})(?:/|$)")
def channel_id(url):
    parts = urlsplit(url)
    match = channel_route.match(parts.path)
    return match.group(1) if parts.scheme == "https" and parts.netloc == "studio.youtube.com" and match else ""

async def verify(page):
    result['reason'] = 'network'
    await page.goto("https://studio.youtube.com/", wait_until="domcontentloaded", timeout=65000)
    for _ in range(80):
        parts = urlsplit(page.url)
        if parts.hostname == 'accounts.google.com' or parts.path.startswith('/signin'):
            result["reason"] = "signin"
            return ""
        if parts.hostname == 'www.youtube.com' and ('channel' in parts.path or 'create' in parts.path):
            result["reason"] = "channel"
            return ""
        identity = channel_id(page.url)
        if identity and await page.locator("ytcp-entity-page:visible,ytcp-dashboard:visible,ytcp-navigation-drawer:visible,#channel-name:visible").first.is_visible():
            return identity
        await page.wait_for_timeout(400)
    result["reason"] = "channel"
    return ""

class UploadPage:
    # The uploader normally navigates via www.youtube.com/upload. Resolve that redirect
    # and verify the actual destination account before allowing a file to be selected.
    def __init__(self, page, channel):
        self.page, self.channel = page, channel
    def __getattr__(self, name):
        return getattr(self.page, name)
    async def goto(self, url, **kwargs):
        response = await self.page.goto(url, **kwargs)
        for _ in range(60):
            active = channel_id(self.page.url)
            if active == self.channel:
                return response
            if active or urlsplit(self.page.url).hostname == "accounts.google.com":
                result["reason"] = "changed" if active else "signin"
                raise RuntimeError("unexpected upload account")
            await self.page.wait_for_timeout(400)
        result["reason"] = "channel"
        raise RuntimeError("unverified upload destination")

class ProfileContext:
    # SAU typically loads and saves storage_state. The persistent browser already owns it.
    def __init__(self, context, channel):
        self.context = context
        self.channel = channel
    def __getattr__(self, name):
        return getattr(self.context, name)
    async def new_page(self):
        page = await self.context.new_page()
        async def guard(route):
            request = route.request
            if request.is_navigation_request() and request.frame == page.main_frame:
                parts = urlsplit(request.url)
                active = channel_id(request.url)
                if parts.hostname == "accounts.google.com" or (active and active != self.channel):
                    result["reason"] = "changed" if active else "signin"
                    await route.abort()
                    return
            await route.continue_()
        await page.route("**/*", guard)
        return UploadPage(page, self.channel)
    async def add_init_script(self, *args, **kwargs):
        # Do not install the generic uploader's browser patches in this profile.
        return None
    async def storage_state(self, *args, **kwargs):
        return None
    # Use the public SAU uploader with an already open browser. The outer owner closes it.
    @property
    def chromium(self):
        return self
    async def launch(self, **kwargs):
        return self
    async def new_context(self, **kwargs):
        return self
    async def close(self):
        return

async def publish(context, channel):
    from uploader.youtube_uploader.main import YouTubeVideo, youtube_logger
    post = job['post']
    video = YouTubeVideo(post['title'], post['file'], post.get('tags', []), '',
        description=post.get('desc',''), thumbnail_path=post.get('thumbnail') or None,
        playlist=post.get('playlist') or None, visibility=post.get('visibility') or "public", headless=True)
    profile = ProfileContext(context, channel)
    links = []
    def receipt(message):
        # Accept only a Studio receipt containing an actual watch link.
        if '发布完成' in str(message):
            links.extend(re.findall(r'https://(?:youtu\.be/|(?:www\.)?youtube\.com/watch\?v=)([A-Za-z0-9_-]{11})(?![\w-])', str(message)))
    logger_id = youtube_logger.add(receipt, level="SUCCESS")
    try:
        result["reason"] = "uncertain"
        await video.upload(profile)
        if len(set(links)) != 1 or result.get("reason") != "uncertain":
            return
        result.update(ok=True, videoId=links[-1], reason="")
    finally:
        youtube_logger.remove(logger_id)

async def main():
    async with async_playwright() as pw:
        context = await pw.chromium.launch_persistent_context(job['profile'],
            executable_path=job['browser'], headless=True, timeout=60000)
        try:
            page = context.pages[0] if context.pages else await context.new_page()
            who = await verify(page)
            if not who:
                return
            if job.get('expected') and who != job['expected']:
                result["reason"] = "changed"
                return
            result['channelId'] = who
            if "post" in job:
                await publish(context, who)
            else:
                result.update(ok=True, reason="")
        finally:
            await context.close()
try:
    asyncio.run(main())
except Exception as exc:
    if result["reason"] == "start" and any(t in str(exc) for t in ("ProcessSingleton", "profile in use", "SingletonLock", "existing browser session")):
        result["reason"] = "busy"
print("RABI_STUDIO_RESULT " + json.dumps(result), flush=True)
`;

const allowedReasons = new Set(["start", "signin", "channel", "network", "changed", "busy", "uncertain", "runtime", "timeout"]);

export function parseStudioResult(text, posting) {
  const unknown = { ok: false, reason: posting ? "uncertain" : "runtime" };
  const marker = "RABI_STUDIO_RESULT ";
  const line = text.trimEnd().split("\n").at(-1);
  if (!line?.startsWith(marker)) return unknown;
  let value;
  try { value = JSON.parse(line.slice(marker.length)); } catch { return unknown; }
  if (value?.ok !== true) return allowedReasons.has(value?.reason) ? { ok: false, reason: value.reason } : unknown;
  if (typeof value.channelId !== "string" || !/^UC[\w-]{22}$/.test(value.channelId)) return unknown;
  if (posting && (typeof value.videoId !== "string" || !/^[\w-]{11}$/.test(value.videoId))) return unknown;
  return { ok: true, channelId: value.channelId, ...(posting ? { videoId: value.videoId } : {}) };
}

export function runStudio(python, task, signal) {
  return new Promise(resolve => {
    const posting = Boolean(task.post);
    if (!python || signal?.aborted) return resolve({ ok: false, reason: "runtime" });
    const child = spawn(python, ["-X", "utf8", "-c", studioWorker], {
      windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
      timeout: posting ? 40 * 60_000 : 145_000, signal
    });
    let tail = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", block => { tail = (tail + block).slice(-2048); });
    child.once("error", () => resolve({ ok: false, reason: posting ? "uncertain" : "runtime" }));
    child.once("close", (code, killedBy) => {
      if (code !== 0 || killedBy) {
        resolve({ ok: false, reason: posting ? "uncertain" : killedBy ? "timeout" : "runtime" });
      } else {
        resolve(parseStudioResult(tail, posting));
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(task));
  });
}
