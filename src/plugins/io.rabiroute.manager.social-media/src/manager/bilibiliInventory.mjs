import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

/**
 * Read-only Bilibili submission inventory.
 *
 * Publishing has to answer "is this edition already submitted?" before anything is uploaded.
 * The publishing CLI has no listing command, so this reads the creator centre through the
 * official SDK the project already depends on. It never writes: only the account's own
 * archives are listed, and the credential never leaves this process.
 *
 * `bilibili_api` is an optional collaborator: when the module or its saved credential is
 * missing, Rabi reports "unavailable" instead of claiming there are no duplicates.
 */

const statusNames = Object.freeze({
  is_pubing: "under-review",
  pubed: "published",
  not_pubed: "draft"
});

/** Map the SDK's numeric archive state to the word the publishing rules use. */
export function describeArchiveState(state) {
  if (state === 0) return "published";
  if (state === -1) return "under-review";
  if (state === -2) return "rejected";
  if (state === -30 || state === -100) return "draft";
  return "unknown";
}

function readCredential(dataRoot, env) {
  const source = env && typeof env === "object" ? env : {};
  const candidate = String(source.RABIROUTE_BILIBILI_INVENTORY_CREDENTIAL
    ?? path.join(dataRoot, "bilibili-inventory", "credential.json")).trim();
  try {
    const parsed = JSON.parse(fs.readFileSync(candidate, "utf8"));
    const sessdata = String(parsed.SESSDATA ?? parsed.sessdata ?? "");
    const biliJct = String(parsed.bili_jct ?? parsed.biliJct ?? "");
    const dede = String(parsed.DedeUserID ?? parsed.dedeuserid ?? "");
    if (!/^[A-Za-z0-9%._~+/=-]{1,4096}$/.test(sessdata) || !/^[1-9][0-9]{0,15}$/.test(dede)) return "";
    return { sessdata, biliJct, dede, path: candidate };
  } catch { return ""; }
}

/**
 * Locate the Python that owns `bilibili_api`.
 *
 * Rabi's own component copy wins so a project outside this machine's checkout cannot break
 * delivery; the historical MCP install remains a fallback so an existing session keeps working
 * while an operator migrates it.
 */
export function locateInventoryPython(options = {}, fsExists = fs.existsSync) {
  const env = options.env ?? process.env;
  const explicit = String(env.RABIROUTE_BILIBILI_PYTHON ?? "").trim();
  if (explicit && fsExists(explicit)) return explicit;
  const candidates = [
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "RabiRoute", "components", "bilibili-inventory", ".venv", "Scripts", "python.exe"),
    env.RABIROUTE_BILIBILI_MCP_ROOT && path.join(env.RABIROUTE_BILIBILI_MCP_ROOT, ".venv", "Scripts", "python.exe"),
    "C:/Projects/bilibili-mcp/.venv/Scripts/python.exe"
  ].filter(Boolean);
  return candidates.find(candidate => fsExists(candidate)) ?? "";
}

/**
 * Query the account's archives. `status` is one of all / published / under-review / draft and
 * `keyword` matches the title, so a caller can prove whether one edition already exists.
 */
/** Whether a Bilibili inventory credential exists at all. */
export function hasBilibiliCredential(dataRoot, env = process.env) {
  return Boolean(readCredential(dataRoot, env));
}

/** Read the credential fields without exposing them; used by the session check. */
export function readBilibiliCredential(dataRoot, env = process.env) {
  return readCredential(dataRoot, env);
}

