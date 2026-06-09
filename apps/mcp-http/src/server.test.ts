import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { createRequestHandler, type McpHttpConfig } from './server.js';

type MockCloud = { server: Server; url: string; seenAuth: string[] };

const readBody = (req: import('node:http').IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
    });
    req.on('end', () => resolve(data));
  });

const listen = (server: Server): Promise<number> =>
  new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });

const startMockCloud = async (): Promise<MockCloud> => {
  const seenAuth: string[] = [];
  const server = createServer(async (req, res) => {
    seenAuth.push(req.headers.authorization ?? '');
    const url = new URL(req.url ?? '/', 'http://localhost');
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && url.pathname === '/v1/tasks') {
      json(200, { tasks: [{ id: 't1', title: 'Proxied task', status: 'next' }], total: 1 });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/tasks') {
      const body = JSON.parse((await readBody(req)) || '{}');
      json(201, { task: { id: 't2', title: body.title ?? 'untitled', status: 'inbox' } });
      return;
    }
    json(404, { error: 'not found' });
  });
  const port = await listen(server);
  return { server, url: `http://127.0.0.1:${port}`, seenAuth };
};

const startProxy = async (cloudUrl: string): Promise<{ server: Server; url: string }> => {
  const config: McpHttpConfig = {
    host: '127.0.0.1',
    port: 0,
    cloudUrl,
    readonly: false,
    mcpPath: '/mcp',
    serverName: 'mindwtr-mcp-http-test',
    serverVersion: '0.0.0',
  };
  const server = createServer(createRequestHandler(config));
  const port = await listen(server);
  return { server, url: `http://127.0.0.1:${port}` };
};

const closeServer = (server: Server): Promise<void> =>
  new Promise((resolve) => server.close(() => resolve()));

let cloud: MockCloud;
let proxy: { server: Server; url: string };

beforeAll(async () => {
  cloud = await startMockCloud();
  proxy = await startProxy(cloud.url);
});

afterAll(async () => {
  await closeServer(proxy.server);
  await closeServer(cloud.server);
});

const connectClient = async (token: string): Promise<Client> => {
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${proxy.url}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
};

describe('mcp-http server', () => {
  test('GET /health returns ok', async () => {
    const res = await fetch(`${proxy.url}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  test('rejects MCP requests without a bearer token', async () => {
    const res = await fetch(`${proxy.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toBe('Bearer');
  });

  test('initialize + tools/list exposes the Mindwtr tools', async () => {
    const client = await connectClient('user-token');
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toContain('mindwtr_list_tasks');
    expect(names).toContain('mindwtr_add_task');
    await client.close();
  });

  test('tools/call proxies to the cloud and forwards the bearer token', async () => {
    const before = cloud.seenAuth.length;
    const client = await connectClient('user-token');
    const result = (await client.callTool({
      name: 'mindwtr_list_tasks',
      arguments: {},
    })) as { content: Array<{ type: string; text: string }> };
    const payload = JSON.parse(result.content[0].text);
    expect(payload.tasks).toHaveLength(1);
    expect(payload.tasks[0].id).toBe('t1');
    expect(cloud.seenAuth.slice(before)).toContain('Bearer user-token');
    await client.close();
  });
});
