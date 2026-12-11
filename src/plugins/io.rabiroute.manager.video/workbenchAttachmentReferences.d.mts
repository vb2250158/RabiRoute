export type AttachmentReference = {
  key?: string;
  name?: string;
  parameterName?: string;
  projectPath?: string;
};

export type AttachmentVariable = { name: string; value: unknown };

export const canvasParameterNamePattern: RegExp;

export function findAttachmentMentions(text: string): IterableIterator<RegExpExecArray>;

export function attachmentMention(file: AttachmentReference): string;

export function replaceLegacyParameterMentions(prompt: string, names: Set<string>): string;

export function resolveAttachmentMentions(
  prompt: string,
  attachments: AttachmentReference[],
  variables: AttachmentVariable[]
): { text: string; namedFiles: Set<string> };