export function createBilibiliInventory(options = {}) {
  const env = options.env ?? process.env;
  const dataRoot = options.dataRoot ?? process.cwd();
  const MAX_OUTPUT = 2 * 1024 * 1024;
  // A default runner keeps the module usable on its own; the Manager injects a shared one.
  const runScript = options.runScript ?? ((file, args, input) => new Promise(resolve => {
    const child = spawn(file, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "", settled = false;
    const done = result => { if (settled) return; settled = true; clearTimeout(timer); resolve(result); };
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ }
      done({ ok: false, stdout, stderr: stderr + "\n查询超时。" }); }, 60_000);
    timer.unref?.();
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { if (stdout.length < MAX_OUTPUT) stdout += chunk; });
    child.stderr.on("data", chunk => { if (stderr.length < 4000) stderr += chunk; });
    child.on("error", error => done({ ok: false, stdout, stderr: String(error?.message ?? error) }));
    child.on("close", code => done({ ok: code === 0, stdout, stderr }));
    child.stdin.end(input);
  }));

  return async function inventory(input = {}) {
    const credential = readCredential(dataRoot, env);
    if (!credential) {
      return { available: false, reason: "未配置 B 站创作中心只读凭据。",
        hint: "在 Rabi 本机数据目录写入 bilibili-inventory/credential.json（SESSDATA、bili_jct、DedeUserID）。" };
    }
    const python = locateInventoryPython({ env });
    if (!python) {
      return { available: false, reason: "未找到带 bilibili_api 的 Python。",
        hint: "安装 bilibili-api-python 后，用 RABIROUTE_BILIBILI_PYTHON 指向该解释器。" };
    }
    const status = ["all", "published", "under-review", "draft"].includes(String(input.status))
      ? String(input.status) : "all";
    const keyword = String(input.keyword ?? "").trim();
    // A duplicate check is only as good as its window: a partial page can miss the edition and
    // answer "not submitted". A keyword check therefore walks every page the account owns.
    const exhaustive = Boolean(keyword) || input.exhaustive === true;
    const page = Number.isInteger(input.page) && input.page > 0 ? input.page : 1;
    const requested = Number.isInteger(input.size) && input.size > 0 ? input.size : 0;
    const size = Math.min(requested || 30, 50);
    const payload = JSON.stringify({ sessdata: credential.sessdata, biliJct: credential.biliJct,
      userId: credential.dede, status, page, size, exhaustive });
    const script = [
      "import sys, json, asyncio",
      "from bilibili_api import Credential, creative_center as cc, user",
      "raw = json.loads(sys.stdin.read())",
      "cred = Credential(sessdata=raw['sessdata'], bili_jct=raw['biliJct'], dedeuserid=raw['userId'])",
      "map_ = {'all': cc.UploadManagerStatus.ALL, 'published': cc.UploadManagerStatus.PUBED,",
      "        'under-review': cc.UploadManagerStatus.IS_PUBING, 'draft': cc.UploadManagerStatus.NOT_PUBED}",
      "def fail(msg):",
      "    print(json.dumps({'error': msg}))",
      "    sys.exit(0)",
      "async def main():",
      "    # Prove the credential still belongs to the account this inventory was set up for.",
      "    try:",
      "        me = await user.get_self_info(cred)",
      "    except Exception as exc:",
      "        return fail('账号身份读取失败：' + type(exc).__name__)",
      "    if str(me.get('mid')) != raw['userId']:",
      "        return fail('当前登录账号与库存凭据不符，已停止查重')",
      "    identity = {'mid': str(me.get('mid')), 'name': str(me.get('name') or '')}",
      "    try:",
      "        drafts = await cc.get_video_draft_upload_manager_info(credential=cred)",
      "    except Exception:",
      "        drafts = None",
      "    rows, seen, pages = [], set(), 0",
      "    counts = None",
      "    total = None",
      "    pn = raw['page']",
      "    while True:",
      "        detail = await cc.get_video_upload_manager_info(cred, pn=pn, ps=raw['size'],",
      "            order=cc.UploadManagerOrder.SENDDATE, status=map_[raw['status']])",
      "        d = detail.get('data') or detail",
      "        meta = d.get('page') or {}",
      "        klass = d.get('class') or {}",
      "        pages += 1",
      "        if pages == 1:",
      "            total = meta.get('count')",
      "            counts = klass",
      "        # A shift mid-walk means the account changed under us; the result cannot be trusted.",
      "        elif meta.get('count') != total or klass != counts:",
      "            return fail('稿件分页在查询过程中发生变化，请重新只读对账')",
      "        page_rows = d.get('arc_audits') or []",
      "        for item in page_rows:",
      "            a = item.get('Archive') or {}",
      "            aid = a.get('aid')",
      "            if aid in seen:",
      "                return fail('稿件分页重复，不能据此判断是否已投稿')",
      "            seen.add(aid)",
      "            rows.append({'aid': aid, 'bvid': a.get('bvid'), 'title': a.get('title'),",
      "                         'state': a.get('state'), 'createdAt': a.get('ctime'),",
      "                         'publishedAt': a.get('ptime'), 'durationSeconds': a.get('duration')})",
      "        if not raw['exhaustive'] or not page_rows or len(seen) >= (total or 0):",
      "            break",
      "        pn += 1",
      "    if counts is not None:",
      "        accounted = sum(int(counts.get(k) or 0) for k in ('pubed', 'not_pubed', 'is_pubing'))",
      "        if total is not None and accounted != int(total):",
      "            return fail('创作中心分类总数不一致，不能据此判断是否已投稿')",
      "    print(json.dumps({'rows': rows, 'page': {'pn': raw['page'], 'ps': raw['size'], 'count': total},",
      "                      'pages': pages, 'identity': identity,",
      "                      'class': counts, 'drafts': (len(drafts) if isinstance(drafts, list) else None)}))",
      "asyncio.run(main())"
    ].join("\n");

    let result;
    try {
      result = await runScript(python, ["-c", script], payload);
    } catch (error) {
      return { available: false, reason: `查询 B 站稿件失败：${error instanceof Error ? error.message : String(error)}` };
    }
    if (!result?.ok) {
      return { available: false, reason: "查询 B 站稿件失败，请检查凭据是否仍有效。",
        detail: String(result?.stderr ?? "").slice(-500) };
    }
    let parsed;
    try { parsed = JSON.parse(result.stdout); }
    catch { return { available: false, reason: "B 站接口返回了非预期结构。" }; }
    // The script reports an unverifiable state as an error instead of an empty list: a caller
    // must never turn "could not check" into "not submitted".
    if (parsed?.error) return { available: false, reason: String(parsed.error) };
    const needle = keyword.toLowerCase();
    const rows = (Array.isArray(parsed.rows) ? parsed.rows : []).map(row => ({
      aid: row.aid ?? null, bvid: typeof row.bvid === "string" ? row.bvid : "",
      title: typeof row.title === "string" ? row.title.slice(0, 200) : "",
      status: describeArchiveState(row.state),
      createdAt: typeof row.createdAt === "number" ? new Date(row.createdAt * 1000).toISOString() : "",
      publishedAt: typeof row.publishedAt === "number" ? new Date(row.publishedAt * 1000).toISOString() : "",
      durationSeconds: Number.isInteger(row.durationSeconds) ? row.durationSeconds : 0
    }));
    const matched = rows.filter(row => !needle || row.title.toLowerCase().includes(needle));
    const total = Number.isInteger(parsed.page?.count) ? parsed.page.count : rows.length;
    return {
      available: true, status, page, size,
      // `pages` and `scanned` say how much was actually read; `exhaustive` says whether that
      // covers the whole account, which is what a "not submitted" answer depends on.
      pages: Number.isInteger(parsed.pages) ? parsed.pages : 1,
      scanned: rows.length, total, exhaustive,
      account: parsed.identity?.name || "", accountId: parsed.identity?.mid || "",
      drafts: Number.isInteger(parsed.drafts) ? parsed.drafts : null,
      counts: parsed.class && typeof parsed.class === "object" ? {
        published: Number(parsed.class.pubed) || 0,
        draft: Number(parsed.class.not_pubed) || 0,
        underReview: Number(parsed.class.is_pubing) || 0
      } : null,
      matches: matched.length, duplicate: keyword ? matched.length > 0 : undefined,
      archives: matched
    };
  };
}
