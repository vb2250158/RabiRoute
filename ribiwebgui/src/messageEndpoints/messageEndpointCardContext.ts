import type { MessageAdapterScanResult } from "../types";

export type MessageEndpointCardContext = Readonly<{
  messageEndpointType: string;
  routeId: string;
  instanceId?: string;
  active?: boolean;
  loginRequested?: boolean;
  scan?: MessageAdapterScanResult;
  scanError?: string;
  scanLoading?: boolean;
  refreshScan?: () => void | Promise<void>;
  guidedSetup?: boolean;
  connectionReady?: () => void | Promise<void>;
}>;
