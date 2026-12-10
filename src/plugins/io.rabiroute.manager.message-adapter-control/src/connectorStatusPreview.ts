export const connectorPreviewPath = "/api/message-adapters/connector-preview";
export const reusableConnectorStatuses = ["switch", "setup", "login", "offline", "failed"] as const;
export type ConnectorStatusPreview = typeof reusableConnectorStatuses[number];
export type ConnectorStatusPreviews = Record<string, ConnectorStatusPreview>;

export function isConnectorStatusPreview(value: unknown): value is ConnectorStatusPreview {
  return reusableConnectorStatuses.some(status => status === value);
}
