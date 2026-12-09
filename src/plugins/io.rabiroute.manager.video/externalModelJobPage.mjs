import { VideoError } from "./service.mjs";

const compareJobs = (left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id);
const active = job => job.status === "queued" || job.status === "running";

function readCursor(value) {
  if (!value) return null;
  try {
    if (!/^[\w-]+$/.test(value)) throw new Error();
    const cursor = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!/^[a-f0-9-]{36}$/.test(cursor.id) || new Date(cursor.createdAt).toISOString() !== cursor.createdAt) throw new Error();
    return cursor;
  } catch {
    throw new VideoError("任务列表游标无效。", 400);
  }
}

export function externalModelJobPage(jobs, keyId, { status, cursor, limit = 30 }, project) {
  const before = readCursor(cursor);
  const owned = [];
  let queued = 0;
  let running = 0;
  for (const job of jobs) {
    if (!keyId || !job.computeOnly || job.externalModelKeyId !== keyId) continue;
    if (job.status === "queued") queued++;
    if (job.status === "running") running++;
    if ((status === "active" && !active(job)) || (status === "finished" && active(job))) continue;
    if (!before || compareJobs(job, before) > 0) owned.push(job);
  }
  const count = Number(limit);
  const page = owned.sort(compareJobs).slice(0, count);
  const last = page.at(-1);
  const nextCursor = owned.length > count && last
    ? Buffer.from(JSON.stringify({ id: last.id, createdAt: last.createdAt })).toString("base64url") : null;
  return { jobs: page.map(project), nextCursor, queued, running };
}
