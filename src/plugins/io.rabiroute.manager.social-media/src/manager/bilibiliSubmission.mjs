import fs from "node:fs";
import path from "node:path";
import { createBilibiliInventory, locateInventoryPython } from "./bilibiliInventory.mjs";

/**
 * Real Bilibili submission through `bilibili-api-python`'s `VideoUploader`.
 *
 * The publishing CLI (`sau`) forwards to `biliup`, which only accepts a title, description,
 * tags and one cover. Bilibili submissions need the two-ratio cover, the AI-generated
 * declaration, the originality/source pair and the no-reprint flag, so that path cannot express
 * the fields this project's rules require. `VideoUploader` can, and it is the same SDK Rabi
 * already uses for the duplicate check.
 *
 * Submission is irreversible: a missing receipt is reported as uncertain, never retried here.
 */

const script = [
  "import sys, json, asyncio",
  "from bilibili_api import Credential, video_uploader as vu, user",
  "raw = json.loads(sys.stdin.read())",
  "cred = Credential(sessdata=raw['sessdata'], bili_jct=raw['biliJct'], dedeuserid=raw['userId'])",
  "def out(**kw):",
  "    print(json.dumps(kw, ensure_ascii=False))",
  "async def main():",
  "    # Never submit from a credential that no longer belongs to this account.",
  "    me = await user.get_self_info(cred)",
  "    if str(me.get('mid')) != raw['userId']:",
  "        return out(ok=False, error='当前登录账号与预期账号不符，已停止投稿')",
  "    meta = vu.VideoMeta(",
  "        tid=int(raw['tid']), title=raw['title'], desc=raw['desc'], cover=raw['cover'],",
  "        tags=raw['tags'], original=raw['original'], no_reprint=raw['noReprint'],",
  "        neutral_mark=raw.get('neutralMark') or None,",
  "        source=(raw.get('source') or None) if not raw['original'] else None,",
  "        delay_time=int(raw['delayTime']) if raw.get('delayTime') else None,",
  "    )",
  "    page = vu.VideoUploaderPage(path=raw['file'], title=raw['title'][:80])",
  "    uploader = vu.VideoUploader(pages=[page], meta=meta, credential=cred,",
  "                                cover=raw.get('cover43') or None, line=vu.Lines.WS)",
  "    result = await uploader.start()",
  "    out(ok=True, result=result)",
  "asyncio.run(main())"
].join("\n");

function readCredentialFile(dataRoot, env) {
  const explicit = String(env.RABIROUTE_BILIBILI_INVENTORY_CREDENTIAL ?? "").trim();
  const candidate = explicit || path.join(dataRoot, "bilibili-inventory", "credential.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(candidate, "utf8"));
    const sessdata = String(parsed.sessdata ?? parsed.SESSDATA ?? "");
    const biliJct = String(parsed.bili_jct ?? parsed.biliJct ?? "");
    const userId = String(parsed.dedeuserid ?? parsed.DedeUserID ?? "");
    if (!/^[A-Za-z0-9%._~+/=-]{1,4096}$/.test(sessdata) || !/^[1-9][0-9]{0,15}$/.test(userId)) return undefined;
    return { sessdata, biliJct, userId };
  } catch { return undefined; }
}

