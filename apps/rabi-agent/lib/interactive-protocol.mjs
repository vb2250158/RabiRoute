export { COMPUTER_IMAGE_VIEW_CAPABILITY, computerRequestUsesImageView, computerRequestSchemaSupportsImageView } from "./computer-image-view.mjs";
import { BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION, computerControlRequiresAgent } from './computer-control-contract.mjs';
import { visualCanvasDocumentSchema } from './computer-visual-canvas.mjs';
export * from './computer-control-contract.mjs';
/** Protocol facts shared by the remote executors, Manager replay owner and API contracts. */
export const TERMINAL_LIMITS = Object.freeze({ idPattern: "^[a-f0-9-]{36}$", inputBytes: 16384, eventCodeUnits: 16384,
  replayBytes: 262144, replayEvents: 2048, waitMs: 25000, transportSessions: 128,
  retainedSessions: 64, inputReceipts: 256, inputQueueBytes: 65536,
  minCols: 20, maxCols: 400, minRows: 5, maxRows: 200, streamQueueBytes: 524288, heartbeatMs: 25000 });
export const COMPUTER_LIMITS = Object.freeze({ chunkBytes: 65536, chunkBase64CodeUnits: 87384, uploadBytes: Number.MAX_SAFE_INTEGER,
  uploadIdPattern: TERMINAL_LIMITS.idPattern, hashPattern: "^[a-f0-9]{64}$" });
export const COMPUTER_CAPTURE_AFTER_WAIT_CAPABILITY = "captureAfterWait-v1";
const text = { type: "string" }, integer = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER }, bool = { type: "boolean" };
export const terminalIdSchema = { type: "string", pattern: TERMINAL_LIMITS.idPattern };
const hash = { type: "string", pattern: COMPUTER_LIMITS.hashPattern };
const exact = properties => ({ type: "object", required: Object.keys(properties), properties, additionalProperties: false });
const branch = (action, required, properties = {}) => ({ type: "object", required: ["action", ...required],
  properties: { action: { const: action }, ...properties, ...(computerControlRequiresAgent(action) ? {
    agentType: { ...text, description: "Agent adapter type. Supply both agentType and id if the connection does not send the Agent identity headers." },
    id: { ...text, description: "Agent session ID, paired with agentType." }
  } : {}) }, additionalProperties: true });
export const terminalRequestSchema = { anyOf: [branch("list", []),
  branch("open", ["terminalId", "shell"], { terminalId: terminalIdSchema, shell: text,
    command: { ...text, description: "Node 0.4.55+: run this shell command without an interactive prompt. Omit command and mode for an interactive terminal." },
    mode: { enum: ["background", "resident", "detached"], description: "With command: default background ends with the command. Resident keeps the managed service until exit or close. Detached returns a launch PID only and survives node exit. Use a fresh terminalId for each distinct launch." },
    cwd: { description: "A falsey value uses the remote default; otherwise the executor requires an existing absolute directory." } }),
  ...["get", "close"].map(action => branch(action, ["terminalId"], { terminalId: terminalIdSchema })),
  branch("input", ["terminalId", "sequence", "data"], { terminalId: terminalIdSchema, sequence: { ...integer, minimum: 1 }, data: text }),
  branch("resize", ["terminalId", "cols", "rows"], { terminalId: terminalIdSchema,
    cols: { type: "integer", minimum: TERMINAL_LIMITS.minCols, maximum: TERMINAL_LIMITS.maxCols }, rows: { type: "integer", minimum: TERMINAL_LIMITS.minRows, maximum: TERMINAL_LIMITS.maxRows } })
] };
export const terminalSnapshotSchema = { type: "object", required: ["terminalId", "shell", "cwd", "state", "createdAt", "nextInputSequence"],
  properties: { terminalId: terminalIdSchema, shell: text, cwd: text, state: { enum: ["starting", "running", "closing", "exited"] }, createdAt: text,
    nextInputSequence: { ...integer, minimum: 1 }, pid: integer, exitCode: { anyOf: [{ type: "integer" }, { type: "null" }] } }, additionalProperties: false };
