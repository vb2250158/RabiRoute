import { VideoError } from "./service.mjs";
import { stableId } from "./workbenchTriggers.mjs";

/** Trusted local schedules use the same durable run and canvas admission as Workbench. */
export function createWorkbenchAutomation({ owner, assertReady }) {
  const idFor = automationRunId => stableId({ automationRunId });
  const accepted = (run, statusCode) => ({ statusCode, data: { workflowRunId: run.id } });
  return Object.freeze({
    async reconcile({ projectId, canvasId }, automationRunId, assertCurrent) {
      assertCurrent();
      assertReady();
      try {
        const run = await owner().read(idFor(automationRunId));
        assertCurrent();
        if (run.projectId !== projectId || run.canvasId !== canvasId) {
          return { statusCode: 409, data: { workflowStatus: "rejected", workflowMessage: "原运行回执属于其他工作台画布。" } };
        }
        return accepted(run, 200);
      } catch (error) {
        assertCurrent();
        if (!(error instanceof VideoError) || error.status !== 404) throw error;
        return { statusCode: 200, data: { workflowStatus: "not_found" } };
      }
    },
    async start({ projectId, canvasId }, automationRunId, assertCurrent) {
      const assert = () => { assertCurrent(); assertReady(); };
      const access = { assert, beforeMutation: assert, modelServicesAllowed: true, cliImageAllowed: true };
      assert();
      try {
        const runs = owner();
        const canvas = await runs.projects.readCanvas(projectId, canvasId, access);
        return accepted(await runs.start(projectId, canvasId, { id: idFor(automationRunId), revision: canvas.revision }, access), 202);
      } catch (error) {
        if (!(error instanceof VideoError) || error.status < 400 || error.status >= 500) throw error;
        return { statusCode: error.status, data: { workflowStatus: "rejected", workflowMessage: error.message } };
      }
    }
  });
}
