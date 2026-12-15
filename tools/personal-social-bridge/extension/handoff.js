(() => {
  const marker = document.querySelector('meta[name="rabi-personal-bridge"][content="personal-dm-v1"]');
  const fragment = /^#capture=([0-9a-f-]{36})$/.exec(location.hash);
  if (location.origin !== "http://127.0.0.1:43283" || location.pathname !== "/" || !marker || !fragment) return;

  const field = document.querySelector("#inbox-form textarea[name=text]");
  const choice = document.getElementById("platform");
  const note = document.getElementById("selection-source");
  if (!field || !choice || !note || field.value) return;
  void chrome.runtime.sendMessage({ type: "rabi-selected-text", id: fragment[1] }).then(capture => {
    history.replaceState(null, "", location.pathname + location.search);
    if (!capture || field.value || (capture.platform !== "douyin-personal" && capture.platform !== "xiaohongshu-personal")) return;
    choice.value = capture.platform;
    choice.dispatchEvent(new Event("change", { bubbles: true }));
    field.value = capture.text;
    field.dataset.captureId = capture.id;
    field.dataset.captureTime = String(capture.time);
    note.textContent = "选中文本来自 " + capture.hostname + "。请核对消息方向、账号和会话后再导入。";
    note.hidden = false;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.focus();
  }).catch(() => {});
})();
