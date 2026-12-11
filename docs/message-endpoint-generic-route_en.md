# Generic message endpoint route (endpoint_message)

[中文](message-endpoint-generic-route.md)

Third-party message endpoint packages (Telegram, Discord, Slack, DingTalk, Matrix, WhatsApp and the like) all route through one host route kind, `endpoint_message`. This page explains why, what the host changed, how a package plugs in, and how to verify it.

## Why a generic route kind

Before this, adding one chat platform also meant editing the host route enumeration: `ForwardRouteKind`, `ForwardLogKind`, `ForwardRecord`, then one more branch in each consumer such as `gatewayConfigModel`, `messageContextScope`, `messageGroupingForward`, `identityContext` and `agentPacket`. That path had three problems:

1. host edits grew linearly with the number of platforms — eight to twelve host files per platform;
2. a package could not be installed on its own, because the host had to ship a release too;
3. the route enumeration drifted from what was actually installed, so the hard-coded list matched neither more nor less than reality.

`endpoint_message` moves "which platform" out of the host enumeration and into the message record itself: one route kind, and the platform identity travels in `record.adapterType`. The host therefore only needs to understand one generic message endpoint, while packages can be added and removed independently.

The existing QQ, WeCom, Weixin, Feishu, RabiLink and speech endpoints keep their own native route kinds and behaviour; migrating them is separate work and is not mixed into this change.

## Host changes

| File | Change |
| --- | --- |
| `src/history.ts` | New `EndpointMessageRecord`, aligned with `WeComMessageRecord`, plus `endpointType`, `senderStableId`, `senderIdentityTrusted`, `attachments` |
| `src/routing/types.ts` | `endpoint_message` added to `ForwardRouteKind` and `ForwardLogKind`; `EndpointMessageRecord` added to `ForwardRecord` |
| `src/shared/gatewayConfigModel.ts` | A message adapter outside the native list defaults to `["endpoint_message"]` |
| `src/routing/messageContextScope.ts` | Route kind maps to the `endpoint` context kind; generic endpoints keep their adapter even when it is absent from the `RECENT_MESSAGE_ENDPOINTS` whitelist |
| `src/messageContextStore.ts` | New `endpoint` context branch: conversation key from `adapterType`, group versus private decided by record fields |
| `src/routing/messageGroupingForward.ts` | `endpoint_message` participates in conversation grouping at priority 70, the same as WeCom and Feishu |
| `src/shared/agentCommunicationPolicy.ts` | Classified as `explicit`, that is a user-initiated message that may trigger a reply |
| `src/routing/conversationSituation.ts` | Conversation target classified as `group` (a platform conversation) |
| `src/routing/agentPacket.ts` | Reminder title uses `record.adapterType`, falling back to a generic label |
| `src/forwarding.ts` | Agent packet log kind maps generic endpoints to `group_mention` |

Identity lookup reuses the existing generic branch: when a record carries `senderIdentityTrusted: true`, `senderStableId` and `identityNamespace`, `identityContext.ts` resolves relation records for that platform without any per-platform code.

## Package integration

A package adapter builds its record and calls:

```ts
import { forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";

await forwardMessageWithCompletion("endpoint_message", record, values);
```

`record` needs at least `time`, `rawMessage`, `messageId`, `adapterType`, `conversationId`, `isSelf`, and the three identity fields. The full field table and step-by-step templates live in the scaffold contract (`.tmp/endpoint-scaffold/SPEC.md`) and in `skills/create-rabiroute-message-adapter/SKILL.md`.

Platform-native values go into `values` under `<id><Field>`, for example `telegramChatId`. Outbound Agent-initiated sending is declared separately through `sendVariants` on the egress provider; without it an endpoint can receive but not reply.

## Verification

| Layer | Evidence |
| --- | --- |
| Types | `npx tsc -p tsconfig.json --noEmit` passes |
| Routing | `node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/routing/*.test.ts"` passes |
| Single package | `npm run plugin:build -- --package io.rabiroute.endpoint.<id> --output-directory <candidate>` produces the runtime |
| Assembly | After registration in `plugins/profiles/desktop.json`, the Route page lists the endpoint card |
| Real link | With real credentials, check transport connectivity, platform authentication, inbound routing, same-instance replies and proactive sending separately |

A green build, a visible card and passing unit tests are not platform acceptance. Without credentials, mark the endpoint `experimental`; do not write `verified`.

## Maintenance rules

- A new platform does **not** extend the host `ForwardRouteKind`. When platform-specific behaviour is needed, branch on `record.adapterType` inside the package.
- The generic `adapterType` must match the `<id>` in the package's `provides` entry `endpoint.<id>@1`, otherwise dependency checks and the card catalog will not see it.
- `RECENT_MESSAGE_ENDPOINTS` remains a historical whitelist. It affects recent-message filtering only; it does not block routing or grouping for generic endpoints.
