// Validate against the sanitized provider contract only. Never include submitted values in errors.
export function validateAutodlInputs(row, inputs) {
  const rules = row?.input_rules;
  if (!rules || !inputs || typeof inputs !== 'object' || Array.isArray(inputs) || Object.keys(inputs).some(key => !Object.hasOwn(rules,key))) throw new Error('工作流参数包含未知字段或格式不正确。');
  const output = {};
  for (const [key,rule] of Object.entries(rules)) {
    const value = inputs[key];
    const media = ['image','audio','video'].includes(rule.type);
    if (!Object.hasOwn(inputs,key) || value === undefined || media && value === '') {
      if (rule.required) throw new Error(`请填写 ${key}。`);
      continue; // Omission preserves the workflow's provider-side default.
    }
    let valid = false;
    if (rule.type === 'integer' || rule.type === 'number') valid = Number.isFinite(value) && (rule.type !== 'integer' || Number.isSafeInteger(value)) && !(value < rule.min || value > rule.max);
    if (rule.type === 'boolean') valid = typeof value === 'boolean';
    if (rule.type === 'enum') valid = rule.options.some(option => (typeof option === 'object' ? option.label : option) === value);
    if (['prompt','string'].includes(rule.type)) valid = typeof value === 'string' && !([...value].length < rule.min_length || [...value].length > rule.max_length) && (!rule.required || !!value.trim());
    if (media) {
      // Keep inline media out of persistent job records. AutoDL fetches the supplied URL, not this client.
      if (typeof value === 'string' && value.length <= 8192 && /^https?:\/\/[^/\\?#\s]/i.test(value) && !/[\s\\]/u.test(value) && URL.canParse(value)) {
        const url = new URL(value);
        valid = !url.username && !url.password && !!url.hostname;
      }
      if (!valid) throw new Error(`请为 ${key} 填写不含用户名和密码的 HTTP(S) 链接（最多 8192 个字符）；不支持本地路径或 Base64。`);
    }
    if (!valid) throw new Error(`工作流参数 ${key} 不符合格式或取值范围。`);
    output[key] = value;
  }
  return output;
}
