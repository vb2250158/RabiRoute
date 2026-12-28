// The access token and the refresh grant have different lifetimes. Only a
// missing or explicitly rejected refresh grant calls for a new sign-in.
const terminal = new Set(['missing_refresh', 'refresh_expired', 'refresh_revoked', 'refresh_reused', 'refresh_invalid']);
const other = new Set(['access_denied', 'region_restricted', 'rate_limited', 'refresh_unavailable', 'desktop_refresh', 'session_rejected']);
export const needsCodexLogin = issue => terminal.has(issue);
export const codexProxyStatuses = Object.freeze({
  MODEL_SERVICE_CODEX_PROXY_REQUIRED: 503, MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE: 503,
});
export const isCodexProxyIssue = issue => issue === 'proxy_required' || issue === 'proxy_unavailable';

export function codexIssue(error) {
  const issue = error?.quotaIssue;
  if (error?.message === 'MODEL_SERVICE_CODEX_PROXY_REQUIRED') return 'proxy_required';
  if (error?.message === 'MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE') return 'proxy_unavailable';
  if (terminal.has(issue) || other.has(issue) || isCodexProxyIssue(issue)) return issue;
  if (error?.status === 403) return 'access_denied';
  if (error?.status === 429 || error?.message === 'MODEL_SERVICE_CODEX_RATE_LIMITED') return 'rate_limited';
}

export function codexFailure(issue) {
  const code = needsCodexLogin(issue) ? 'SIGNIN_REQUIRED'
    : isCodexProxyIssue(issue) ? issue.toUpperCase()
    : issue === 'rate_limited' ? 'RATE_LIMITED'
    : issue === 'access_denied' || issue === 'region_restricted' ? 'ACCESS_DENIED'
    : 'REFRESH_UNAVAILABLE';
  return Object.assign(Error('MODEL_SERVICE_CODEX_' + code), { quotaIssue: issue });
}

// Never expose an upstream body, proxy HTML, message or unrecognised code to
// the account list. Read only a bounded error envelope, never a success stream.
export async function codexDenial(response, renewal) {
  const status = response.statusCode;
  let code;
  try {
    response.setEncoding('utf8');
    let body = '';
    for await (const chunk of response) {
      if (body.length + chunk.length > 16_384) break;
      body += chunk;
    }
    const data = JSON.parse(body);
    code = data?.error?.code ?? data?.code ?? data?.error;
  } catch { /* A missing or malformed response is not proof of an expired grant. */ }
  if (code === 'unsupported_country_region_territory') return codexFailure('region_restricted');
  if (renewal) {
    switch (code) {
      case 'refresh_token_expired': return codexFailure('refresh_expired');
      case 'refresh_token_reused': return codexFailure('refresh_reused');
      case 'refresh_token_invalidated':
      case 'token_revoked':
      case 'refresh_token_revoked': return codexFailure('refresh_revoked');
      case 'invalid_grant': return codexFailure('refresh_invalid');
    }
  }
  return codexFailure(status === 403 ? 'access_denied' : 'refresh_unavailable');
}
