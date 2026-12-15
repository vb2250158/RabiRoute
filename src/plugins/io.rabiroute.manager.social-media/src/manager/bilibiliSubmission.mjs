import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { locateInventoryPython, readBilibiliCredential } from "./bilibiliInventory.mjs";

/**
 * VideoUploader takes only ONE cover: when given a VideoMeta it even ignores its cover argument.
 * Use its dictionary form so the archive can carry a separately uploaded cover43 URL and the
 * web uploader's structured AI declaration. Never retry a submission without a receipt.
 */
const script = `
import sys, json, asyncio, tempfile
from io import BytesIO
from PIL import Image
from bilibili_api import Credential, ResponseCodeException, video_uploader as vu, user
from bilibili_api.utils.picture import Picture
raw = json.load(sys.stdin.buffer)
# The SDK converts pictures in fixed 'test.*' files. Keep them private to this upload.
tempfile.tempdir = raw['tempDir']
cred = Credential(sessdata=raw['sessdata'], bili_jct=raw['biliJct'], dedeuserid=raw['userId'])

def read_cover(path, x, y):
    with open(path, 'rb') as file:
        content = file.read(10 * 1024 * 1024 + 1) if raw['checkRatios'] else file.read()
    if raw['checkRatios'] and len(content) > 10 * 1024 * 1024:
        raise ValueError('cover too large')
    # Managed blobs may have no image extension. Decode the same bytes we hand to the SDK.
    with Image.open(BytesIO(content)) as image:
        width, height = image.size
        if raw['checkRatios'] and abs(width * y - height * x) > max(x, y):
            raise ValueError('aspect ratio')
        image.load()
        return Picture(content=content, imageType=image.format.lower(), width=width, height=height)

class MissingCover(Exception):
    pass

def checked_url(url):
    if not isinstance(url, str) or not url.strip():
        raise MissingCover()
    return url

class Uploader(vu.VideoUploader):
    async def _upload_cover(self):
        return checked_url(await super()._upload_cover())

async def main():
    stage = 'identity'
    try:
        me = await user.get_self_info(cred)
        if str(me.get('mid')) != raw['userId']:
            return {'ok': False, 'reason': 'account'}
        stage = 'cover'
        cover = read_cover(raw['cover'], 16, 9)
        stage = 'cover43'
        secondary = read_cover(raw['cover43'], 4, 3) if raw['cover43'] else None
        stage = 'metadata'
        meta = vu.VideoMeta(
            tid=raw['tid'], title=raw['title'], desc=raw['desc'], cover=cover,
            tags=raw['tags'], original=raw['original'], no_reprint=raw['noReprint'],
            neutral_mark=raw['neutralMark'] or None, source=raw['source'] or None,
            delay_time=raw['delayTime'] or None,
        ).__dict__()
        if raw['neutralMark'] in ('含AI生成内容', '作者声明：该视频使用人工智能合成技术'):
            # AI is a structured web declaration, not a free-form neutral mark (21517).
            meta.pop('neutral_mark', None)
            meta['creation_statement'] = {'id': 1}
        page = vu.VideoUploaderPage(path=raw['file'], title=raw['title'])
        if secondary is not None:
            stage = 'upload43'
            meta['cover43'] = checked_url(await vu.upload_cover(secondary, cred))
        uploader = Uploader(pages=[page], meta=meta, credential=cred, cover=cover, line=vu.Lines.WS)
        stage = 'upload'
        result = await uploader.start()
        return {'ok': True, 'result': {'bvid': result.get('bvid'), 'aid': result.get('aid')}}
    except MissingCover:
        return {'ok': False, 'reason': 'coverReceipt'}
    except ResponseCodeException as exc:
        # The SDK also raises this exception for malformed responses without a platform code.
        code = exc.raw.get('code') if isinstance(exc.raw, dict) else None
        if stage == 'upload' and type(code) is int and code != 0:
            return {'ok': False, 'reason': 'rejected', 'code': code}
    except Exception:
        pass
    return {'ok': False, 'reason': stage}

print(json.dumps(asyncio.run(main())))
`;

/** SDK limits, checked before an upload starts. Never include local paths in diagnostics. */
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
  if (!fs.existsSync(file)) return { error: "视频文件不存在。" };
  if (!title) return { error: "缺少标题。" };
  if ([...title].length > 80) return { error: "B 站标题最多 80 字。" };
  if ([...desc].length > 2000) return { error: "B 站简介最多 2000 字。" };
  if (!Number.isSafeInteger(tid) || tid <= 0) return { error: "缺少有效的分区 ID（tid）。" };
  if (!tags.length) return { error: "至少需要一个标签。" };
  if (tags.length > 10) return { error: "B 站最多支持 10 个标签。" };
  if (!cover) return { error: "需要封面图路径（B 站投稿必需）。" };
  if (!fs.existsSync(cover)) return { error: "封面文件不存在。" };
  const cover43 = text(input.cover43);
  if (cover43 && !fs.existsSync(cover43)) return { error: "4:3 封面文件不存在。" };
  const original = input.original !== false;
  const source = text(input.source);
  // A reprint has to name where it came from; an original submission must not.
  if (!original && !source) return { error: "转载投稿必须提供来源。" };
  if (original && source) return { error: "原创投稿不应带来源；请确认投稿类型。" };
  if ([...source].length > 200) return { error: "转载来源最多 200 字。" };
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

