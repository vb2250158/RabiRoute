import { readdir, writeFile } from "node:fs/promises";
import path from "node:path";

// An offline review artifact. Load only screenshots from this run, without
// executing page content or exposing the Manager address or fixture secrets.
const names = { nodes: "节点管理", skills: "角色技能", draft: "角色配置" };
const labels = {
  "01-initial": "打开语音设置", "02-before-read": "刷新时输入关键词", "03-before-save": "等待保存时继续输入",
  "04-after-read": "再次刷新后保留三项输入",
  "01-loading": "等待刷新", "02-failure": "实例暂时不可用", "03-directory": "跨设备主机目录不可用",
  "04-recovered": "两个列表均已恢复", "01-loaded": "首次加载", "02-retained": "服务繁忙时保留上次结果",
  "03-denied": "权限不足", "04-signed-out": "登录失效", "05-detail": "恢复后打开技能详情", failed: "失败现场"
};
const stages = { start: "启动", business: "业务接口", browser: "浏览器操作", identity: "身份复核", shutdown: "退出", done: "完成" };
const text = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const duration = ms => Number.isFinite(ms) ? (ms / 1000).toFixed(2) + " 秒" : "未完成";

const style = `
:root {color-scheme:light dark;--rr-canvas:#f6f8fb;--rr-surface:#fff;--rr-text:#112033;--rr-muted:#52677a;
  --rr-border:#dbe5ea;--pass:#006c70;--fail:#a33518;--radius:14px}
@media(prefers-color-scheme:dark){:root{--rr-canvas:#121a22;--rr-surface:#19242e;--rr-text:#e9f2f7;
  --rr-muted:#c4d3dd;--rr-border:#31414f;--pass:#7dd9d4;--fail:#ffab88}}
*{box-sizing:border-box}
body{margin:0;background:var(--rr-canvas);color:var(--rr-text);font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif}
main{max-width:1240px;margin:auto;padding:clamp(16px,4vw,48px);overflow-wrap:anywhere}
.metrics span{display:inline-block}.metrics span+span::before{content:" · ";white-space:pre}
header,h2,summary{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px}
header,small,p{color:var(--rr-muted)}h1{margin:20px 0 4px;font-size:clamp(24px,4vw,36px)}
h2{margin:0;font-size:21px}p{margin:6px 0 12px}strong,a{color:var(--pass)}.failed{color:var(--fail)}
section{background:var(--rr-surface);border:1px solid var(--rr-border);border-radius:var(--radius);padding:clamp(14px,2vw,24px);margin:20px 0}
details{border-top:1px solid var(--rr-border)}summary{cursor:pointer;padding:12px 0;font-weight:600}
summary::before{content:"+"}details[open]>summary::before{content:"−"}summary small{margin-left:auto;font-weight:400}
summary:hover,a:hover{text-decoration:underline}.shots{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:16px}
.shots a{display:grid;gap:6px;color:var(--rr-text);text-decoration:none;font-size:14px;margin:2px 0 14px}
img{display:block;width:100%;border:1px solid var(--rr-border);border-radius:calc(var(--radius)/2)}
a:is(:focus-visible,:hover) img{outline:2px solid var(--pass)}
code{display:block;padding:12px;background:var(--rr-canvas);border-radius:calc(var(--radius)/2);margin-top:10px;user-select:all}
`;

