import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setImmediate as nextTurn } from "node:timers/promises";
import test from "node:test";
import { WorkbenchRuns } from "./workbenchRuns.mjs";

// Keep the real admission, cancellation, close and waiter logic. Only disk writes
// and the remote media owner are replaced, so gates control the order of receipts.
function fixture() {
  const job = { id: randomUUID(), status: "running" };
  const requests = [], releases = [];
  const media = {
    jobs: new Map([[job.id, job]]),
    catalog: { states: { running: { terminal: false }, succeeded: { terminal: true }, cancelled: { terminal: true } } },
    async cancel(id) {
      requests.push(id);
      throw Object.assign(new Error("job still running"), { status: 409 });
    },
  };
  const owner = new WorkbenchRuns({ workbenchCli: {}, workbenchRuntimeRoot: "fixture" },
    { id: value => value }, media, () => {});
  owner.persist = async run => owner.admission.track(run.id, run);
  owner.release = async run => { releases.push(run.id); };
  function addRun({ submit = false } = {}) {
    const node = { id: "generate", kind: "generate", config: submit ? { command: { model: "fixture" } } : { jobId: job.id } };
    const attempt = { id: randomUUID(), nodeId: node.id, state: "running", ...(!submit && { jobId: job.id }) };
    const run = {
      id: randomUUID(), projectId: randomUUID(), canvasId: randomUUID(),
      generation: "fixture", machineId: "fixture", state: "running",
      attempts: { [node.id]: attempt }, snapshot: { graph: { nodes: [node] } }, binding: { roots: {} },
    };
    owner.runs.set(run.id, run);
    return { run, node, attempt };
  }
  return { owner, media, job, requests, releases, addRun };
}

for (const late of [false, true]) {
  test("closing during media submission requests cancellation once when 409 arrives " +
    (late ? "after" : "before") + " the job ID write completes", async () => {
    const { owner, media, job, requests, releases, addRun } = fixture();
    const { run, node, attempt } = addRun({ submit: true });
    const submit = Promise.withResolvers(), receipt = Promise.withResolvers();
    const writing = Promise.withResolvers(), written = Promise.withResolvers(), respond = Promise.withResolvers();
    media.submit = async () => { submit.resolve(); return receipt.promise; };
    const cancel = media.cancel;
    media.cancel = async id => {
      if (late) await respond.promise;
      return cancel(id);
    };
    const persist = owner.persist;
    let held = false;
    owner.persist = async current => {
      if (!held && attempt.jobId) {
        held = true;
        writing.resolve();
        await written.promise;
      }
      await persist(current);
    };
    const flight = owner.executeGeneration(run, node, attempt).finally(() => owner.flights.delete(run.id));
    owner.flights.set(run.id, flight);
    await submit.promise;
    await owner.cancel(run.id);
    assert.equal(attempt.uncertain, true);
    receipt.resolve(job);
    await writing.promise;
    const closing = owner.close();
    // Drain the runnable continuations while the other owner is behind a gate.
    await nextTurn();
    assert.equal(requests.length, late ? 0 : 1);
    written.resolve();
    await nextTurn();
    respond.resolve();
    await Promise.all([flight, closing]);
    assert.deepEqual(requests, [job.id]);
    assert.equal(run.state, "cancelling");
    assert.equal(owner.admission.hasUnsettled(run.id), true);
    assert.deepEqual(releases, []);
    job.status = "succeeded";
    assert.equal((await owner.refresh(run.id)).state, "cancelled");
    assert.deepEqual(releases, [run.id]);
  });
}

test("concurrent media cancellations share the request but a later explicit retry can cancel", async () => {
  const { owner, media, job, requests, releases, addRun } = fixture();
  const { run } = addRun();
  const respond = Promise.withResolvers();
  const cancel = media.cancel;
  media.cancel = async id => { await respond.promise; return cancel(id); };
  const first = owner.cancel(run.id), second = owner.cancel(run.id);
  await nextTurn();
  respond.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(requests, [job.id]);
  assert.equal(run.state, "cancelling");
  assert.deepEqual(releases, []);
  media.cancel = async id => { requests.push(id); job.status = "cancelled"; return job; };
  assert.equal((await owner.cancel(run.id)).state, "cancelled");
  assert.deepEqual(requests, [job.id, job.id]);
  assert.deepEqual(releases, [run.id]);
});

test("each observer of a shared job cancels only its own waiter and can request cancellation independently", async () => {
  const { owner, job, requests, addRun } = fixture();
  const first = addRun(), second = addRun();
  const firstWait = owner.waitForMedia(job.id, first.attempt.id);
  const secondWait = owner.waitForMedia(job.id, second.attempt.id);
  await owner.cancel(first.run.id);
  assert.equal(await firstWait, job);
  assert.deepEqual([...owner.mediaWaiters.get(job.id).keys()], [second.attempt.id]);
  assert.equal(second.attempt.state, "running");
  await owner.cancel(second.run.id);
  assert.equal(await secondWait, job);
  assert.equal(owner.mediaWaiters.size, 0);
  assert.deepEqual(requests, [job.id, job.id]);
});
