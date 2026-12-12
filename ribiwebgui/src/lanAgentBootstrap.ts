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
    "请把这台电脑接入下面指定的 RabiRoute Manager，并确认节点在线。接入会安装或复用后台连接器，并向该 Manager 提供这台电脑支持的远程能力，包括远程终端。",
    "在目标电脑上确认 Node.js 22.13 或更新版本，缺少时从官方渠道安装。下载下面的安装器，确认 SHA-256 一致后执行。",
    `安装器 ${installerUrl}`,
    `SHA-256 ${installerSha256}`,
    supportsInvitationStdin
      ? "将下载文件保存为 node-enrollment.mjs，执行 node node-enrollment.mjs --invitation-stdin，将下方 JSON 通过标准输入传入。"
      : "用 Node.js 导入下载的安装器，将下方 JSON 原样传给它导出的 connect 函数并执行。",
    JSON.stringify(invitation),
    "已有节点优先沿用原登记和有效凭据。以 Manager 向该节点提供的签名版本为本次安装目标。等待安装器完成启动和回连检查。返回 connected: true 后，报告 nodeId 和安装器确认的运行版本。若 update 为 pending 或 disabled，分别报告升级待完成或已停用。",
    "遇到阻塞时，报告卡住的步骤、脱敏后的错误和下一步。若需我在目标电脑上运行，请让我从「设备互联 → 节点管理 → 接入节点」生成接入脚本，并在目标电脑运行 node rabi-node-enroll.mjs。请保护票据，避免在回复或日志中回显。"
  ].join("\n");
}
