const element = id => document.getElementById(id);
const account = element("account");
const platform = element("platform");
const token = element("token");
const official = element("official");
const form = element("inbox-form");
const replies = element("replies");
const notice = element("notice");
const officialPages = {
  "douyin-personal": ["https://www.douyin.com/", "打开抖音官网"],
  "xiaohongshu-personal": ["https://www.xiaohongshu.com/explore", "打开小红书官网"]
};
let lastImport;
let refreshSequence = 0;

function report(message, error = false) {
  notice.textContent = message;
  notice.classList.toggle("error", error);
}

function selectedScope() {
  if (!token.value) throw new Error("请输入本机操作员令牌。");
  if (!account.value.trim()) throw new Error("请输入消息端的账号标识。");
  return { platform: platform.value, accountId: account.value.trim() };
}

async function call(endpoint, authorization, body) {
  const response = await fetch(endpoint, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: "Bearer " + authorization, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(8000)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(response.status === 401 ? "操作员令牌无效。" : result.error);
  return result;
}

function updateScope() {
  const [url, label] = officialPages[platform.value];
  official.href = url;
  official.textContent = label;
  refreshSequence += 1;
  replies.replaceChildren();
}

platform.addEventListener("change", updateScope);
account.addEventListener("input", updateScope);
token.addEventListener("input", updateScope);

form.addEventListener("submit", async event => {
  event.preventDefault();
  const submit = element("import");
  submit.disabled = true;
  try {
    const scope = selectedScope();
    const fields = new FormData(form);
    const input = {
      ...scope,
      conversationId: String(fields.get("conversationId")).trim(),
      senderId: String(fields.get("senderId")).trim(),
      text: String(fields.get("text")),
      isSelf: fields.has("isSelf"),
      ...(String(fields.get("nativeId")).trim() ? { nativeId: String(fields.get("nativeId")).trim() } : {})
    };
    const signature = JSON.stringify(input);
    if (lastImport?.signature !== signature) {
      const field = form.elements.text;
      const captureId = field.dataset.captureId;
      const captureTime = Number(field.dataset.captureTime);
      lastImport = { signature, payload: { ...input,
        time: Number.isSafeInteger(captureTime) && captureTime > 0 ? captureTime : Date.now(),
        importKey: captureId || crypto.randomUUID() } };
    }
    const result = await call("/operator/inbox", token.value, lastImport.payload);
    form.elements.text.value = "";
    delete form.elements.text.dataset.captureId;
    delete form.elements.text.dataset.captureTime;
    element("selection-source").hidden = true;
    form.elements.nativeId.value = "";
    form.elements.consent.checked = false;
    report(result.imported ? "这条私信已进入本机收件箱。" : "这条私信此前已经导入。");
    lastImport = undefined;
  } catch (error) {
    report(error.message, true);
  } finally {
    submit.disabled = false;
  }
});

function node(tag, value, className) {
  const result = document.createElement(tag);
  if (value) result.textContent = value;
  if (className) result.className = className;
  return result;
}

function button(label, onClick, secondary = false) {
  const result = node("button", label, secondary ? "secondary" : "");
  result.type = "button";
  result.addEventListener("click", onClick);
  return result;
}

function renderReply(reply, authorization) {
  const card = node("article");
  card.append(
    node("h3", reply.conversationId),
    node("p", "账号 " + reply.accountId + " · 投递 " + reply.deliveryId, "route"),
    node("pre", reply.text),
    node("p", reply.confirmation === "operator-observed" ? "已人工观察到发送，待平台消息 ID 核对。" :
      reply.status === "unknown" ? "发送结果待核对。先查看官方会话。" : "等待在官方会话中人工发送。")
  );
  const actions = node("div", "", "actions");
  const observed = node("label", "平台消息 ID（选填）");
  const nativeId = node("input");
  nativeId.autocomplete = "off";
  nativeId.spellcheck = false;
  observed.append(nativeId);
  if (reply.status === "pending") {
    actions.append(button("复制回复", async () => {
      try {
        await navigator.clipboard.writeText(reply.text);
        report("已复制。请核对官方会话后，由你发送。");
      } catch {
        report("可以从卡片中选中文字并手动复制。", true);
      }
    }, true));
  }

  let selectedDecision;
  const confirmation = node("div", "", "confirmation");
  const prompt = node("p");
  confirmation.hidden = true;
  function choose(decision, message) {
    selectedDecision = decision;
    prompt.textContent = message;
    confirmation.hidden = false;
    accept.focus();
  }

  const register = async event => {
    const control = event.currentTarget;
    if (authorization !== token.value || platform.value !== reply.platform || account.value.trim() !== reply.accountId) {
      report("账号或令牌已变更，请刷新当前队列。", true);
      return;
    }
    const decision = selectedDecision;
    control.disabled = true;
    try {
      const result = await call("/operator/reply", authorization, {
        platform: reply.platform,
        accountId: reply.accountId,
        conversationId: reply.conversationId,
        deliveryId: reply.deliveryId,
        decision,
        ...(decision === "observed" && nativeId.value.trim() ? { messageId: nativeId.value.trim() } : {})
      });
      await refreshReplies();
      report(result.status === "sent" ? "已登记平台消息 ID 和人工确认。" : result.status === "failed" ?
        "已登记未发送。" : "已保存人工核对信息，原投递仍待确认。");
    } catch (error) {
      report(error.message, true);
    } finally {
      control.disabled = false;
    }
  };
  const accept = button("登记原回执", event => void register(event));
  confirmation.append(prompt, accept, button("取消核对", () => { confirmation.hidden = true; }, true));
  actions.append(button("确认在官方会话看到", () => choose("observed", "核对正确的官方会话和这条已发送回复。")));
  if (reply.status === "pending") {
    actions.append(button("结果待核对", () => choose("uncertain", "原投递保持待核对，回到官方会话查实际结果。"), true));
    actions.append(button("确认未发送", () => choose("not_sent", "只有确知这条回复从未发送时，才登记未发送。"), true));
  }
  card.append(observed, actions, confirmation);
  return card;
}

async function refreshReplies() {
  const sequence = ++refreshSequence;
  try {
    const scope = selectedScope();
    const authorization = token.value;
    const result = await call("/operator/replies?" + new URLSearchParams(scope), authorization);
    if (sequence !== refreshSequence) return;
    const rows = result.replies.map(reply => renderReply(reply, authorization));
    replies.replaceChildren(...(rows.length ? rows : [node("p", "这个账号暂无待处理的回复。")]));
  } catch (error) {
    if (sequence === refreshSequence) report(error.message, true);
  }
}

element("refresh").addEventListener("click", () => void refreshReplies());
