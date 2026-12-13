import test from "node:test";
import assert from "node:assert/strict";
import { connectWorkflowInput, resolveEdgeKind, scopedRunNodeIds, workflowArtifactLink, workflowInputLinks, type WorkbenchCanvas } from "./workbenchEditor";
import { detachSpeechStep, joinSpeechStep, looksLikeSpeechScript, requireLocalSpeechModel, speechArtifact, speechCardSettings } from "./workbenchSpeechStep";
import type { WorkbenchSpeechModel } from "./workbenchSpeechModels";
import rawDefinition from "../../workbench-definition.json" with { type: "json" };

const definition = {
  ...rawDefinition,
  capabilities: Object.fromEntries(Object.entries(rawDefinition.capabilities).map(([kind, {label, ports}]) => [kind, {label, ports}])),
};

const model: WorkbenchSpeechModel = {
  id: "local-tts/gpt-sovits", name: "Fixture", capability: "tts", provider: "local", model: "fixture", family: "speech",
  installed: true, enabled: true, loaded: true, available: true, isDefault: false, features: ["voice_clone"], languages: ["zh"],
  request: { properties: { voice: {}, speed: { minimum: .25, maximum: 4 }, language: {}, instructions: {} } },
};
const canvas = (): WorkbenchCanvas => ({
  id: "canvas", revision: 4, version: 2, name: "mock", workspaceBindingKey: "test", variables: [],
  graph: { nodes: [
    { id: "prepare", kind: "agent", config: { textOutput: true }, requirements: [{ key: "script", path: "lines.json", freshness: "produced" }] },
    { id: "step-id", kind: "asset", config: { legacyCardId: "voice-card", mediaKind: "audio" } },
  ], groups: [], edges: [] },
});
const settings = speechCardSettings({audioParameters: { voice: "narrator", speed: 1.15, language: "zh" }}, "", model);

test("joining pins the local card and saves the link, never a preview of upstream JSON", () => {
  const source = canvas();
  source.mediaLinks = [{from: "prepare", to: "voice-card"}];
  const joined = joinSpeechStep(source, "voice-card", "", settings.command);
  const step = joined.graph.nodes[1]!;
  assert.equal(settings.draft.audioComputeDeviceId, "");
  assert.equal(settings.draft.audioModel, model.id);
  assert.equal(source.graph.nodes[1]?.kind, "asset");
  assert.deepEqual(step.config, { legacyCardId: "voice-card", mediaKind: "audio", deviceId: "", command: {
    model: "speech:tts:local-tts/gpt-sovits", prompt: "", voice: "narrator", speed: 1.15, language: "zh", instructions: null,
  }});
  assert.deepEqual(step.requirements, [
    {key:"audio", root:"output", path:"audio/voice-card.wav", freshness:"produced", required:true, type:"file"},
    {key:"timing", root:"output", path:"audio/voice-card.json", freshness:"produced", required:true, type:"file"},
  ]);
  assert.deepEqual(scopedRunNodeIds(joined.graph.nodes,["voice-card"]), ["step-id"]);
  assert.equal(resolveEdgeKind({from:"prepare",to:"voice-card",sourceNode:joined.graph.nodes[0],targetNode:step,textSourceIds:["prepare"],mediaIds:["voice-card"]}),"content");
  const detached = detachSpeechStep(joined, "voice-card");
  assert.deepEqual(detached, source);
  assert.deepEqual(scopedRunNodeIds(detached.graph.nodes,["voice-card"]), []);
});

test("a file connection survives a parameter update along with custom paths and segment mode", () => {
  const source = joinSpeechStep(canvas(), "voice-card", "", settings.command);
  const step = source.graph.nodes[1]!;
  step.config.command.inputFormat = "segments";
  step.requirements![0].path = "custom/narration.wav";
  step.requirements![1].path = "custom/segments.json";
  source.graph = connectWorkflowInput(source.graph, definition, "prepare", step.id, "script");
  const updated = joinSpeechStep(source, "voice-card", "", {...settings.command, speed: 1.4});
  const result = updated.graph.nodes[1]!;
  assert.equal(result.config.command.inputFormat, "segments");
  assert.equal(result.config.command.speed, 1.4);
  assert.deepEqual(result.requirements?.map(row => row.path), ["custom/narration.wav", "custom/segments.json"]);
  assert.deepEqual(workflowInputLinks(updated.graph.nodes).get(step.id)?.[0]?.artifactKeys, ["script"]);
  updated.outputs = [{ nodeId: step.id, key:"deliver", artifactKey:"audio" }];
  assert.throws(() => detachSpeechStep(updated,"voice-card"), /画布产物/);
});

test("reject remote, registered, unsuitable parameters, invalid file IDs and missing bindings", () => {
  assert.throws(() => requireLocalSpeechModel("remote", model), /本机/);
  assert.throws(() => requireLocalSpeechModel("", {...model, apiServiceId: "vendor"}), /本机/);
  assert.throws(() => requireLocalSpeechModel("", {...model, id: "model-service:remote"}), /本机/);
  assert.throws(() => speechCardSettings({audioComputeDeviceId:"remote"}, "", model), /本机/);
  assert.throws(() => speechCardSettings({audioSpeed: 2.5}, "", model), /声线或语速/);
  assert.throws(() => joinSpeechStep(canvas(), "voice-card", "", {...settings.command,voice:"../voice"}), /声线/);
  const source = canvas();
  source.workspaceBindingKey = "";
  assert.throws(() => joinSpeechStep(source, "voice-card", "", settings.command), /输出目录/);
  source.workspaceBindingKey = "test";
  source.graph.nodes[1]!.config.legacyCardId = "../escape";
  assert.throws(() => joinSpeechStep(source, "../escape", "", settings.command), /文件名/);
  const styled = speechCardSettings({ audioParameters: {emotion:"平静", instructions:"说慢一点"} }, "", { ...model, id:"local-tts/indextts2" });
  assert.equal(styled.command.instructions, "整段语音以平静为整体情绪基调。说慢一点");
});

test("manual synthesis never reads segment JSON, and plain speech annotations remain supported", () => {
  assert.equal(looksLikeSpeechScript('{"segments":[{"id":"1","text":"示例"}]}'), true);
  assert.equal(looksLikeSpeechScript('```json\n{"segments":[] }\n```'), true);
  assert.equal(looksLikeSpeechScript('[旁白] 你好。<#0.5#><[嗯]>'), false);
});

test("only the verified WAV for this run can replace the player, not a timing file or prior attempt", () => {
  const rows = [workflowArtifactLink("run", {artifactId:"timing",path:"track.json",key:"timing"}),
    workflowArtifactLink("prior", {artifactId:"old",path:"track.wav",key:"audio"}),
    workflowArtifactLink("run", {existingNodeId:"step-id",path:"track.wav",key:"audio"})];
  assert.equal(speechArtifact(rows,"run","succeeded"),undefined);
  rows.push(workflowArtifactLink("run", {artifactId:"actual",path:"track.wav",key:"audio"}));
  assert.equal(speechArtifact(rows,"run","running"),undefined);
  assert.equal(speechArtifact(rows,"run","failed"),undefined);
  assert.equal(speechArtifact(rows,"run","succeeded")?.href,"/api/video/v2/runs/run/artifacts?artifact=actual");
});