/** Bilibili's own limits, checked before a browser session or upload is spent. */
export function validateSubmission(input = {}) {
  const text = value => String(value ?? "").trim();
  const title = text(input.title);
  const desc = text(input.desc);
  const file = text(input.file);
  const cover = text(input.cover);
  const tid = Number(input.tid);
  const tags = (Array.isArray(input.tags) ? input.tags : String(input.tags ?? "").split(","))
    .map(item => String(item ?? "").trim()).filter(Boolean);
  if (!file) return { error: "缺少视频文件路径。" };
  if (!fs.existsSync(file)) return { error: `视频文件不存在：${file}` };
  if (!title) return { error: "缺少标题。" };
  if ([...title].length > 80) return { error: "B 站标题最多 80 字。" };
  if (!Number.isSafeInteger(tid) || tid <= 0) return { error: "缺少有效的分区 ID（tid）。" };
  if (!tags.length) return { error: "至少需要一个标签。" };
  if (!cover) return { error: "需要封面图路径（B 站投稿必需）。" };
  if (!fs.existsSync(cover)) return { error: `封面文件不存在：${cover}` };
  const cover43 = text(input.cover43);
  if (cover43 && !fs.existsSync(cover43)) return { error: `4:3 封面文件不存在：${cover43}` };
  const original = input.original !== false;
  const source = text(input.source);
  // A reprint has to name where it came from; an original submission must not.
  if (!original && !source) return { error: "转载投稿必须提供来源。" };
  if (original && source) return { error: "原创投稿不应带来源；请确认投稿类型。" };
  const delayTime = input.delayTime;
  if (delayTime !== undefined && delayTime !== null && delayTime !== "") {
    const at = Number(delayTime);
    if (!Number.isSafeInteger(at) || at <= 0) return { error: "定时发布时间无效。" };
    const now = Math.floor(Date.now() / 1000);
    if (at < now + 7200) return { error: "定时发布需距现在至少两小时。" };
    if (at > now + 15 * 86400) return { error: "定时发布不能超过 15 天。" };
  }
  return {
    params: { file, title, desc, tid, tags, cover, cover43, original, source,
      noReprint: input.noReprint !== false,
      neutralMark: text(input.neutralMark), delayTime: delayTime ? Number(delayTime) : 0 }
  };
}

export function createBilibiliSubmission(options = {}) {
  const env = options.env ?? process.env;
  const dataRoot = options.dataRoot ?? process.cwd();
  const runScript = options.runScript;

  return async function submit(input = {}) {
    const checked = validateSubmission(input);
    if (checked.error) return { submitted: false, uncertain: false, error: checked.error };
    const credential = readCredentialFile(dataRoot, env);
    if (!credential) {
      return { submitted: false, uncertain: false,
        error: "未配置 B 站投稿凭据。", hint: "写入 <数据目录>/bilibili-inventory/credential.json。" };
    }
    const python = locateInventoryPython({ env });
    if (!python) {
      return { submitted: false, uncertain: false, error: "未找到带 bilibili-api 的 Python。" };
    }
    const payload = JSON.stringify({ ...credential, ...checked.params, tags: checked.params.tags,
      line: "ws" });
    let result;
    try {
      result = await runScript(python, ["-c", script], payload);
    } catch (error) {
      // The upload may have reached Bilibili: report uncertainty, never a clean failure.
      return { submitted: false, uncertain: true,
        error: `投稿请求异常：${error instanceof Error ? error.message : String(error)}` };
    }
    if (!result?.ok) {
      const stderr = String(result?.stderr ?? "");
      const timedOut = /超时/.test(stderr);
      return { submitted: false, uncertain: timedOut || stderr.length === 0,
        error: timedOut ? "投稿超时，结果未知；请到创作中心核对是否已生成稿件，不要直接重投。"
          : "投稿失败，请查看详情。", detail: stderr.slice(-600) };
    }
    let parsed;
    try { parsed = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}"); }
    catch { return { submitted: false, uncertain: true, error: "投稿返回了非预期结构，结果未知。" }; }
    if (parsed.ok !== true) {
      return { submitted: false, uncertain: false, error: String(parsed.error ?? "投稿未完成。") };
    }
    const inner = parsed.result && typeof parsed.result === "object" ? parsed.result : {};
    const bvid = String(inner.bvid ?? "");
    if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) {
      // The uploader accepted the work but did not return a usable id: the post may exist.
      return { submitted: false, uncertain: true, error: "投稿已提交但未返回有效 BV 号，请到创作中心核对。",
        detail: JSON.stringify(inner).slice(0, 500) };
    }
    return { submitted: true, uncertain: false, bvid, aid: inner.aid ?? null,
      title: checked.params.title, tags: checked.params.tags };
  };
}
