export function enrollmentOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("请填写目标电脑可访问的 RabiRoute 地址。"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
    /^(?:localhost\.?$|127\.|\[::1\]$|0\.0\.0\.0$)/i.test(url.hostname)) {
    throw new Error("请填写目标电脑可访问的 RabiRoute 地址。");
  }
  return url.origin;
}

export function buildLanAgentBootstrapPrompt(input: {
  managerUrl: string; managerGuid: string; token: string; publicKeySha256: string;
  installerUrl: string; installerSha256: string;
}): string {
  const managerUrl = enrollmentOrigin(input.managerUrl);
  const installerUrl = new URL(input.installerUrl);
  enrollmentOrigin(installerUrl.href);
  const sha256 = /^[a-f0-9]{64}$/i;
  if (!input.token.trim() || !sha256.test(input.publicKeySha256) || !sha256.test(input.installerSha256) ||
    !/^[a-z0-9][a-z0-9-]{0,79}$/i.test(input.managerGuid)) throw new Error("接入信息不完整，请刷新后重试。");
  const invitation = JSON.stringify({ managerUrl, managerGuid: input.managerGuid, publicKeySha256: input.publicKeySha256.toLowerCase(), ticket: input.token.trim() });
  return [
    "请在这台电脑上接入 RabiRoute。用 Node.js 22.13+ 执行下方 JavaScript（通过标准输入传给 node --input-type=module -）。若缺少 Node.js，请先从 nodejs.org 安装适用于本机的版本。票据只用于这次私密接入。根据程序输出报告结果。",
    "```js",
    'import { createHash } from "node:crypto";',
    `const response = await fetch(${JSON.stringify(installerUrl.href)}, { redirect: "error", signal: AbortSignal.timeout(15000) });`,
    'if (!response.ok) throw Error("RabiRoute installer HTTP " + response.status);',
    'const script = Buffer.from(await response.arrayBuffer());',
    `if (createHash("sha256").update(script).digest("hex") !== ${JSON.stringify(input.installerSha256.toLowerCase())}) throw Error("RabiRoute installer integrity check failed");`,
    'const { connect } = await import("data:text/javascript;base64," + script.toString("base64"));',
    `console.log(JSON.stringify(await connect(${invitation})));`,
    "```"
  ].join("\n");
}
