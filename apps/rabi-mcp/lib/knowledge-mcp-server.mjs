import packageMetadata from '../package.json' with { type: 'json' };
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema, ListResourcesRequestSchema, ReadResourceRequestSchema, McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { KnowledgePolicyError } from './knowledge-tools.mjs';
import { compactManagerReceiptMedia } from '../../rabi-agent/lib/operation-result.mjs';
import { OperationSdkError } from '../../rabi-agent/lib/operation-sdk.mjs';
import { COMPUTER_HANDOFF_URI, COMPUTER_HANDOFF_MIME, computerHandoffTool, computerHandoffHtml } from './computer-handoff.mjs';

const safeFailure = () => ({
  isError: true,
  content: [{ type: 'text', text: 'Knowledge operation failed or was rejected. Check the allowed tool, arguments and permissions. Do not automatically retry a state-changing request.' }]
});

/** MCP is a protocol adapter, not an authorization or business-state owner. */
export function createKnowledgeMcpServer({ tools, readHandoff } = {}) {
  if (typeof tools?.list !== 'function' || typeof tools?.call !== 'function') {
    throw new TypeError('A knowledge tools object is required.');
  }
  const server = new Server({ name: 'rabiroute', version: packageMetadata.version }, { capabilities: { tools: {}, ...(readHandoff ? { resources: {} } : {}) }, instructions: 'Use Rabi list_threads and read_thread directly when checking other Agent sessions. For other Rabi operations, start with rabi_categories or rabi_search, then rabi_describe for input sources and rabi_call using the same structured input as CLI. Categories are navigation. Keep the original request identity and inspect actual receipts for uncertain results.' });
  if (readHandoff) {
    const resource = { uri: COMPUTER_HANDOFF_URI, name: 'Rabi computer handoff', mimeType: COMPUTER_HANDOFF_MIME };
    server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [resource] }));
    server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
      if (params.uri !== resource.uri && params.uri !== 'ui://rabiroute/computer-handoff/v1.html') throw new McpError(ErrorCode.InvalidParams, 'Unknown Rabi resource.');
      return { contents: [{ uri: params.uri, mimeType: resource.mimeType, text: computerHandoffHtml }] };
    });
  }
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    try { return { tools: [...tools.list().map(({ name, description, inputSchema, readOnly }) => ({
      name,
      description: `${description || 'Access Rabi Manager knowledge under the configured role and write policy.'} Annotations describe behavior only; they do not grant permission.`,
      inputSchema,
      annotations: {
        readOnlyHint: readOnly === true,
        destructiveHint: readOnly !== true,
        // A stateful read can update timestamps; no blanket idempotency claim.
        idempotentHint: readOnly === true,
        openWorldHint: true
      }
    })), ...(readHandoff ? [computerHandoffTool] : [])] }; } catch {
      throw new McpError(ErrorCode.InternalError, 'Knowledge tool catalog is unavailable.');
    }
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, context) => {
    const execute = async () => {
    try {
      if (readHandoff && request.params.name === computerHandoffTool.name) {
        const result = await readHandoff(request.params.arguments ?? {}, context.signal);
        const content = [{ type: 'text', text: JSON.stringify(result) }];
        if (result.ok) content.push({ type: 'text', text: result.markdown });
        return { isError: !result.ok, structuredContent: result, content };
      }
      // The contract owns operation validation and the user's configured policy.
      const receipt = await tools.call(request.params.name, request.params.arguments ?? {}, { signal: context.signal });
      if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return safeFailure();
      const publicReceipt = compactManagerReceiptMedia(receipt);
      const media = publicReceipt === receipt ? [] : receipt.media;
      return {
        isError: receipt.ok !== true || receipt.uncertain === true,
        content: [{ type: 'text', text: JSON.stringify(publicReceipt) }, ...media.map(({ mimeType, data }) => ({ type: 'image', mimeType, data }))],
        structuredContent: publicReceipt
      };
    } catch (error) {
      if (error instanceof KnowledgePolicyError) return { isError: true, content: [{ type: 'text', text: error.message }] };
      if (error instanceof OperationSdkError) {
        const failure = { ok: false, statusCode: error.receipt?.statusCode, error: error.details ?? { message: error.message } };
        return { isError: true, content: [{ type: 'text', text: JSON.stringify(failure) }], structuredContent: failure };
      }
      // Never forward exception messages/stacks, arguments, credentials or request bodies.
      return safeFailure();
    }
    };
    return tools.observeCall ? tools.observeCall(request.params.name, request.params.arguments ?? {}, execute) : execute();
  });
  return server;
}

/** The caller owns shutdown via server.close(); stdout is reserved for SDK frames. */
export async function startKnowledgeMcpStdio(options) {
  const server = createKnowledgeMcpServer(options);
  try {
    await server.connect(new StdioServerTransport());
    return server;
  } catch {
    await server.close().catch(() => {});
    throw new Error('Knowledge MCP stdio startup failed.');
  }
}
