import { installRabiSkills } from "./agentSkillInstallation.js";

if (!process.send || !process.connected) throw new Error("Skill projection process requires an IPC channel");

process.once("message", ({ input }: { input?: Parameters<typeof installRabiSkills>[0] }) => {
  if (!input) { process.disconnect?.(); return; }
  let message;
  try {
    message = { type: "complete", receipt: installRabiSkills(input) };
  } catch (error) {
    message = { type: "failed", message: error instanceof Error ? error.message : String(error) };
  }
  if (process.connected) process.send!(message, () => { if (process.connected) process.disconnect(); });
});
process.send({ type: "ready" });