export const terminalListSchema = exact({ shells: { type: "array", items: text }, sessions: { type: "array", items: terminalSnapshotSchema } });
export const terminalEventSchema = { type: "object", required: ["sequence", "type"], properties: { sequence: integer,
  type: { enum: ["output", "exit", "gap", "disconnected"] }, data: text, exitCode: { anyOf: [{ type: "integer" }, { type: "null" }] } }, additionalProperties: false };
export const terminalReadSchema = exact({ terminal: terminalSnapshotSchema, outputEvents: { type: "array", maxItems: TERMINAL_LIMITS.replayEvents, items: terminalEventSchema }, nextOutputSequence: integer, truncated: bool });
const fileFields = { path: text }, uploadId = terminalIdSchema;
export const computerCaptureFields = {
  scope: { enum: ['display', 'region', 'window', 'virtual'], description: 'Use display or region for precise visual targeting. virtual combines all displays into an overview. Region coordinates use native pixels relative to the selected display.' }, displayId: text, layoutRevision: text,
  region: { type: 'object', required: ['x', 'y', 'width', 'height'], properties: {
    x: { type: 'integer', minimum: 0 }, y: { type: 'integer', minimum: 0 },
    width: { type: 'integer', minimum: 1 }, height: { type: 'integer', minimum: 1 }
  }, additionalProperties: false }, windowId: text, pid: integer
};
/** Normalize legacy flat/source selectors and reject conflicting current selectors. */
export function normalizeComputerCaptureSpec(input = {}) {
  const result = {};
  for (const owner of [input.source, input, input.captureSpec]) {
    if (!owner || typeof owner !== 'object' || Array.isArray(owner)) continue;
    for (const field of Object.keys(computerCaptureFields)) {
      if (owner[field] === undefined) continue;
      const value = field === 'region' && owner[field] && typeof owner[field] === 'object'
        ? Object.fromEntries(Object.keys(owner[field]).sort().map(key => [key, owner[field][key]])) : owner[field];
      if (result[field] !== undefined && JSON.stringify(result[field]) !== JSON.stringify(value)) {
        throw Object.assign(new TypeError(`Conflicting capture field ${field}.`), { code: 'COMPUTER_CAPTURE_INVALID', field });
      }
      result[field] = structuredClone(value);
    }
  }
  result.scope ??= result.windowId !== undefined ? 'window' : 'virtual';
  const invalid = field => { throw Object.assign(new TypeError(`Invalid capture field ${field} for scope ${result.scope}.`), { code: 'COMPUTER_CAPTURE_INVALID', field }); };
  if (!computerCaptureFields.scope.enum.includes(result.scope)) invalid('scope');
  if (['display', 'region'].includes(result.scope) && (typeof result.displayId !== 'string' || !result.displayId)) invalid('displayId');
  if (result.scope === 'region') {
    const region = result.region;
    if (!region || !Object.keys(region).every(key => ['x','y','width','height'].includes(key))) invalid('region');
    for (const field of ['x','y','width','height']) if (!Number.isSafeInteger(region[field]) || region[field] < (field === 'x' || field === 'y' ? 0 : 1)) invalid(`region.${field}`);
  } else if (result.region !== undefined) invalid('region');
  if (result.scope === 'window') {
    if (typeof result.windowId !== 'string' || !/^[a-f0-9]+$/i.test(result.windowId)) invalid('windowId');
    if (!Number.isSafeInteger(result.pid) || result.pid < 1) invalid('pid');
  } else if (result.windowId !== undefined || result.pid !== undefined) invalid(result.windowId !== undefined ? 'windowId' : 'pid');
  if (!['display','region'].includes(result.scope) && result.displayId !== undefined) invalid('displayId');
  return result;
}
const point = { type: 'object', required: ['x', 'y'], properties: { x: { type: 'number' }, y: { type: 'number' } }, additionalProperties: false };
export const computerSourceSchema = { type: 'object', description: 'Reuse the source returned with the exact image you viewed. Keep its frameId, imageItemId, base width/height and display identity. Input, annotation and tracking coordinates use imageView.width/height when present, otherwise the base image dimensions. Return the complete source unchanged.', required: ['instanceId', 'kind', 'coordinateSpace'], properties: {
  ...computerCaptureFields, instanceId: text, kind: { enum: ['desktop', 'window'] }, windowId: text, pid: integer, frameId: text, imageItemId: text, coordinateVariant: {enum:['image','raw']},
  coordinateSpace: { enum: ['desktop', 'capture'] }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 },
  imageView: { type: 'object', description: 'Actual width and height of the whole image presented to the agent after host resizing. Keep the original source width/height for cached frame identity. Use these view dimensions for coordinates.', required: ['width','height'], properties: { width: { type:'integer', minimum:1, maximum:2147483647 }, height: { type:'integer', minimum:1, maximum:2147483647 } }, additionalProperties:false },
  bounds: { type: 'object', required: ['x','y','width','height'], properties: { x: {type:'number'}, y: {type:'number'}, width: {type:'number',exclusiveMinimum:0}, height: {type:'number',exclusiveMinimum:0} }, additionalProperties:false }
}, additionalProperties: true };
const computerInputSourceSchema = {
  ...computerSourceSchema,
  description: "For input.perform, pass the complete source unchanged, or copy only frameId, imageItemId and the delivered imageView when present. Use the pixels shown in that image. The target resolves cached bounds and validates the original frame.",
  required: [],
  anyOf: [
    {
      required: computerSourceSchema.required,
      properties: Object.fromEntries(computerSourceSchema.required.map(key => [key, computerSourceSchema.properties[key]]))
    },
    {
      required: ["frameId", "imageItemId"],
      properties: {
        frameId: { type: "string", minLength: 1 },
        imageItemId: { type: "string", minLength: 1 },
        imageView: computerSourceSchema.properties.imageView
      },
      additionalProperties: false
    }
  ]
};
const action = (type, required, properties) => ({ type: 'object', required: ['type', ...required], properties: { type: { const: type }, ...properties }, additionalProperties: false });
const xy = { x: {type:'number'}, y: {type:'number'} };
const button = {enum:['left','right','middle']};
const keys = {type:'array',minItems:1,items:text};
export const computerInputActionSchema = { anyOf: [
  action('move', ['x','y'], { ...xy, durationMs: integer }), action('click', ['x','y'], { ...xy, button, count: {type:'integer',minimum:1,maximum:2} }),
  action('scroll', [], { deltaX: {type:'number',description:'Wheel ticks; the Windows executor converts one tick to 120 units.'}, deltaY: {type:'number'}, ...xy }),
  action('drag', ['x','y','toX','toY'], { ...xy, toX:{type:'number'},toY:{type:'number'},button,durationMs:integer }),
  action('press', ['x','y'], { ...xy, button }), action('release', [], { button }),
  action('wait', ['durationMs'], { durationMs: integer }),
  action('text', ['text'], {text}), ...['key', 'keyDown', 'keyUp'].map(type => action(type, ['keys'], {keys}))
] };
const annotationStyle = {type:'object',properties:{
  ...BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION.schema.properties.annotation.properties.style.properties,
  fontSize:{type:'number',exclusiveMinimum:0},dashed:bool
},additionalProperties:true};
const annotationProperties = {
  id:text, type:{enum:['rect','ellipse','arrow','path','text','highlight']},
  bounds:computerSourceSchema.properties.bounds, points:{type:'array',items:point}, text, style:annotationStyle,
  animation:{type:'object',required:['type','durationMs'],additionalProperties:false,properties:{
    type:{const:'draw',description:'Draw the outline from its start. Text and highlight fills appear immediately.'},
    durationMs:{type:'integer',minimum:1},delayMs:integer,
    holdMs:{...integer,description:'Time to keep a completed stroke before exiting. Omit both holdMs and fadeOutMs to keep it for the layer lifetime.'},
    fadeOutMs:integer
  }}
};
export const computerAnnotationShapeSchema = {type:'object',required:['id','type'],properties:annotationProperties,additionalProperties:true};
export const computerTrackingTargetSchema = {type:'object',required:['id','bounds'],additionalProperties:true,properties:{
  ...annotationProperties,
  type:{...annotationProperties.type,description:'Uses the same shapes as static annotation. Omit for a rectangle.'},
  description:text,label:text,
  decorations:{type:'array',items:computerAnnotationShapeSchema,description:'Optional shapes in source coordinates that move with this same target. Each keeps its own animation and lifetime.'}
}};
const annotationCanvas = {
  type:'object',required:['document','bounds'],additionalProperties:false,
  description:'Show a structured visual canvas at these bounds using the annotation source coordinate space.',
  properties:{
    document:visualCanvasDocumentSchema,
    bounds:{type:'object',required:['x','y','width','height'],additionalProperties:false,properties:{
      ...xy,width:{type:'number',exclusiveMinimum:0},height:{type:'number',exclusiveMinimum:0}
    }}
  }
};
const trackingCanvas = {
  ...annotationCanvas, required:[...annotationCanvas.required,'targetId'],
  description:'Move this canvas with one target in this tracking layer. Bounds are the initial placement in the seed frame.',
  properties:{...annotationCanvas.properties,targetId:text}
};
const requestId = text, controlSessionId = text, layerId = text, trackingId = text;
const observation = { source: computerSourceSchema, captureAfter: bool, maxWidth: {type:'integer',minimum:1,maximum:3840}, ...computerCaptureFields, captureSpec: { type: "object", properties: computerCaptureFields, additionalProperties: false } };
const screenWaitSource = { ...computerSourceSchema, required: [...computerSourceSchema.required, "frameId", "imageItemId"],
  properties: { ...computerSourceSchema.properties, frameId: { ...text, minLength: 1 }, imageItemId: { ...text, minLength: 1 } } };
