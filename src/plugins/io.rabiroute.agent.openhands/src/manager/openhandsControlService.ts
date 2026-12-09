import { getOpenHandsStatus, type OpenHandsScanOptions } from "../agentAdapters/openhandsManagerApi.js";
import { OpenHandsAgentServerClient } from "../openhandsAgentServer.js";
import { OPENHANDS_DEFAULT_BASE_URL, normalizeBaseUrl, openHandsNextStep } from "../openhandsContract.js";
import { collectOpenHandsForms } from "../agentAdapters/openhandsManagerApi.js";

/**
 * Owns the read-only Manager-side status and health actions for OpenHands.
 *
 * There is deliberately no install or login action: OpenHands is a separate
 * service whose installation needs Node 24 + uv, Docker, or a remote deployment.
 * The card shows the exact command instead of running a global install on the
 * user's behalf.
 */

export type OpenHandsHealth = {
  ok: boolean;
  checkedAt: string;
  baseUrl: string;
  detail: string;
  triState: ReturnType<typeof openHandsNextStep>;
};

export type OpenHandsControlDependencies = Readonly<{
  env?: NodeJS.ProcessEnv;
  status?: (options?: OpenHandsScanOptions) => Promise<Record<string, unknown>>;
  createClient?: (options: OpenHandsScanOptions) => OpenHandsAgentServerClient;
}>;

export class OpenHandsControlService {
  constructor(private readonly dependencies: OpenHandsControlDependencies = {}) {}

  private env(): NodeJS.ProcessEnv {
    return this.dependencies.env ?? process.env;
  }

  private baseUrl(options: OpenHandsScanOptions = {}): string {
    return normalizeBaseUrl(options.openhandsBaseUrl?.trim() || this.env().OPENHANDS_BASE_URL || OPENHANDS_DEFAULT_BASE_URL);
  }

  private client(options: OpenHandsScanOptions = {}): OpenHandsAgentServerClient {
    if (this.dependencies.createClient) return this.dependencies.createClient(options);
    return new OpenHandsAgentServerClient({
      baseUrl: this.baseUrl(options),
      apiKey: options.openhandsSessionApiKey?.trim() || this.env().OPENHANDS_SESSION_API_KEY || "",
      timeoutMs: 5_000
    });
  }

  async status(options: OpenHandsScanOptions = {}): Promise<Record<string, unknown>> {
    return (this.dependencies.status ?? getOpenHandsStatus)(options);
  }

  /** One `/alive` probe. Never throws, never lists sessions, never sends a prompt. */
  async health(options: OpenHandsScanOptions = {}): Promise<OpenHandsHealth> {
    const checkedAt = new Date().toISOString();
    let baseUrl = OPENHANDS_DEFAULT_BASE_URL;
    try {
      baseUrl = this.baseUrl(options);
    } catch (error) {
      return {
        ok: false,
        checkedAt,
        baseUrl: options.openhandsBaseUrl ?? "",
        detail: error instanceof Error ? error.message : String(error),
        triState: openHandsNextStep(collectOpenHandsForms({ env: this.env(), service: false }))
      };
    }
    const alive = await this.client(options).alive();
    return {
      ok: alive.healthy,
      checkedAt,
      baseUrl,
      detail: alive.detail,
      triState: openHandsNextStep(collectOpenHandsForms({ env: this.env(), service: alive.healthy }))
    };
  }
}

export function createOpenHandsControlService(dependencies: OpenHandsControlDependencies = {}): OpenHandsControlService {
  return new OpenHandsControlService(dependencies);
}
