export type DesktopVideoLink = { route: "未知" | "P2P 直连" | "P2P 直连 · 目标局域网地址" | "服务器中转"; rttMs?: number };

/** Normalize numeric host addresses only. Never resolve or disclose candidate addresses in the toolbar. */
function privateAddress(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(value);
  const text = bracketed?.[1] ?? value.replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, "$1");
  if (!text.includes(":")) {
    const octets = text.split(".");
    if (octets.length !== 4 || !octets.every(n => /^(0|[1-9]\d{0,2})$/.test(n) && Number(n) <= 255)) return;
    const [a,b] = octets.map(Number);
    return a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 169 && b === 254 ? text : undefined;
  }
  try {
    const ip = new URL("http://[" + text + "]/").hostname.slice(1, -1);
    const mapped = /^::ffff:([a-f\d]+):([a-f\d]+)$/i.exec(ip);
    if (mapped) return privateAddress(mapped.slice(1).map(v => parseInt(v, 16)).flatMap(v => [v >> 8, v & 255]).join("."));
    return /^(?:f[cd][a-f\d]{2}|fe[89ab][a-f\d]):/i.test(ip) ? ip : undefined;
  } catch { return; }
}

export function selectedVideoLink(report: RTCStatsReport, targetAddress?: string): DesktopVideoLink {
  const transports: string[] = [];
  let videoTransport: string | undefined;
  report.forEach(stat => {
    if (stat.type === "inbound-rtp" && stat.kind === "video" && stat.transportId) videoTransport = stat.transportId;
    if (stat.type === "transport") transports.push(stat.id);
  });
  const transport = videoTransport ?? (transports.length === 1 ? transports[0] : undefined);
  const selected = transport && report.get(transport)?.selectedCandidatePairId;
  const pair = selected && report.get(selected);
  if (!pair || pair.type !== "candidate-pair" || pair.state !== "succeeded") return { route: "未知" };
  const local = report.get(pair.localCandidateId), remote = report.get(pair.remoteCandidateId);
  const rtt = pair.currentRoundTripTime;
  const result: DesktopVideoLink = { route: "未知",
    ...(typeof rtt === "number" && Number.isFinite(rtt) && rtt >= 0 ? { rttMs: Math.round(rtt * 1000) } : {}) };
  if (local?.candidateType === "relay" || remote?.candidateType === "relay") result.route = "服务器中转";
  else if ([local,remote].every(c => ["host","prflx","srflx"].includes(c?.candidateType))) {
    const address = privateAddress(remote.address ?? remote.ip);
    result.route = local.networkType !== "vpn" && remote.networkType !== "vpn" && remote.candidateType === "host"
      && address && privateAddress(targetAddress) === address ? "P2P 直连 · 目标局域网地址" : "P2P 直连";
  }
  return result;
}