// Only local validation messages and verified numeric rejection codes may reach the endpoint.
const refused = error => ({ submitted: false, uncertain: false, error, safeReason: error });
const unknown = () => ({ submitted: false, uncertain: true,
  error: "投稿结果未知，请到创作中心核对是否已生成稿件，不要直接重投。" });
const reasons = Object.freeze({
  identity: "无法核对 B 站登录身份，已停止投稿。",
  account: "当前登录账号与预期账号不符，已停止投稿。",
  cover: "无法读取主封面或比例不符，请检查 16:9 封面。",
  cover43: "无法读取副封面或比例不符，请检查 4:3 封面。",
  metadata: "投稿参数未通过 B 站 SDK 校验。",
  upload43: "4:3 封面上传未完成，未提交稿件。",
  coverReceipt: "封面上传未返回有效地址，未提交稿件。"
});

function readReceipt(result, params) {
  if (!result?.ok) return unknown();
  let parsed;
  try { parsed = JSON.parse(result.stdout.trim().split("\n").at(-1)); }
  catch { return unknown(); }
  if (parsed?.ok === false) {
    if (typeof parsed.reason === "string" && Object.hasOwn(reasons, parsed.reason)) return refused(reasons[parsed.reason]);
    if (parsed.reason === "rejected" && Number.isSafeInteger(parsed.code) && parsed.code !== 0) {
      return refused(`B 站拒绝投稿（错误码 ${parsed.code}）。`);
    }
  }
  const { bvid, aid } = parsed?.result ?? {};
  if (parsed?.ok !== true || typeof bvid !== "string" || !/^BV[0-9A-Za-z]{10}$/.test(bvid)) return unknown();
  return { submitted: true, uncertain: false, bvid, aid: Number.isSafeInteger(aid) && aid > 0 ? aid : null,
    title: params.title, tags: params.tags };
}

export function createBilibiliSubmission(options = {}) {
  const env = options.env ?? process.env;
  const dataRoot = options.dataRoot ?? process.cwd();
  const runScript = options.runScript;

  return async function submit(input = {}) {
    const checked = validateSubmission(input);
    if (checked.error) return refused(checked.error);
    const credential = readBilibiliCredential(dataRoot, env);
    if (!credential) return refused("未配置 B 站投稿凭据，请先扫码登录。");
    if (input.expectedUid !== undefined && input.expectedUid !== credential.dede) return refused(reasons.account);
    if (!/^[A-Za-z0-9%._~+/=-]{1,4096}$/.test(credential.biliJct)) return refused("B 站投稿授权不完整，请重新扫码登录。");
    const python = locateInventoryPython({ env });
    if (!python || !runScript) return refused("未找到可用的 B 站投稿运行环境。");
    const { params } = checked;
    let tempDir;
    try {
      tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "rabi-bili-"));
      // The SDK sends basename(page.path) to preupload. The host retains an exclusive-link lease
      // on data.bin: never rename or hardlink it, and use only the original filename's suffix.
      const suffix = path.extname(String(input.fileName ?? "")).toLowerCase();
      if (suffix && suffix !== path.extname(params.file).toLowerCase()) {
        if (!/^\.[a-z0-9]{1,12}$/.test(suffix)) return refused("视频文件扩展名无效。");
        const staged = path.join(tempDir, "video" + suffix);
        await fs.promises.copyFile(params.file, staged, fs.constants.COPYFILE_FICLONE);
        params.file = staged;
      }
      const payload = JSON.stringify({ ...params, tempDir, checkRatios: input.expectedUid !== undefined,
        sessdata: credential.sessdata, biliJct: credential.biliJct, userId: credential.dede });
      try {
        return readReceipt(await runScript(python, ["-X", "utf8", "-c", script], payload), params);
      } catch { return unknown(); }
    } catch { return refused("无法准备 B 站投稿文件，请检查文件权限和临时空间。"); }
    finally {
      // Cleanup must not change the outcome of an irreversible submission.
      if (tempDir) await fs.promises.rm(tempDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
        console.warn("Could not release temporary Bilibili submission media.");
      });
    }
  };
}
