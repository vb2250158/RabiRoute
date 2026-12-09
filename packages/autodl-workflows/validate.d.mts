export function isAssetReference(value: unknown): value is {assetId: string};
export function isAutodlMediaInput(value: unknown, kind: string): boolean;
export function validateAutodlInputs(row: {input_rules: Record<string, unknown>}, inputs: Record<string, unknown>,
  acceptMediaInput?: (value: unknown, kind: string) => boolean): Record<string, unknown>;
