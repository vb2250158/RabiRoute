import { randomInt } from "node:crypto";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";

// Opt-in only. The receiver retries full ICE when a matching private address
// was a VPN or an overlapping subnet and a direct path failed to connect.
export function sameSubnetOffer(sdp, interfaces = networkInterfaces) {
  if (!/^a=x-rabi-lan:1\r?$/m.test(sdp)) return false;
  const number = ip => ip.split(".").reduce((n, b) => (n << 8) | Number(b), 0);
  const hosts = Object.values(interfaces()).flat().filter(item =>
    item && item.family === "IPv4" && !item.internal && isIPv4(item.address) && isIPv4(item.netmask));
  for (const match of sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ ([\d.]+) \d+ typ host(?: |\r?$)/gim)) {
    const address = match[1];
    if (!isIPv4(address) || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(address)) continue;
    if (hosts.some(host => {
      const mask = number(host.netmask);
      return mask && (number(host.address) & mask) === (number(address) & mask);
    })) return true;
  }
  return false;
}

// Only a verified complete output may use desktop duplication. In particular,
// a stitched virtual desktop must not silently display just output zero.
export function desktopMediaGeometry(spec, { rawBounds: bounds, width, height }, { displays = [] }) {
  const matches = displays.filter(display => display.nativeBounds &&
    ["x", "y", "width", "height"].every(key => display.nativeBounds[key] === bounds[key]));
  const singleDisplay = displays.length === 1 && matches.length === 1;
  const selected = spec.scope === "display" && spec.displayId
    ? matches.find(display => display.displayId === spec.displayId)
    : singleDisplay && spec.scope === "virtual" ? matches[0] : undefined;
  return {
    bounds, width, height, singleDisplay,
    display: typeof selected?.displayId === "string" ? selected.displayId : undefined,
    primary: !!selected?.primary && bounds.x === 0 && bounds.y === 0
  };
}

export function videoBudget(width, height, fps) {
  // Keep the text-detail budget at low rates. At high rates most blocks
  // predict well, so 240 Hz does not require four times the 60 Hz bitrate.
  const high = Math.round(width * height / 125 * Math.sqrt(Math.max(15, fps) / 60));
  const ceiling = Math.min(52000, Math.max(1200, high));
  return { initial: Math.round(ceiling * 0.72), ceiling, floor: Math.max(500, Math.round(ceiling * 0.12)) };
}

// Receiver reports use a 90 kHz jitter clock, fractional loss/256 and RTT in
// seconds. Reduce promptly on congestion and restore only after stable reports.
// Sparse desktops do not lose quality simply because few frames changed.
export function desktopFeedback({ width, height, fps, apply, now = () => performance.now() }) {
  let budget = videoBudget(width, height, fps);
  let kbps = budget.initial, limit = fps, rate = fps;
  let base = Infinity, bad = 0, stable = 0, lastChange = -Infinity, lastKey = -Infinity;
  const update = (target, key = false) => {
    const next = Math.min(budget.ceiling, Math.max(budget.floor, Math.round(target)));
    const fraction = next / budget.ceiling;
    const cap = fraction < .24 ? 24 : fraction < .39 ? 30 : fraction < .55 ? 60 : limit;
    const nextRate = Math.min(limit, cap);
    if (next !== kbps || nextRate !== rate || key) {
      kbps = next;
      rate = nextRate;
      apply(kbps, rate, key);
    }
  };
  const reduce = (factor, key = false) => {
    stable = 0;
    if (now() - lastChange < 850) {
      if (key) update(kbps, true);
      return;
    }
    lastChange = now();
    update(kbps * factor, key);
  };
  return {
    get kbps() { return kbps; },
    display(hz) {
      if (!Number.isInteger(hz) || hz < 1 || hz >= limit) return;
      limit = hz;
      budget = videoBudget(width, height, hz);
      update(Math.min(kbps, budget.initial));
    },
    // Encoder input loss or a local transmit backlog invalidates the reference
    // chain. Ask for a fresh picture immediately, coalescing repeated PLIs.
    recover(backlog = false) {
      if (now() - lastKey < 250) return;
      lastKey = now();
      if (backlog) reduce(.75, true);
      else update(kbps, true);
    },
    report(report, rtt) {
      const loss = report.fractionLost / 256, jitter = report.jitter / 90;
      if (!(loss >= 0 && loss <= 1 && jitter >= 0)) return;
      const ms = Number.isFinite(rtt) && rtt > 0 ? rtt * 1000 : 0;
      if (ms) base = Math.min(base, ms);
      const delay = Math.max(0, ms - base);
      const severe = loss >= .07 || delay >= 120 || jitter > 80;
      const stressed = severe || loss >= .015 || delay > 45 || jitter > 30;
      if (stressed) {
        stable = 0;
        if (severe || ++bad >= 2) { reduce(severe ? .58 : .8); bad = 0; }
        return;
      }
      bad = 0;
      if (loss > .004 || delay > 18 || jitter > 15) { stable = 0; return; }
      if (++stable >= 4 && now() - lastChange >= 4000 && kbps < budget.ceiling) {
        stable = 0;
        lastChange = now();
        update(kbps * 1.16);
      }
    }
  };
}

