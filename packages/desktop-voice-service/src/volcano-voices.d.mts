export const volcanoVoices: ReadonlyArray<{
  id: string;
  label: string;
  model: string;
  languages: string;
  bidirectional: boolean;
  instruction: boolean;
  emotions: ReadonlyArray<{ id: string; label: string }>;
}>;
