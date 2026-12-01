import { rabiLinkModelCategoryEnabled, rabiLinkSpeechModelRequest, type RabiLinkModelSettings } from "../shared/rabiLinkModelServices.js";
import { localSpeechEndpoint } from "../speech/localSpeechClient.js";

export function rabiLinkSpeechPolicyHeaders(settings: RabiLinkModelSettings, pathname: string): Record<string, string> {
  const service = rabiLinkSpeechModelRequest(pathname);
  if (!service) return {};
  const applies = (kind: string) => service === "catalog" || kind === service || (service === "asr" && kind === "speaker");
  const disabledCategories = ["tts", "asr", "speaker"].filter(kind => applies(kind)
    && !rabiLinkModelCategoryEnabled(settings.modelCategoryScope, kind));
  const overrides = Object.fromEntries(Object.entries(settings.modelOverrides ?? {}).filter(([key, enabled]) => {
    const kind = key.split(":", 1)[0];
    if (kind !== "tts" && kind !== "asr" && kind !== "speaker") return false;
    return applies(kind) && !disabledCategories.includes(kind) && enabled !== (settings.modelScope?.[kind === "speaker" ? "asr" : kind] !== false);
  }));
  if (!Object.keys(overrides).length && !disabledCategories.length) return {};
  const policy = { tts: settings.modelScope?.tts !== false, asr: settings.modelScope?.asr !== false, overrides, disabledCategories };
  return {
    "x-rabilink-tunnel-local": "speech-model-service",
    "x-rabilink-speech-model-policy": Buffer.from(JSON.stringify(policy)).toString("base64url")
  };
}

export async function assertRabiLinkSpeechPolicySupport(serviceUrl: string, signal?: AbortSignal): Promise<void> {
  const timeout = AbortSignal.timeout(3000);
  const response = await fetch(localSpeechEndpoint(serviceUrl, "/health"), {
    redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  });
  await response.body?.cancel();
  if (!response.ok || response.headers.get("x-rabispeech-model-sharing") !== "2") {
    throw Object.assign(new Error("当前语音服务版本不支持按模型共享。请更新 RabiSpeech。"), { status: 503 });
  }
}