async function renderCase(output, row) {
  if (!/^[a-z][a-z0-9-]*$/.test(row.name)) throw new Error("Invalid QA case path");
  const rounds = row.rounds ?? [row];
  const panels = [];
  for (const [index, run] of rounds.entries()) {
    const dir = row.rounds ? row.name + "/round-" + (index + 1) : row.name;
    const entries = await readdir(path.join(output, dir), { withFileTypes: true }).catch(error => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const shots = entries.filter(entry => entry.isFile() && /^(?:\d{2}-[a-z-]+|failed)\.png$/.test(entry.name))
      .map(entry => entry.name).sort().map((name, n) => {
        const key = name.slice(0, -4);
        const label = text(labels[key] ?? key);
        return `<a href="./${dir}/${name}"><img loading="lazy" alt="${label}" src="./${dir}/${name}">${n + 1} · ${label}</a>`;
      });
    const timing = run.browser ? "页面操作 " + duration(run.browser.elapsedMs) : "业务检查";
    const interaction = Number.isFinite(run.browser?.actionableMs)
      ? `<p>从打开页面到外框可见 ${duration(run.browser.shellMs)}，到目标控件可操作 ${duration(run.browser.actionableMs)}。</p>` : "";
    const last = run.readiness?.at(-1);
    const waiting = last?.waiting.map(([id, status]) => id + " (" + status + ")").join("、");
    const catalog = { idle: "等待启动", running: "正在加载", degraded: "等待恢复", ready: "已就绪" }[last?.catalogState];
    const plugins = last ? `<p>本轮接口检查开始后 ${duration(last.elapsedMs)}，插件已就绪 ${text(last.active)} / ${text(last.total)}。${catalog ? "角色目录" + text(catalog) + "。" : ""}${waiting ? "尚未就绪的插件包括 " + text(waiting) + "。" : ""}</p>` : "";
    panels.push(`<details${index === rounds.length - 1 ? " open" : ""}><summary>第 ${index + 1} 轮
      <small>${run.checks ? text(run.checks.plugins) + " 个插件 · " : ""}${text(timing)}</small></summary>
      ${plugins}${interaction}
      ${shots.length ? `<div class="shots">${shots.join("")}</div>` : `<p>${run.checks ? "接口验证已通过" : "本轮尚未完成接口验证"}。</p>`}
      </details>`);
  }
  const failure = [row.cause, row.error].filter(Boolean);
  return `<section><h2>${text(names[row.name] ?? row.name)} <strong class="${row.passed ? "" : "failed"}">${row.passed ? "通过" : "未通过"}</strong></h2>
    <p class="metrics"><span>进程 ${text(row.pid || "未启动")}</span><span>控制面可用 ${duration(row.readyMs)}</span><span>启动至接口可用 ${duration(row.businessMs)}</span><span>场景总计 ${duration(row.elapsedMs)}</span></p>
    ${failure.length ? `<p class="failed">${text(stages[row.stage] ?? row.stage)} · ${text([...new Set(failure)].join(" / "))}</p>` : ""}
    ${panels.join("")}<code>${text(row.rerun)}</code></section>`;
}

export async function writeQaReport(output, report) {
  const cases = await Promise.all(report.rows.map(row => renderCase(output, row)));
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'">
    <title>RabiRoute · 多实例验收</title><style>${style}</style><main>
    <header><b>RabiRoute　/　多实例验收</b><a href="./report.json">查看原始记录</a></header>
    <h1>${report.passed ? "全部通过" : "需要复查"} · ${duration(report.elapsedMs)}</h1>
    <p>${report.profile === "desktop" ? "完整桌面插件" : "按场景加载插件"} · 并发 ${text(report.jobs)} · 每个场景 ${text(report.repeat)} 轮 · 构建 ${text(report.input.slice(0, 12))}</p>
    <p>${report.unchanged ? "构建未变" : "构建已变化，需重新验收"} · ${report.distinct ? "实例身份独立" : "实例身份未确认"}</p>
    ${report.rerun ? `<p>整组复测${report.windowsCpuPercent ? " · Windows 合计 CPU 上限 " + text(report.windowsCpuPercent) + "%" : ""}</p>
    <code>${text(report.rerun)}</code>` : ""}
    ${cases.join("")}
    <small>${report.browser ? "页面使用合成角色和模拟故障。点击截图查看大图。" : "本次仅验证接口与实例生命周期。"} 每个场景下方的命令可单独复测。</small>
    </main></html>`;
  await writeFile(path.join(output, "index.html"), html, { flag: "wx" });
}
