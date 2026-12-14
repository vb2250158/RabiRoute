/**
 * What a caller may see of a login session.
 *
 * Two sinks exist, and only one of them needs the cookie in the response:
 *
 * - X has no message endpoint. login-browser saves its session itself and the publisher reads
 *   it back through the account store, so a read response never carries the credential.
 * - Xiaohongshu and Douyin have endpoint cards. The card receives the captured cookies in the
 *   ready state and writes them into that Route's account store, so the response must carry
 *   them or the message endpoint never gets its login.
 */
export const ENDPOINT_OWNED_PLATFORMS = Object.freeze(["xiaohongshu", "douyin"]);

export function publicSessionState(platform, state) {
  if (!state || typeof state !== "object") return undefined;
  const { cookies, ...rest } = state;
  const endpointOwned = ENDPOINT_OWNED_PLATFORMS.includes(String(platform));
  if (state.state === "ready" && cookies && typeof cookies === "object" && endpointOwned) {
    return { ...rest, cookies };
  }
  return rest;
}
