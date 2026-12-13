type WorkflowNode = {
  kind?: string;
  config?: Record<string, unknown>;
  requirements?: readonly { key?: string }[];
};

export const AGENT_REPLY_ARTIFACT_KEY: 'agent-final-reply';
export const AGENT_REPLY_FILENAME: '最终回复.md';

export function splitDateTime(value: unknown): { local: string; fraction: string; offset: string } | undefined;
export function isCliNode(node?: WorkflowNode): boolean;
export function isSpeechStep(node?: WorkflowNode): boolean;
export function validateSpeechStep(node: WorkflowNode): void;
export function projectResourceRefs(node?: WorkflowNode): { key: string; root: "workbenchProject"; path: string }[];
export function collectsCommandArtifacts(node?: WorkflowNode): boolean;
export function projectAttachmentType(path: string): { kind: "text" | "image" | "audio" | "video"; mime: string } | undefined;
export function producesWorkbenchText(node?: WorkflowNode): boolean;
export function includesAgentReplyArtifact(node?: WorkflowNode, hasOtherProducts?: boolean): boolean;
export function validateGraph(
  graph: { nodes: readonly { id: string }[]; edges: readonly { from: string; to: string }[] },
  definition: { capabilities: Record<string, unknown>; edgeConditions: readonly string[] },
): { order: string[] };
export function resolveLinkedText(
  cards: readonly { id: string; kind: string; text?: string; generated?: boolean }[],
  links: readonly { from: string; to: string }[],
  target: string,
): string;
