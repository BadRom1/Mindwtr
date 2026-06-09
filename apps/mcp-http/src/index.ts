#!/usr/bin/env bun
import { startMcpHttpServer, type McpHttpConfig } from './server.js';

const parseArgs = (argv: string[]): Record<string, string | boolean> => {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg || !arg.startsWith('--')) continue;
    const keyValue = arg.slice(2);
    const equalsIndex = keyValue.indexOf('=');
    if (equalsIndex > 0) {
      flags[keyValue.slice(0, equalsIndex)] = keyValue.slice(equalsIndex + 1);
      continue;
    }
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      flags[keyValue] = next;
      i += 1;
    } else {
      flags[keyValue] = true;
    }
  }
  return flags;
};

const parseBool = (value: string | boolean | undefined, fallback: boolean): boolean => {
  if (value === undefined) return fallback;
  if (typeof value === 'boolean') return value;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
};

const resolveConfig = (argv: string[], env: NodeJS.ProcessEnv): McpHttpConfig => {
  const flags = parseArgs(argv);

  const cloudUrl = (typeof flags.cloudUrl === 'string' ? flags.cloudUrl : undefined)
    ?? env.MINDWTR_CLOUD_URL;
  if (!cloudUrl) {
    throw new Error('MINDWTR_CLOUD_URL (or --cloudUrl) is required: the base URL of the Mindwtr Cloud API to proxy.');
  }

  const portRaw = (typeof flags.port === 'string' ? flags.port : undefined) ?? env.PORT;
  const port = portRaw ? Number(portRaw) : 8788;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid port: ${portRaw}`);
  }

  const host = (typeof flags.host === 'string' ? flags.host : undefined) ?? env.HOST ?? '0.0.0.0';
  const mcpPath = (typeof flags.path === 'string' ? flags.path : undefined)
    ?? env.MINDWTR_MCP_HTTP_PATH ?? '/mcp';
  const readonly = parseBool(flags.readonly, parseBool(env.MINDWTR_CLOUD_MCP_READONLY, false));

  return {
    host,
    port,
    cloudUrl: cloudUrl.replace(/\/+$/, ''),
    readonly,
    mcpPath: mcpPath.startsWith('/') ? mcpPath : `/${mcpPath}`,
    serverName: 'mindwtr-mcp-http',
    serverVersion: '0.1.0',
  };
};

export { resolveConfig };

if (import.meta.main) {
  try {
    startMcpHttpServer(resolveConfig(process.argv.slice(2), process.env));
  } catch (error) {
    process.stderr.write(`[mindwtr-mcp-http] failed to start: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