const screenWaitMs = { type: "integer", minimum: 100, maximum: 5000 };
export const screenWaitCondition = { enum: ["changed", "matches-reference"],
  description: "Default changed reports any pixel change. matches-reference reports matched only when the current pixels equal the reference observation; a deadline returns not-matched." };
const captureOnChange = {
  type: "object", required: ["waitMs"], additionalProperties: false,
  description: "Release input control first, then wait in the scope of this object's source, or the full input source if omitted. Use a previous stable region capture as the expected state with condition matches-reference.",
  properties: { waitMs: screenWaitMs, source: screenWaitSource, condition: screenWaitCondition }
};
const performObservation = {
  if: { required: ["captureAfter"], properties: { captureAfter: { type: "object" } } },
  then: { anyOf: [
    { properties: { captureAfter: { type: "object", required: ["source"], properties: { source: screenWaitSource } } } },
    { required: ["source"], properties: { source: screenWaitSource } }
  ] }
};
const actions = {type:'array',minItems:1,items:computerInputActionSchema};
const windowTarget = { windowId: { type: "string", pattern: "^[a-fA-F0-9]+$" }, pid: { type: "integer", minimum: 1 } };
const backgroundPosition = { type: "integer", minimum: 0, maximum: 32767, description: "Native client-area pixels of the actual message receiver." };
const backgroundActions = { type: "array", minItems: 1, items: { anyOf: [
  action("click", ["x", "y"], { x: backgroundPosition, y: backgroundPosition, button }),
  action("move", ["x", "y"], { x: backgroundPosition, y: backgroundPosition }),
  action("key", ["key"], { key: { type: "string", minLength: 1, maxLength: 12 } }),
  action("text", ["text"], { text: { type: "string", minLength: 1, maxLength: 512 } })
] } };
const gamepadAxis = { type: "integer", minimum: -32768, maximum: 32767 };
const gamepadTrigger = { type: "integer", minimum: 0, maximum: 255 };
const gamepadFrame = {
  type: "object", required: ["durationMs"], additionalProperties: false,
  properties: { durationMs: { type: "integer", minimum: 1, maximum: 1000 },
    buttons: { type: "array", uniqueItems: true, items: { enum: ["A","B","X","Y","Up","Down","Left","Right","Start","Back","LB","RB","LS","RS"] } },
    leftX: gamepadAxis, leftY: gamepadAxis, rightX: gamepadAxis, rightY: gamepadAxis, leftTrigger: gamepadTrigger, rightTrigger: gamepadTrigger }
};
const inputMode = { enum: ['shared', 'exclusive'], description: 'Shared input allows disjoint physical and Agent input. Physical input takes over when it conflicts with the Agent batch.' };
const recordingGroupId = terminalIdSchema;
export const computerControlRequestBranches = [
  branch('control.begin',['requestId'],{requestId,...observation}), branch('control.status',[],{controlSessionId}), branch('control.end',['controlSessionId'],{controlSessionId,requestId}),
  branch('input.execute',['requestId','controlSessionId','actions'],{requestId,controlSessionId,actions,inputMode,recordingGroupId,...observation}),
  { ...branch('input.perform',['requestId','actions'],{requestId,actions,inputMode,recordingGroupId,...observation,source:computerInputSourceSchema,
    captureAfter:{ anyOf: [bool, captureOnChange] } }), ...performObservation },
  branch("input.background", ["requestId","windowId","pid","actions"], { requestId, recordingGroupId, ...windowTarget,
    receiverWindowId: { ...windowTarget.windowId, description: "Optional descendant HWND returned by windows.list with parent." }, actions: backgroundActions }),
  branch("input.gamepad", ["requestId","frames"], { requestId, recordingGroupId, frames: { type: "array", minItems: 1, maxItems: 32, items: gamepadFrame,
    description: "Ordered controller states with at most 8000 ms of total hold time. Positive X is right and positive Y is up. Controls return to neutral at batch end." } }),
  branch("input.gamepad.status", []),
  branch("input.gamepad.close", []),
  branch('input.status',['requestId'],{requestId}), branch('input.cancel',['requestId'],{requestId}),
  branch('annotation.show',['requestId','source','layerId','objects'],{requestId,layerId,source:computerSourceSchema,objects:{type:'array',items:computerAnnotationShapeSchema},canvas:annotationCanvas,durationMs:{anyOf:[integer,{type:'null'}]},controlSessionId}),
  branch('annotation.update',['layerId','expectedVersion'],{requestId,layerId,expectedVersion:integer,source:computerSourceSchema,objects:{type:'array',items:computerAnnotationShapeSchema},canvas:{anyOf:[annotationCanvas,{type:'null'}]},durationMs:{anyOf:[integer,{type:'null'}]}}),
  branch('annotation.status',[],{layerId}), branch('annotation.clear',[],{layerId,requestId}),
  branch('annotation.track.start',['requestId','source','layerId','targets','taskId'],{requestId,layerId,source:computerSourceSchema,targets:{type:'array',minItems:1,items:computerTrackingTargetSchema},canvas:trackingCanvas,backend:{enum:['kcf','template']},rateHz:{type:'number',exclusiveMinimum:0},taskId:text,expiresAt:{anyOf:[{type:'string',format:'date-time'},{type:'null'}]}}),
  branch('annotation.track.status',['trackingId'],{trackingId}), branch('annotation.track.stop',['trackingId'],{trackingId})
];
const fraction = { type: "number", minimum: 0, maximum: 1 };
const demoPoint = { x: fraction, y: fraction };
const cue = (type, fields) => exact({ type: { const: type }, atMs: integer, durationMs: { ...integer, minimum: 100 }, ...fields });
export const demoExportRequest = branch("recording.export", ["recordingId", "sourceRecordingId", "format"], {
  recordingId: uploadId, sourceRecordingId: uploadId, permanent: bool,
  format: { type: "string", enum: ["mp4", "webp", "gif"] },
  fileIndex: { ...integer, default: 0, description: "Zero-based index in the completed recording.status files array." },
  fromMs: { ...integer, default: 0, description: "Offset within the selected file, before changing speed." },
  durationMs: { ...integer, minimum: 100, description: "Source duration in milliseconds. Defaults to the rest of the segment." },
  speed: { type: "number", minimum: 0.25, maximum: 4, default: 1 },
  fps: { type: "integer", minimum: 1, maximum: 60 },
  maxWidth: { type: "integer", minimum: 160, maximum: 1920 },
  timeline: { type: "array", maxItems: 48,
    description: "Times in output milliseconds. Coordinates are fractions of the source frame from top left. Focus zooms in and back out. Cursor moves to x,y and clicks at the end.",
    items: { anyOf: [
      cue("caption", { text: { type: "string", minLength: 1, maxLength: 160, pattern: "\\S" } }),
      cue("focus", { ...demoPoint, zoom: { type: "number", minimum: 1, maximum: 4 } }),
      cue("highlight", { ...demoPoint, width: fraction, height: fraction }),
      cue("cursor", { ...demoPoint, fromX: fraction, fromY: fraction, click: bool })
    ] } }
});
demoExportRequest.description = "Export a recorded window or desktop with a timed demo timeline. Use a fresh recordingId and poll recording.status until completed. Read the output with file.read.";

