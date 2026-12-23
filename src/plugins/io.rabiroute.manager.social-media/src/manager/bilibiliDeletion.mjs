import { locateInventoryPython, readBilibiliCredential, runBilibiliSdk } from "./bilibiliInventory.mjs";

// Use the same creator session as submission. Never replay a write, follow redirects with
// account credentials, or simulate the platform's interactive verification.
const removeScript = `
import asyncio, json, sys
from bilibili_api import Credential, user
from curl_cffi import requests
raw = json.load(sys.stdin.buffer)

async def remove():
    cred = Credential(sessdata=raw["sessdata"], bili_jct=raw["biliJct"], dedeuserid=raw["uid"])
    try:
        identity = await user.get_self_info(cred)
        if str(identity.get("mid")) != raw["uid"]:
            return {"state": "identity"}
        headers = {"Origin": "https://member.bilibili.com",
                   "Referer": "https://member.bilibili.com/platform/upload-manager/article"}
        cookies = {"SESSDATA": raw["sessdata"], "bili_jct": raw["biliJct"], "DedeUserID": raw["uid"]}
        options = dict(headers=headers, cookies=cookies, timeout=15, allow_redirects=False)
        risk = requests.get("https://member.bilibili.com/x/risk/archive/del",
                            params={"platform": "web", "bvid": raw["bvid"]}, **options).json()
        if risk.get("code") != 0 or risk.get("data") not in (True, 1):
            return {"state": "verification"}
    except Exception:
        return {"state": "check"}
    try:
        result = requests.post("https://member.bilibili.com/x/web/archive/delete",
                               data={"aid": str(raw["aid"]), "csrf": raw["biliJct"]}, **options).json()
        code = result.get("code")
        if type(code) is int:
            if code == 0:
                return {"state": "accepted", "code": 0}
            message = str(result.get("message") or result.get("msg") or "")
            verify = code in (-105, -111, -352) or any(word in message for word in ("验证", "校验", "验证码"))
            return {"state": "verification" if verify else "refused", "code": code}
    except Exception:
        pass
    return {"state": "uncertain"}

print(json.dumps(asyncio.run(remove())))
`;

export function createBilibiliRemoval(options) {
  const env = options.env ?? process.env;
  const run = options.runScript ?? runBilibiliSdk;
  return async ({ expectedUid, aid, bvid }) => {
    const credential = readBilibiliCredential(options.dataRoot, env);
    if (!credential || credential.dede !== expectedUid || !/^[a-zA-Z0-9._~-]{1,4096}$/.test(credential.biliJct)) {
      return { state: "identity" };
    }
    const python = locateInventoryPython({ env });
    if (!python) return { state: "check" };
    const payload = JSON.stringify({ uid: credential.dede, sessdata: credential.sessdata, biliJct: credential.biliJct, aid, bvid });
    const response = await run(python, ["-X", "utf8", "-c", removeScript], payload);
    return response?.ok ? JSON.parse(response.stdout.trim().split("\n").at(-1)) : { state: "uncertain" };
  };
}

const failure = (error, extra) => ({ code: -1, deleted: false, uncertain: false, verificationRequired: false, error, ...extra });

export function createVerifiedDeletion({ inventory, remove }) {
  const pending = new Set();
  async function read(target) {
    const list = await inventory({ expectedUid: target.expectedUid, status: "all", page: 1, size: 50, exhaustive: true });
    if (list?.available !== true || list.accountId !== target.expectedUid || list.exhaustive !== true ||
        !Array.isArray(list.archives) || list.total !== list.archives.length || list.scanned !== list.total) return null;
    return list.archives.filter(row => row.aid === target.aid || row.bvid === target.bvid);
  }

  return async function deleteVideo(body = {}) {
    const { expectedUid, aid, bvid, title } = body;
    if (typeof expectedUid !== "string" || !/^[1-9]\d{0,15}$/.test(expectedUid) ||
        typeof bvid !== "string" || !/^BV[0-9A-Za-z]{10}$/.test(bvid) ||
        !Number.isSafeInteger(aid) || aid < 1 || typeof title !== "string" || !title.trim()) {
      return failure("请提供投稿账号 UID、AV 号、BV 号和完整标题。");
    }
    const target = { expectedUid, aid, bvid, title };
    if (pending.has(aid)) return failure("正在处理该稿件，请查看原请求结果。", { uncertain: true });
    pending.add(aid);
    let started = false;
    try {
      const matches = await read(target);
      if (!matches) return failure("无法核对当前账号的完整稿件列表，未执行删除。");
      if (matches.length !== 1 || matches[0].aid !== aid || matches[0].bvid !== bvid || matches[0].title !== title) {
        return failure("账号下未找到编号和标题完全一致的稿件，未执行删除。");
      }
      started = true;
      const result = await remove(target);
      if (result?.state === "identity") return failure("投稿账号或登录凭据已变化，未执行删除。");
      if (result?.state === "check") return failure("无法检查 B 站删除条件，未执行删除。");
      const platformCode = Number.isSafeInteger(result?.code) ? result.code : undefined;
      if (result?.state === "verification") {
        return failure("请在 B 站创作中心核对稿件并完成本人验证。", { verificationRequired: true, platformCode });
      }
      if (result?.state === "refused" && platformCode) {
        return failure(`B 站拒绝删除稿件（错误码 ${platformCode}）。`, { platformCode });
      }
      const after = await read(target);
      if (after?.length === 0 && result?.state === "accepted" && platformCode === 0) {
        return { code: 0, deleted: true, bvid, aid, platformCode, uncertain: false, verificationRequired: false };
      }
      return failure("删除结果待核实，请先在创作中心查看原稿件，不要重复删除。", { uncertain: true, platformCode });
    } catch {
      return started ? failure("删除结果未知，请先核对原稿件，不要重复删除。", { uncertain: true })
        : failure("核对稿件失败，未执行删除。");
    } finally {
      pending.delete(aid);
    }
  };
}
