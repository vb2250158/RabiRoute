import "./directory.css";
import { languages, messageSourceCopy } from "./i18n.js";

const copy = {
  agent: ["Agent", "Agents", "Agent"],
  app: ["消息端", "Messages", "メッセージ"],
  search: ["搜索 Agent 或消息端", "Search agents or services", "Agent やサービスを検索"],
  none: ["没有匹配项，试试其他名称。", "No matches. Try another name.", "該当する項目がありません。別の名前で検索してください。"],
  more: ["查看全部", "Show all", "すべて表示"],
  less: ["收起", "Show less", "折りたたむ"],
  close: ["关闭", "Close", "閉じる"],
  included: [tag => `${tag} 已包含`, tag => `Included in ${tag}`, tag => `${tag} に同梱`],
  excluded: [tag => `${tag} 未包含`, tag => `Not included in ${tag}`, tag => `${tag} には未同梱`],
};

function normalize(text) {
  return text.normalize("NFKC").toLowerCase().replace(/[\s._/-]+/g, "");
}

function searchTerms({ entry, kind, label }) {
  // 保留各语言的平台名，切换语言后同一搜索仍能找到对应端。
  const aliases = kind === "app" ? messageSourceCopy[entry.type]?.map(([name]) => name) : [];
  return [label, entry.type, entry.label, entry.host, ...(aliases ?? [])].filter(Boolean).map(normalize);
}

export function setupDirectory({ translate, createAgentLogo, buildMapNodes }) {
  const root = document.querySelector("[data-directory]");

  const filters = root.querySelectorAll("[data-kind]");
  const query = root.querySelector("input");
  const status = root.querySelector('[role="status"]');
  const grid = root.querySelector(".directory-grid");
  const more = root.querySelector(".directory-more");
  const detail = root.querySelector("dialog");
  let active = location.hash === "#message-endpoints" ? "app" : "agent";
  let items = [];
  let locale;
  const t = key => copy[key][locale];

  function logo(node) {
    if (node.kind === "agent") return createAgentLogo(node.entry);
    const img = new Image(24, 24);
    img.src = node.icon;
    img.alt = "";
    return img;
  }

  function openDetails(node, tag) {
    detail.querySelector("h3").replaceChildren(logo(node), node.label);
    const description = detail.querySelector(".directory-description");
    description.replaceChildren();
    for (const line of node.lines) {
      if (line === node.label) continue;
      const p = document.createElement("p");
      p.textContent = line;
      description.append(p);
    }
    detail.querySelector(".directory-release").textContent = t(node.entry.inRelease ? "included" : "excluded")(tag);
    detail.showModal();
  }

  function createItem(node, tag) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-haspopup", "dialog");
    button.append(logo(node), node.label);
    button.addEventListener("click", () => openDetails(node, tag));
    return { kind: node.kind, terms: searchTerms(node), button };
  }

  function expand(expanded) {
    grid.classList.toggle("is-expanded", expanded);
    more.setAttribute("aria-expanded", String(expanded));
    more.textContent = t(expanded ? "less" : "more");
  }

  function filter(selectMatch = false) {
    const term = normalize(query.value);
    const matches = items.filter(item => item.terms.some(name => name.includes(term)));
    if (selectMatch && matches.length && !matches.some(item => item.kind === active)) active = matches[0].kind;
    for (const button of filters) {
      const kind = button.dataset.kind;
      const count = matches.filter(item => item.kind === kind).length;
      button.setAttribute("aria-pressed", String(kind === active));
      button.textContent = `${t(kind)} · ${count}`;
    }
    const visible = matches.filter(item => item.kind === active);
    grid.replaceChildren(...visible.map(item => item.button));
    status.classList.toggle("visually-hidden", visible.length > 0);
    status.textContent = visible.length ? `${t(active)} · ${visible.length}` : t("none");
    expand(false);
  }

  query.addEventListener("input", () => filter(true));
  for (const button of filters) {
    button.addEventListener("click", () => {
      active = button.dataset.kind;
      filter();
    });
  }
  window.addEventListener("hashchange", () => {
    if (!["#message-endpoints", "#agents"].includes(location.hash)) return;
    active = location.hash === "#message-endpoints" ? "app" : "agent";
    query.value = "";
    if (items.length) filter();
  });
  more.addEventListener("click", () => {
    if (grid.classList.contains("is-expanded")) {
      expand(false);
      root.scrollIntoView({ block: "nearest" });
    } else {
      const next = Array.from(grid.children).find(button => !button.offsetWidth);
      expand(true);
      next?.focus();
    }
  });
  detail.addEventListener("click", event => {
    if (event.target !== detail) return;
    const bounds = detail.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom) detail.close();
  });

  return (data, language, state) => {
    const ready = state === "ready";
    root.querySelector(".directory-bar").hidden = !ready;
    if (!ready) {
      status.textContent = translate(state === "loading" ? "loading" : "loadFailed");
      return;
    }
    locale = languages[language].index;
    query.placeholder = t("search");
    query.setAttribute("aria-label", t("search"));
    root.querySelector(".directory-kinds").setAttribute("aria-label", translate("navConnect"));
    detail.querySelector("button").setAttribute("aria-label", t("close"));
    items = buildMapNodes().map(node => createItem(node, data.release.tag));
    filter();
  };
}
