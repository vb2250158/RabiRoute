export function enrollmentOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("请填写目标电脑可访问的 RabiRoute 地址。"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
    /^(?:localhost\.?$|127\.|\[::1\]$|0\.0\.0\.0$)/i.test(url.hostname)) {
    throw new Error("请填写目标电脑可访问的 RabiRoute 地址。");
  }
  return url.origin;
}

export function enrollmentInstallerUrl(asset: string, pageUrl: string, directManagerUrl: string): string {
  const url = new URL(asset, pageUrl);
  url.search = "";
  url.hash = "";
  const resource = /^(.*?)(\/(?:api\/plugins\/modules|_rabiroute\/web)\/.+)$/.exec(url.pathname);
  // The account Web proxy can rewrite JavaScript. Installation needs the original bytes.
  if (resource?.[1]) return new URL(resource[2]!, enrollmentOrigin(directManagerUrl)).href;
  try { enrollmentOrigin(url.href); }
  catch { return new URL(url.pathname, enrollmentOrigin(directManagerUrl)).href; }
  return url.href;
}

type LanAgentBootstrapInput = {
  managerUrl: string; managerGuid: string; token: string; publicKeySha256: string;
  installerUrl: string; installerSha256: string;
};

function bootstrapParameters(input: LanAgentBootstrapInput) {
  const managerUrl = enrollmentOrigin(input.managerUrl);
  const installerUrl = new URL(input.installerUrl);
  enrollmentOrigin(installerUrl.href);
  const sha256 = /^[a-f0-9]{64}$/i;
  if (!input.token.trim() || !sha256.test(input.publicKeySha256) || !sha256.test(input.installerSha256) ||
    !/^[a-z0-9][a-z0-9-]{0,79}$/i.test(input.managerGuid)) throw new Error("接入信息不完整，请刷新后重试。");
  return {
    installerUrl: installerUrl.href,
    installerSha256: input.installerSha256.toLowerCase(),
    invitation: { managerUrl, managerGuid: input.managerGuid, publicKeySha256: input.publicKeySha256.toLowerCase(), ticket: input.token.trim() }
  };
}

export function buildLanAgentBootstrapScript(input: LanAgentBootstrapInput): string {
  const { installerUrl, installerSha256, invitation } = bootstrapParameters(input);
  return [
    'import { createHash } from "node:crypto";',
    `const response = await fetch(${JSON.stringify(installerUrl)}, { redirect: "error", signal: AbortSignal.timeout(15000) });`,
    'if (!response.ok) throw Error("RabiRoute installer HTTP " + response.status);',
    'const script = Buffer.from(await response.arrayBuffer());',
    `if (createHash("sha256").update(script).digest("hex") !== ${JSON.stringify(installerSha256)}) throw Error("RabiRoute installer integrity check failed");`,
    'const { connect } = await import("data:text/javascript;base64," + script.toString("base64"));',
    `console.log(JSON.stringify(await connect(${JSON.stringify(invitation)})));`,
    ""
  ].join("\n");
}

export function buildLanAgentBootstrapPrompt(input: LanAgentBootstrapInput, supportsInvitationStdin: boolean): string {
  const { installerUrl, installerSha256, invitation } = bootstrapParameters(input);
  return [
    "请接入这台电脑。确认 Node.js 22.13+，缺少时从官方渠道安装。下载下列安装器并核对 SHA-256。",
    `安装器 ${installerUrl}`,
    `SHA-256 ${installerSha256}`,
    supportsInvitationStdin
      ? "将下载文件保存为 node-enrollment.mjs，执行 node node-enrollment.mjs --invitation-stdin，将下方 JSON 通过标准输入传入。"
      : "用 Node.js 导入下载的安装器，将下方 JSON 原样传给它导出的 connect 函数并执行。",
    JSON.stringify(invitation),
    "请保护票据，报告连接结果或具体错误。"
  ].join("\n");
}