const prefix = Buffer.from([0, 0, 1]);

function h264Units(frame) {
  const units = [];
  let start = frame.indexOf(prefix);
  while (start >= 0) {
    start += prefix.length;
    const next = frame.indexOf(prefix, start);
    let end = next < 0 ? frame.length : next;
    if (next >= 0 && frame[end - 1] === 0) --end;
    if (end > start) units.push(frame.subarray(start, end));
    if (units.length > 4096) throw new Error("Too many H.264 slices.");
    start = next;
  }
  return units;
}

// Convert complete Annex B pictures to RFC 6184 single NAL / FU-A packets.
// The existing pacer and SRTP sender own ordering, NACK history and crypto.
export function nativePictures(push, onDisplay) {
  const header = Buffer.alloc(12);
  let used = 0, data, pts, rate, sps, pps;
  let sequence = randomInt(65536);
  const origin = randomInt(0x100000000);
  const ssrc = randomInt(0x100000000);
  function picture(bytes) {
    const units = h264Units(bytes);
    const media = [];
    let idr = false;
    for (const nal of units) {
      const type = nal[0] & 31;
      if (type === 7) sps = Buffer.from(nal);
      else if (type === 8) pps = Buffer.from(nal);
      else if (type === 1 || type === 5) {
        if (type === 5) idr = true;
        media.push(nal);
      }
    }
    if (!media.length || !sps || !pps) return false;
    if (idr) media.unshift(sps, pps);
    let complete = false;
    for (const [index, nal] of media.entries()) {
      const split = nal.length > 1138;
      for (let pos = split ? 1 : 0; pos < nal.length;) {
        const end = Math.min(nal.length, pos + (split ? 1136 : 1138));
        const packet = Buffer.allocUnsafe((split ? 14 : 12) + end - pos);
        packet[0] = 0x80;
        packet[1] = index === media.length - 1 && end === nal.length ? 0xe0 : 0x60;
        packet.writeUInt16BE(sequence, 2);
        packet.writeUInt32BE((origin + pts) >>> 0, 4);
        packet.writeUInt32BE(ssrc, 8);
        sequence = (sequence + 1) & 65535;
        if (split) {
          packet[12] = (nal[0] & 0xe0) | 28;
          packet[13] = (nal[0] & 31) | (pos === 1 ? 128 : 0) | (end === nal.length ? 64 : 0);
        }
        nal.copy(packet, split ? 14 : 12, pos, end);
        complete = push(packet) === true;
        pos = end;
      }
    }
    return complete;
  }
  return chunk => {
    let ok = false;
    for (let offset = 0; offset < chunk.length;) {
      const target = data ?? header;
      const count = Math.min(chunk.length - offset, target.length - used);
      chunk.copy(target, used, offset, offset + count);
      used += count;
      offset += count;
      if (used < target.length) continue;
      used = 0;
      if (!data) {
        const length = header.readUInt32LE();
        pts = header.readUInt32LE(4);
        const hz = header.readUInt32LE(8);
        if (!length || length > 8 * 1024 * 1024 || !hz || hz > 240 || (rate && hz !== rate))
          throw new Error("Invalid desktop picture.");
        if (!rate) onDisplay(rate = hz);
        data = Buffer.allocUnsafe(length);
      } else {
        if (picture(data)) ok = true;
        data = undefined;
      }
    }
    return ok;
  };
}
