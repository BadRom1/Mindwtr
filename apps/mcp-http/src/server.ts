import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { registerMindwtrTools } from 'mindwtr-mcp-server/tools';

import { createRestService } from './rest-service.js';

export type McpHttpConfig = {
  host: string;
  port: number;
  /** Base URL of the Mindwtr Cloud API the proxy forwards to. */
  cloudUrl: string;
  /** When true, write tools reject with a read-only error. */
  readonly: boolean;
  /** Path the MCP endpoint is served on. */
  mcpPath: string;
  serverName: string;
  serverVersion: string;
};

const BEARER_PATTERN = /^Bearer\s+(.+)$/i;

const extractBearerToken = (authorization: string | undefined): string | null => {
  if (!authorization) return null;
  const match = BEARER_PATTERN.exec(authorization.trim());
  const token = match?.[1]?.trim();
  return token ? token : null;
};

const sendJson = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(payload);
};

const jsonRpcError = (status: number, code: number, message: string) => ({
  status,
  body: { jsonrpc: '2.0' as const, error: { code, message }, id: null },
});

/**
 * Build the request handler. Each MCP request is handled statelessly: a fresh
 * {@link McpServer} bound to a per-request {@link createRestService} (carrying the
 * caller's forwarded Bearer token) is connected to a one-shot transport. No token
 * is ever stored by the proxy — the Mindwtr Cloud API remains the sole authority.
 */
export const createRequestHandler = (config: McpHttpConfig) => async (
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> => {
  const method = req.method ?? 'GET';
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const pathname = url.pathname;

  if (method === 'GET' && pathname === '/health') {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname !== config.mcpPath) {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }

  const token = extractBearerToken(req.headers.authorization);
  if (!token) {
    const { status, body } = jsonRpcError(401, -32001, 'Missing or malformed Authorization: Bearer token');
    sendJson(res, status, body, { 'WWW-Authenticate': 'Bearer' });
    return;
  }

  const service = createRestService({ baseUrl: config.cloudUrl, token });
  const server = new McpServer({ name: config.serverName, version: config.serverVersion });
  registerMindwtrTools(server, service, config.readonly);

  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

  const cleanup = () => {
    void transport.close();
    void server.close();
  };
  res.on('close', cleanup);

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res);
  } catch (error) {
    process.stderr.write(`[mindwtr-mcp-http] request failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    if (!res.headersSent) {
      const { status, body } = jsonRpcError(500, -32603, 'Internal server error');
      sendJson(res, status, body);
    } else {
      res.end();
    }
    cleanup();
  }
};

export const startMcpHttpServer = (config: McpHttpConfig): Server => {
  const server = createServer(createRequestHandler(config));

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  server.listen(config.port, config.host, () => {
    process.stderr.write(
      `[mindwtr-mcp-http] listening on http://${config.host}:${config.port}${config.mcpPath} `
        + `→ cloud ${config.cloudUrl} (readonly=${config.readonly})\n`,
    );
  });

  return server;
};
