import type { ApiModelService } from "../../../../../ribiwebgui/src/components/apiModelCatalog";

// Only Managers predating the invocation field need provider-name compatibility.
const legacyProviders = {
  "generate-text": new Set(["compatible", "workbuddy-cn", "chatgpt-plan", "codex-subscription", "workbuddy-http", "grok-subscription"]),
  synthesize: new Set(["compatible", "volcengine"]),
};

export function supportsWorkbenchModelInvocation(
  row: Pick<ApiModelService, "provider" | "invocation">, operation: keyof typeof legacyProviders,
) {
  if (row.invocation !== undefined) return row.invocation === operation;
  return legacyProviders[operation].has(row.provider);
}
