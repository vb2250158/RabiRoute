English | [简体中文](host-onboarding-checklist.md)

# Agent host onboarding checklist

Use this checklist with the [onboarding workflow](../SKILL.md) and [Agent adapter requirements](../../../docs/agent-adapter-standard-requirements_en.md).

1. **Native entry point.** Confirm the version, supported CLI/API, owning process or service, native session identity, and workspace semantics. Check dependencies, sign-in, and configuration at their sources. Probe only the capabilities in scope. Keep user-defined names distinct from generated titles.
2. **Native plugin.** Maintain the manifests and applicable entry points in the provider package. Register native operations with SDK `ownAgentAdapter` and register scans or management operations with their actual contracts. Declare owned Route fields, preserve existing settings on load, and read back saves. Register instance-scoped renderers and translations. Check both Agent settings and the role connector, where applicable.
3. **Hooks and enhancements.** Check native events, input/output, matcher and load timing. Use a structured verdict for health checks. Change only owned configuration entries. Verify compatibility, idempotent installation, and any specific original sessions that need reopening. Follow [Manager discovery](../../rabi-knowledge-search/SKILL.md) when needed. Verify tool registration and actual context injection independently.
4. **Targets and receipts.** Verify the exact target, native source type, and outcome. Reconcile disconnects, denied permissions, native errors, zero exits without a receipt, and duplicates against the original owner and request ID. Report only the stages supported by the evidence.
5. **Isolation and rechecks.** Isolate host Home, databases, configuration, credentials, and logs. Test missing dependencies, wrong workspace, stale owner, disable, and version changes with sanitized fixtures. Record installation, loading, readiness, delivery, and completion separately.

[Integration lessons](../../../docs/agent-adapter-integration-lessons_en.md) · [Plugin source and builds](../../../docs/plugin-source-layout_en.md)
