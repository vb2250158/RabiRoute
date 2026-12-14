export class RoomIdentityError extends Error {}

// An app-scoped open_id cannot be compared to a website UID.
export async function roomOwner(roomId: string, signal: AbortSignal, request = fetch): Promise<string> {
  try {
    const response = await request("https://api.live.bilibili.com/room/v1/Room/room_init?id=" + encodeURIComponent(roomId), {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), redirect: "error", credentials: "omit"
    });
    const result = response.ok && await response.json();
    const uid = result?.data?.uid;
    if (result?.code === 0 && String(result.data?.room_id) === roomId &&
        (typeof uid === "string" || Number.isSafeInteger(uid)) && /^[1-9][0-9]{0,15}$/.test(String(uid))) {
      return String(uid);
    }
  } catch { signal.throwIfAborted(); }
  throw new RoomIdentityError("暂时无法核对主播 UID，请检查直播间和网络。");
}

export function accountGuard(lookup = roomOwner) {
  let room = "";
  let owner: Promise<string> | undefined;
  return {
    async open(roomId: string, uid: string | undefined, signal: AbortSignal) {
      room = roomId;
      if (uid) await this.check(uid, signal);
    },
    async check(uid: string, signal: AbortSignal) {
      if (!room) return;
      const pending = owner ??= lookup(room, signal);
      try {
        if (await pending !== uid) throw new RoomIdentityError("主播 UID 与私信账号不一致，请使用同一个 B 站账号。");
      } catch (error) {
        if (owner === pending) owner = undefined;
        throw error;
      }
    },
    close() { room = ""; owner = undefined; }
  };
}
