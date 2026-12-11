export const canvasParameterNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const attachmentMentionPattern = /(?<![\w@])@(?:[A-Za-z_][A-Za-z0-9_]*|\{(?:\\[\\}]|[^\\}\r\n])+\})/g;

export function findAttachmentMentions(text) {
  return text.matchAll(attachmentMentionPattern);
}

export function attachmentMention(file) {
  if (file.parameterName) return "@" + file.parameterName;
  return "@{" + (file.projectPath ?? file.name).replace(/[\\}]/g, "\\$&") + "}";
}

export function replaceLegacyParameterMentions(prompt, names) {
  return prompt.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
    (token, name) => names.has(name) ? attachmentMention({ parameterName: name }) : token);
}

export function resolveAttachmentMentions(prompt, attachments, variables) {
  const byMention = new Map(attachments.map(file => [attachmentMention(file), file]));
  const values = new Map(variables.map(row => [row.name, row.value]));
  const namedFiles = new Set();
  const text = prompt.replace(attachmentMentionPattern, token => {
    const file = byMention.get(token);
    if (!file) return token;
    if (file.parameterName) {
      if (!values.has(file.parameterName)) throw new Error(`画布参数 ${file.parameterName} 已不存在，请重新选择附件。`);
      return String(values.get(file.parameterName));
    }
    namedFiles.add(file.key);
    return `「${file.projectPath ?? file.name}」`;
  });
  return { text, namedFiles };
}
