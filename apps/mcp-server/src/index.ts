#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { logError } from './log.js';
import { createService, type MindwtrService } from './service.js';
import { registerMindwtrTools } from './tools.js';

export { registerMindwtrTools } from './tools.js';

export const parseArgs = (argv: string[]) => {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg || !arg.startsWith('--')) continue;
    const keyValue = arg.slice(2);
    const equalsIndex = keyValue.indexOf('=');
    if (equalsIndex > 0) {
      const key = keyValue.slice(0, equalsIndex);
      const value = keyValue.slice(equalsIndex + 1);
      if (key) {
        flags[key] = value;
      }
      continue;
    }
    const key = keyValue;
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
};

export const parseBooleanFlag = (value: string | boolean | undefined): boolean | undefined => {
  if (value === undefined) return undefined;
  if (typeof value === 'boolean') return value;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') return true;
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') return false;
  return true;
};

export const resolveServerModeFlags = (flags: Record<string, string | boolean>) => {
  const allowWrite = parseBooleanFlag(flags.write) ?? false;
  const explicitReadonly = parseBooleanFlag(flags.readonly);
  const keepAlive = !((parseBooleanFlag(flags.nowait) ?? false) || (parseBooleanFlag(flags.noWait) ?? false));
  return {
    allowWrite,
    readonly: explicitReadonly ?? !allowWrite,
    keepAlive,
  };
};

const attachLifecycleHandlers = (service: MindwtrService) => {
  const closeService = () => {
    void service.close().catch((error) => {
      logError('Failed to close database connection', error);
    });
  };

  process.on('exit', () => {
    closeService();
  });
  process.on('SIGINT', () => {
    closeService();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    closeService();
    process.exit(0);
  });
};

export async function startMcpServer(argv: string[] = process.argv.slice(2)) {
  const flags = parseArgs(argv);

  const dbPath = typeof flags.db === 'string' ? flags.db : undefined;
  const { readonly, keepAlive } = resolveServerModeFlags(flags);

  const service = createService({ dbPath, readonly });
  attachLifecycleHandlers(service);

  const server = new McpServer({
    name: 'mindwtr-mcp-server',
    version: '0.1.0',
  });

  registerMindwtrTools(server, service, readonly);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  if (keepAlive) {
    process.stdin.resume();
    process.stdin.on('end', () => process.exit(0));
    setInterval(() => {}, 1 << 30);
  }
}

if (import.meta.main) {
  startMcpServer().catch((error) => {
    logError('Failed to start server', error);
    process.exit(1);
  });
}
