import { describe, expect, test } from 'bun:test';

import { createRestService } from './rest-service.js';

type RecordedCall = { method: string; url: string; body: unknown; auth: string | null };

const jsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A fetch double whose responder maps `${METHOD} ${pathname}` (no query) to a Response. */
const makeFetch = (
  responder: (method: string, pathname: string, search: string, call: RecordedCall) => Response,
) => {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input.toString();
    const url = new URL(rawUrl);
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const call: RecordedCall = {
      method,
      url: rawUrl,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: headers.get('Authorization'),
    };
    calls.push(call);
    return responder(method, url.pathname, url.search, call);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
};

const baseOptions = (fetchImpl: typeof fetch) => ({
  baseUrl: 'http://cloud.internal:8787',
  token: 'tok-123',
  fetchImpl,
});

describe('createRestService', () => {
  test('forwards the bearer token on every request', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(200, { projects: [], total: 0 }));
    const service = createRestService(baseOptions(fetchImpl));
    await service.listProjects();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.auth === 'Bearer tok-123')).toBe(true);
  });

  test('addTask maps quickAdd to input and nests the rest under props', async () => {
    const { fetchImpl, calls } = makeFetch((method, pathname) => {
      if (method === 'POST' && pathname === '/v1/tasks') {
        return jsonResponse(201, { task: { id: 't1', title: 'Buy milk', status: 'inbox' } });
      }
      throw new Error(`unexpected ${method} ${pathname}`);
    });
    const service = createRestService(baseOptions(fetchImpl));
    const task = await service.addTask({ quickAdd: 'Buy milk #shopping', priority: 'high' });
    expect(task.id).toBe('t1');
    expect(calls[0].body).toEqual({ input: 'Buy milk #shopping', props: { priority: 'high' } });
  });

  test('addTask with explicit title omits the input field', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(201, { task: { id: 't2', title: 'A' } }));
    const service = createRestService(baseOptions(fetchImpl));
    await service.addTask({ title: 'A', projectId: 'p1' });
    expect(calls[0].body).toEqual({ title: 'A', props: { projectId: 'p1' } });
  });

  test('updateTask sends a flat PATCH body without the id', async () => {
    const { fetchImpl, calls } = makeFetch((method, pathname) => {
      if (method === 'PATCH' && pathname === '/v1/tasks/t1') {
        return jsonResponse(200, { task: { id: 't1', title: 'New', status: 'next' } });
      }
      throw new Error(`unexpected ${method} ${pathname}`);
    });
    const service = createRestService(baseOptions(fetchImpl));
    await service.updateTask({ id: 't1', title: 'New', status: 'next' });
    expect(calls[0].method).toBe('PATCH');
    expect(calls[0].body).toEqual({ title: 'New', status: 'next' });
  });

  test('completeTask posts to the complete action', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(200, { task: { id: 't1', status: 'done' } }));
    const service = createRestService(baseOptions(fetchImpl));
    const task = await service.completeTask('t1');
    expect(task.status).toBe('done');
    expect(calls[0]).toMatchObject({ method: 'POST' });
    expect(calls[0].url).toContain('/v1/tasks/t1/complete');
  });

  test('deleteTask fetches the entity first, then issues DELETE', async () => {
    const { fetchImpl, calls } = makeFetch((method, pathname) => {
      if (method === 'GET' && pathname === '/v1/tasks/t1') {
        return jsonResponse(200, { task: { id: 't1', title: 'Doomed' } });
      }
      if (method === 'DELETE' && pathname === '/v1/tasks/t1') {
        return jsonResponse(200, { ok: true });
      }
      throw new Error(`unexpected ${method} ${pathname}`);
    });
    const service = createRestService(baseOptions(fetchImpl));
    const task = await service.deleteTask('t1');
    expect(task.title).toBe('Doomed');
    expect(calls.map((c) => c.method)).toEqual(['GET', 'DELETE']);
  });

  test('restoreTask rejects (unsupported by the cloud API)', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse(200, {}));
    const service = createRestService(baseOptions(fetchImpl));
    await expect(service.restoreTask('t1')).rejects.toThrow(/not supported/i);
  });

  test('maps a 404 response to a not_found error', async () => {
    const { fetchImpl } = makeFetch(() => jsonResponse(404, { error: 'Task not found' }));
    const service = createRestService(baseOptions(fetchImpl));
    await expect(service.getTask({ id: 'missing' })).rejects.toThrow('Task not found');
  });

  test('listTasks sweeps pages then filters, sorts and paginates client-side', async () => {
    const all = [
      { id: 'a', title: 'Alpha', status: 'next', projectId: 'p1', priority: 'low', updatedAt: '2026-01-01' },
      { id: 'b', title: 'Bravo', status: 'done', projectId: 'p1', priority: 'urgent', updatedAt: '2026-01-02' },
      { id: 'c', title: 'Charlie', status: 'next', projectId: 'p2', priority: 'high', updatedAt: '2026-01-03' },
      { id: 'd', title: 'Delta', status: 'next', projectId: 'p1', priority: 'medium', updatedAt: '2026-01-04' },
    ];
    const { fetchImpl, calls } = makeFetch((method, pathname, search) => {
      if (method === 'GET' && pathname === '/v1/tasks') {
        const params = new URLSearchParams(search);
        const offset = Number(params.get('offset') ?? '0');
        const limit = Number(params.get('limit') ?? '1000');
        const page = all.slice(offset, offset + limit);
        return jsonResponse(200, { tasks: page, total: all.length });
      }
      throw new Error(`unexpected ${method} ${pathname}`);
    });
    // pageSize=2 forces multiple sweeps across the 4-task set.
    const service = createRestService({ ...baseOptions(fetchImpl), pageSize: 2 });

    const result = await service.listTasks({
      status: 'next',
      projectId: 'p1',
      sortBy: 'priority',
      sortOrder: 'desc',
    });

    // 'next' + p1 => a (low) and d (medium); desc priority => d before a.
    expect(result.map((t) => t.id)).toEqual(['d', 'a']);
    // all=1 is always set; multiple pages were swept.
    expect(calls.length).toBe(2);
    expect(calls[0].url).toContain('all=1');
  });

  test('listTasks applies offset/limit after filtering', async () => {
    const all = [
      { id: 'a', title: 'A', status: 'next', updatedAt: '1' },
      { id: 'b', title: 'B', status: 'next', updatedAt: '2' },
      { id: 'c', title: 'C', status: 'next', updatedAt: '3' },
    ];
    const { fetchImpl } = makeFetch(() => jsonResponse(200, { tasks: all, total: all.length }));
    const service = createRestService(baseOptions(fetchImpl));
    const result = await service.listTasks({ sortBy: 'updatedAt', sortOrder: 'asc', offset: 1, limit: 1 });
    expect(result.map((t) => t.id)).toEqual(['b']);
  });
});
