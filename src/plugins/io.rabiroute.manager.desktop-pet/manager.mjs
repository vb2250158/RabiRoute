import { createImplementation, hostModules } from "./manager-runtime.mjs";
import { definePlugin } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({
  async activate(context) {
    const shared = context.services.require("host.manager.desktop-pet@2");
        await shared.prepareModules(hostModules);
        const runtime = createImplementation(shared).createOwnedRuntime(shared);
    const presentation = context.services.optional("host.manager.voice-assistant@2");
    context.services.provide("manager.desktop-pet@1", Object.freeze({ instanceId: context.identity.instanceId }));
    context.effects.add(async () => {
      const owner = new runtime.DesktopPetOwner({
        resolveRoleDir: runtime.resolveRoleDir,
        settings: runtime.desktopSettings,
        publishEvent: runtime.publishManagerEvent,
        ...(presentation?.publishDesktopPresentation ? {
          publishUtterance: utterance => presentation.publishDesktopPresentation({ ...utterance, kind: "desktop-pet-utterance" }, false)
        } : {}),
        readPrimaryDisplay: runtime.readPrimaryDisplay,
        async playPersonaSpeech(roleId, text, sessionId, signal) {
          const speech = context.services.optional("manager.speech@1");
          if (!speech) throw Object.assign(new Error("Local persona speech is unavailable."), { status: 503 });
          const guard = () => context.lifecycle.signal.throwIfAborted();
          const response = await speech.invokeOnComputeTarget("", () => speech.speechControl.synthesize({
            ...personaSpeechCommand(speech.speechControl.personas(guard).find(persona => persona.id === roleId)),
            input: text, voice: roleId, responseFormat: "wav", play: true, sessionId, routeId: null
          }, guard, signal));
          const jobId = response.headers["x-rabispeech-playback-job"];
          if (response.status < 200 || response.status >= 300 || !jobId) {
            const status = [400, 404, 409, 422, 503].includes(response.status) ? response.status : 502;
            throw Object.assign(new Error("Local persona speech did not return a playback job. Check the original request before retrying."), { status });
          }
          return jobId;
        }
      });
      let stopping;
      const stopOwner = () => stopping ??= Promise.resolve().then(() => owner.stop());
      context.effects.adopt(stopOwner, "prepared Desktop pet owner");
      let registration;
      try { registration = await runtime.managerPluginRoutes.registerOperationsAsync(context.identity.instanceId, runtime.createDesktopPetOperations(owner), context.lifecycle.signal); }
      catch (error) { await stopOwner(); throw error; }
      return async () => {
        const retired = registration.dispose(); // Synchronously stop admission before awaiting accepted owners.
        try { await retired; } finally { await stopOwner(); }
      };
    }, "Desktop pet Manager operations");
  }
}).activate;

function personaSpeechCommand(persona) {
  if (!persona) throw Object.assign(new Error("Persona speech settings were not found."), { status: 404 });
  return {
    model: persona.defaultModel || "tts-local",
    language: persona.language || null,
    speed: persona.speed ?? 1,
    instructions: persona.instructions || persona.voiceStyleSummary || null
  };
}