export const computerRequestSchema = { description: [
  demoExportRequest.description,
  "Agent calls, including reads and receipt queries, must identify the calling Agent type and session ID and supply body.intent: a short, user-readable reason for this call.",
  'Start with control.begin for a first frame or submit input.perform directly. Reserve screen.capture for separate observations. Keep displayId and layoutRevision while the layout is stable. Use the pixels of the image you inspected. Reuse its complete source, including imageView when present, or use frameId, imageItemId and any imageView when the target input.perform contract supports that reference. Refresh the observation if the target, layout or cached frame changes.',
  'Use input.perform for short input. Put actions already determined from the current, readable state in one ordered batch. If a value or target needed for a decision is unclear, capture that area again before acting on it. Use task-specific rules or local computation when available. Agent batches include a frame by default. Set captureAfter: false to skip it, or captureAfter: {waitMs} to release input and wait for the observed area to change in the same request. Use captureAfter.source to watch a separate previously captured region. Check capture.state when no fresh image is returned. For a drag, batch press, move, optional wait and release.',
  'Computer control requires an Agent adapter type and session ID. Supply x-rabiroute-agent-type and x-rabiroute-session-id, or send agentType and id together in the JSON body. Unresolved identities can operate and are displayed as Unknown Agent. Observation and cleanup can use the original access rules.',
  'Agent inputs automatically join shared desktop control. Reuse capture.source for the next batch. Leave with control.end or allow idle expiry. After user exit, automatic entry pauses for 30 seconds. A deliberate control.begin can enter sooner.',
  'Use windows.inspect with a windowId and pid from windows.list to read accessible controls. Filter by name or role. Read value, text, selected or toggleState to confirm a result. For custom-drawn content without accessible controls, observe the window with screen.capture.',
  'Choose input.perform for foreground desktop keys and pointer, input.background for messages addressed to one Windows window or descendant, or input.gamepad for a separate Xbox-compatible controller. Background messages do not move the global pointer or change focus. Posted messages do not confirm application behavior. The controller uses its own player device, returns to neutral between batches, and can be closed with input.gamepad.close. Ask the game to assign the controller to its second player.',
  'Read completedActions, controlCleanup and returnState to verify input and cleanup. Confirm the intended UI change separately, using the returned or a fresh capture. Check completedActions if a conflicting gesture interrupts the batch. When the outcome is uncertain, query input.status with the original requestId before deciding whether another input is needed.',
  'For Windows replay, use input.status with the original requestId to read operationData and recording. Use recording.status on the same device with recording.recordingId, then read the saved MP4 with the existing file transfer. operationStartedAt and operationEndedAt are Unix milliseconds. Recording startup failure never rejects the input; coverage can report startup-pending or unavailable.',
  'Use recording.start to explicitly record the selected Windows device or the supplied windows.list windowId/pid pairs. Provide recordingId (UUID), endAt and optional startAt and pauses in Unix milliseconds. Use recording.status, recording.pause, recording.resume and recording.stop. Use recording.clip with sourceRecordingId, a new recordingId, startAt and endAt to extract a time range. Set permanent on start/clip or call recording.save; cached files follow recording.retentionDays. Read recording.cache.status for policy and disk use. Download completed segments using file.stat and file.read on the same device.',
  'Use screen.wait with the complete source of an observation. The default waits for pixels to change. Use condition matches-reference with a captured example of the expected state for deterministic confirmation. Use a small stable region and treat only matched as confirmation; not-matched does not mean that the preceding input failed.'
].join('\n'), anyOf: [...computerControlRequestBranches, branch("file.stat", ["path"], fileFields),
  branch("file.read", ["path", "version", "offset"], { ...fileFields, version: text, offset: integer }),
  branch("upload.begin", ["uploadId", "path", "size", "sha256"], { ...fileFields, uploadId, size: { ...integer, maximum: COMPUTER_LIMITS.uploadBytes }, sha256: hash }),
  branch("upload.write", ["uploadId", "offset", "data", "sha256"], { uploadId, offset: integer,
    data: { type: "string", maxLength: COMPUTER_LIMITS.chunkBase64CodeUnits, pattern: "^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$" }, sha256: hash }),
  ...["upload.commit", "upload.status", "upload.abort"].map(action => branch(action, ["uploadId"], { uploadId })),
  branch("displays.list", []),
  branch("windows.list", [], { limit: { description: "The native Windows helper applies Convert.ToInt32 and its 1..200 bound." }, query: { description: "The native Windows helper applies its UTF-16 length bound." },
    parent: exact(windowTarget) }),
  branch("windows.inspect", ["windowId", "pid"], { ...windowTarget,
    name: { type: "string", maxLength: 256, description: "Case-insensitive substring of the accessible name." },
    role: { type: "string", maxLength: 64, description: "UI Automation role, e.g. ComboBox, Text or Edit." },
    limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum matching controls. Default 30. Check truncated before treating a missing control as absent." }
  }),
  branch("windows.activate", ["requestId","windowId","pid"], { requestId, recordingGroupId, ...windowTarget }),
  branch("screen.capture.background", ["windowId","pid"], { ...windowTarget, maxWidth: { type: "integer", minimum: 1, maximum: 3840 },
    receiverWindowId: { ...text, description: "Optional child receiver whose client coordinates to map to the unchanged full-window preview. A confirmed mapping is returned in source.previewClient." }
  }),
  branch("recording.start", ["recordingId", "endAt"], {
    recordingId: uploadId, startAt: integer, endAt: integer, permanent: bool, purpose: { const: "operation-group" },
    fps: { type: "integer", minimum: 1, maximum: 60 },
    windows: { type: "array", maxItems: 8, items: exact(windowTarget) },
    pauses: { type: "array", maxItems: 32, items: exact({ startAt: integer, endAt: integer }) }
  }),
  branch("recording.cache.status", []),
  demoExportRequest,
  branch("recording.clip", ["recordingId", "sourceRecordingId", "startAt", "endAt"], {
    recordingId: uploadId, sourceRecordingId: uploadId, startAt: integer, endAt: integer, permanent: bool
  }),
  ...["recording.pause", "recording.resume", "recording.stop", "recording.save"].map(action => branch(action, ["recordingId"], { recordingId: uploadId })),
  branch("recording.status", [], { recordingId: uploadId, previewAt: { ...integer,
    description: "Optional Unix time in milliseconds for a small JPEG preview of the saved MP4 segment." } }),
  branch("screen.wait", ["source"], {
    source: screenWaitSource,
    waitMs: { ...screenWaitMs, description: "Wait up to this many milliseconds in the same capture scope. Default 2500. Unchanged, not-matched and cancelled results omit the image." },
    condition: screenWaitCondition
  }),
  branch("screen.capture", [], { ...computerCaptureFields, source: computerSourceSchema, controlSessionId,
    desktopVideoOffer: exact({ sdp: { type: "string", maxLength: 60000 }, fps: { type: "integer", minimum: 1, maximum: 60 } }),
    desktopStream: { description: "For the active desktop video participant. Open, read ordered fragmented MP4 chunks or close the original stream.", anyOf: [
      exact({ action: { const: "open" }, streamId: uploadId, fps: { type: "integer", minimum: 1, maximum: 60 } }),
      exact({ action: { const: "read" }, streamId: uploadId, sequence: { type: "integer", minimum: 0 } }),
      exact({ action: { const: "close" }, streamId: uploadId })
    ] },
    desktopImageFormat: { const: "jpeg", description: "Prefer a JPEG frame for WebGUI desktop viewing. Older nodes may return PNG." },
    desktopVideoMetadata: { ...bool, description: "For a negotiated WebGUI video session, omit image bytes while the capture source still matches the live video." },
    desktopPreviousFrameHash: { ...hash, description: "For WebGUI desktop viewing, omit the image when it matches this previously received frame." },
    captureSpec: { type: "object", properties: computerCaptureFields, additionalProperties: false },
    maxWidth: { type: "integer", minimum: 1, maximum: 3840, description: "An output width cap that only downsizes the capture. Omit it to preserve native pixels for any scope. Select a smaller width when the PNG or pixel budget is exceeded." } })
] };
const bounds = exact({ x: { type: "integer" }, y: { type: "integer" }, width: { type: "integer" }, height: { type: "integer" } });
const windowSummary = exact({ windowId: text, pid: integer, title: text, minimized: bool, bounds });
const clientExtent = { type: "integer", minimum: 0 };
export const computerResponseSchema = { anyOf: [
  { type: 'object', required: ['layoutRevision','displays','foregroundDisplayId'], properties: { layoutRevision: text, foregroundDisplayId: text,
    displays: { type: 'array', items: { type: 'object', required: ['displayId','name','primary','nativeBounds','workArea','scale'], properties: {displayId:text,name:text,primary:bool,nativeBounds:bounds,workArea:bounds,scale:{type:'number',exclusiveMinimum:0}},additionalProperties:false } } }, additionalProperties:false },
  exact({ path: text, size: integer, version: text, chunkBytes: { const: COMPUTER_LIMITS.chunkBytes } }),
  exact({ path: text, version: text, offset: integer, nextOffset: integer, size: integer, eof: bool, data: text, sha256: hash }),
  exact({ uploadId, path: text, size: integer, sha256: hash, offset: integer, state: { enum: ["uploading", "committed", "aborted"] } }),
  exact({ uploadId, state: { const: "absent" } }),
  exact({ controls: { type: "array", items: { type: "object", required: ["role", "name", "enabled", "patterns"], additionalProperties: false,
    properties: { role: text, name: { type: "string" }, enabled: bool, patterns: { type: "array", items: text },
      value: { type: "string" }, text: { type: "string" }, selected: bool, selectedName: { type: "string" }, toggleState: text }
  } }, truncated: bool, visited: integer }),
  exact({ windows: { type: "array", items: { ...windowSummary,
    properties: { ...windowSummary.properties, clientWidth: clientExtent, clientHeight: clientExtent } } }, truncated: bool }),
  { type: "object", required: ["mimeType", "width", "height", "bounds", "capturedAt", "data"], additionalProperties: true, properties: { frameId: text, source: computerSourceSchema, desktopVideoAnswer: exact({ sdp: text }), desktopVideoMetadataSupported: bool, desktopVideoMetadata: bool, desktopFrameHash: hash, desktopFrameUnchanged: bool, mimeType: { enum: ["image/png", "image/jpeg"] }, width: { ...integer, minimum: 1 }, height: { ...integer, minimum: 1 }, bounds, capturedAt: text, data: text } },
  exact({ state: { const: "streaming" }, streamId: uploadId, mimeType: { const: "video/mp4" }, source: computerSourceSchema, width: integer, height: integer }),
  exact({ state: { const: "chunk" }, streamId: uploadId, sequence: integer, data: { type: "string" }, eof: bool }),
  exact({ state: { const: "closed" }, streamId: uploadId }),
  exact({layers:{type:"array",items:{type:"object",required:["layerId","state"],properties:{layerId,state:text,version:integer},additionalProperties:true}}}),
  { type: "object", required: ["state"], properties: { status: text, state: text, requestId, controlSessionId, layerId, trackingId }, additionalProperties: true }
] };
function freeze(value) { if (value && typeof value === "object" && !Object.isFrozen(value)) { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } }
for (const value of [terminalIdSchema, terminalRequestSchema, terminalSnapshotSchema, terminalListSchema, terminalEventSchema, terminalReadSchema, computerRequestSchema, computerResponseSchema]) freeze(value);

function computerRequestSchemaForDefinitionImpl(definition) {
  const schema=structuredClone(computerRequestSchema);
  for (const action of schema.anyOf) {
    action.properties.intent = { type: "string", maxLength: 240, pattern: "\\S",
      description: "Required for Agent calls. Describe the purpose of this call in one short sentence, for example: Check whether the screen recording finished. Omit credentials and sensitive values." };
  }
  const visit=node=>{
    if(!node||typeof node!=="object")return;
    const action=node.properties?.action?.const??(node.properties?.action?.enum?.length===1?node.properties.action.enum[0]:undefined);
    if(action)for(const [name,path]of Object.entries(definition.actions[action]?.inputSettings??{})){
      let selected=definition.validationSchema;
      for(const key of String(path).split("."))selected=selected?.properties?.[key];
      if(!selected)throw new TypeError("Invalid input settings binding: "+action+"."+name);
      node.properties[name]=structuredClone(selected);
    }
    for(const value of Object.values(node))if(value&&typeof value==="object")if(Array.isArray(value))value.forEach(visit);else visit(value);
  };
  visit(schema);return schema;
}
export const computerRequestSchemaForDefinition = computerRequestSchemaForDefinitionImpl;
