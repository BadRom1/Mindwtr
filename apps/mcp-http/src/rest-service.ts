import { NotFoundError, ValidationError } from 'mindwtr-mcp-server/errors';
import type {
  AddAreaInput,
  AddProjectInput,
  AddSectionInput,
  AddTaskInput,
  Area,
  GetProjectInput,
  GetSectionInput,
  GetTaskInput,
  ListSectionsInput,
  ListTasksInput,
  MindwtrService,
  Project,
  Section,
  Task,
  TaskRow,
  UpdateAreaInput,
  UpdateProjectInput,
  UpdateSectionInput,
  UpdateTaskInput,
} from 'mindwtr-mcp-server/service-types';

export type RestServiceOptions = {
  /** Base URL of the Mindwtr Cloud API, e.g. `http://mindwtr-cloud.railway.internal:8787`. */
  baseUrl: string;
  /** Bearer token forwarded verbatim on every upstream request. */
  token: string;
  /** Injectable fetch, primarily for tests. Defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Page size when sweeping list endpoints. Defaults to the cloud's max list limit. */
  pageSize?: number;
  /** Hard cap on tasks scanned per `listTasks` call before client-side filtering. */
  maxScan?: number;
};

const DEFAULT_PAGE_SIZE = 1000; // mirrors cloud LIST_MAX_LIMIT default
const DEFAULT_MAX_SCAN = 50_000; // mirrors cloud MAX_ITEMS_PER_COLLECTION default

const PRIORITY_RANK: Record<string, number> = { low: 0, medium: 1, high: 2, urgent: 3 };

const buildError = (status: number, message: string): Error => {
  if (status === 404) return new NotFoundError(message);
  if (status === 400) return new ValidationError(message);
  if (status === 401 || status === 403) {
    return new Error(`Mindwtr Cloud rejected the request (${status}): ${message}`);
  }
  return new Error(`Mindwtr Cloud request failed (${status}): ${message}`);
};

const definedEntries = (input: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
};

const compareTasks = (
  sortBy: NonNullable<ListTasksInput['sortBy']>,
  order: 'asc' | 'desc',
) => {
  const dir = order === 'desc' ? -1 : 1;
  return (a: Task, b: Task): number => {
    let av: string | number;
    let bv: string | number;
    if (sortBy === 'priority') {
      av = PRIORITY_RANK[a.priority ?? ''] ?? -1;
      bv = PRIORITY_RANK[b.priority ?? ''] ?? -1;
    } else {
      av = (a[sortBy] as string | undefined) ?? '';
      bv = (b[sortBy] as string | undefined) ?? '';
    }
    if (av < bv) return -1 * dir;
    if (av > bv) return 1 * dir;
    return 0;
  };
};

export const createRestService = (options: RestServiceOptions): MindwtrService => {
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
  const maxScan = options.maxScan ?? DEFAULT_MAX_SCAN;

  const request = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${options.token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: unknown;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
    }
    if (!res.ok) {
      const message = parsed && typeof parsed === 'object' && parsed !== null && 'error' in parsed
        ? String((parsed as { error: unknown }).error)
        : text || res.statusText;
      throw buildError(res.status, message);
    }
    return parsed as T;
  };

  /** Sweep a paginated list endpoint until every page has been collected. */
  const sweep = async <T>(key: string, basePath: string): Promise<T[]> => {
    const items: T[] = [];
    let offset = 0;
    for (;;) {
      const sep = basePath.includes('?') ? '&' : '?';
      const page = await request<Record<string, unknown>>(
        'GET',
        `${basePath}${sep}limit=${pageSize}&offset=${offset}`,
      );
      const batch = (page[key] as T[] | undefined) ?? [];
      items.push(...batch);
      const total = typeof page.total === 'number' ? page.total : items.length;
      offset += batch.length;
      if (batch.length === 0 || offset >= total || items.length >= maxScan) break;
    }
    return items;
  };

  const encodeId = (id: string) => encodeURIComponent(id);

  const getTaskById = async (id: string): Promise<TaskRow> => {
    const { task } = await request<{ task: TaskRow }>('GET', `/v1/tasks/${encodeId(id)}`);
    return task;
  };

  const findInList = async <T extends { id: string }>(
    key: string,
    path: string,
    id: string,
    label: string,
  ): Promise<T> => {
    const items = await sweep<T>(key, path);
    const found = items.find((item) => item.id === id);
    if (!found) throw new NotFoundError(`${label} not found: ${id}`);
    return found;
  };

  return {
    listTasks: async (input) => {
      const params = new URLSearchParams();
      params.set('all', '1'); // include completed; status is filtered client-side for parity
      if (input.includeDeleted) params.set('deleted', '1');
      if (input.search) params.set('query', input.search);
      const collected = await sweep<Task>('tasks', `/v1/tasks?${params.toString()}`);
      if (collected.length >= maxScan) {
        process.stderr.write(
          `[mindwtr-mcp-http] listTasks scanned the ${maxScan}-task cap before client-side filtering; results may be incomplete\n`,
        );
      }

      let tasks = collected;
      if (input.status && input.status !== 'all') {
        tasks = tasks.filter((task) => task.status === input.status);
      }
      if (input.projectId) {
        tasks = tasks.filter((task) => task.projectId === input.projectId);
      }
      if (input.dueDateFrom) {
        tasks = tasks.filter((task) => typeof task.dueDate === 'string' && task.dueDate >= input.dueDateFrom!);
      }
      if (input.dueDateTo) {
        tasks = tasks.filter((task) => typeof task.dueDate === 'string' && task.dueDate <= input.dueDateTo!);
      }
      if (input.sortBy) {
        tasks = [...tasks].sort(compareTasks(input.sortBy, input.sortOrder ?? 'asc'));
      }
      const start = input.offset ?? 0;
      const end = input.limit !== undefined ? start + input.limit : undefined;
      return tasks.slice(start, end);
    },

    listProjects: async () => sweep<Project>('projects', '/v1/projects'),

    listSections: async (input: ListSectionsInput = {}) => {
      const params = new URLSearchParams();
      if (input.projectId) params.set('projectId', input.projectId);
      if (input.includeDeleted) params.set('deleted', '1');
      const query = params.toString();
      return sweep<Section>('sections', query ? `/v1/sections?${query}` : '/v1/sections');
    },

    listAreas: async () => sweep<Area>('areas', '/v1/areas'),

    getTask: async (input: GetTaskInput) => {
      if (input.includeDeleted) {
        return findInList<TaskRow>('tasks', '/v1/tasks?all=1&deleted=1', input.id, 'Task');
      }
      return getTaskById(input.id);
    },

    getProject: async (input: GetProjectInput) => {
      if (input.includeDeleted) {
        return findInList<Project>('projects', '/v1/projects?deleted=1', input.id, 'Project');
      }
      const { project } = await request<{ project: Project }>('GET', `/v1/projects/${encodeId(input.id)}`);
      return project;
    },

    getSection: async (input: GetSectionInput) => {
      if (input.includeDeleted) {
        return findInList<Section>('sections', '/v1/sections?deleted=1', input.id, 'Section');
      }
      const { section } = await request<{ section: Section }>('GET', `/v1/sections/${encodeId(input.id)}`);
      return section;
    },

    addTask: async (input: AddTaskInput) => {
      const { title, quickAdd, ...rest } = input;
      const props = definedEntries(rest);
      const body = definedEntries({
        input: quickAdd,
        title,
        props: Object.keys(props).length ? props : undefined,
      });
      const { task } = await request<{ task: Task }>('POST', '/v1/tasks', body);
      return task;
    },

    updateTask: async (input: UpdateTaskInput) => {
      const { id, ...rest } = input;
      const { task } = await request<{ task: Task }>('PATCH', `/v1/tasks/${encodeId(id)}`, rest);
      return task;
    },

    completeTask: async (id) => {
      const { task } = await request<{ task: Task }>('POST', `/v1/tasks/${encodeId(id)}/complete`);
      return task;
    },

    deleteTask: async (id) => {
      // The REST DELETE returns `{ ok: true }`; capture the entity first so the
      // tool can echo what was removed, matching the stdio server's contract.
      const task = await getTaskById(id);
      await request<{ ok: true }>('DELETE', `/v1/tasks/${encodeId(id)}`);
      return task;
    },

    restoreTask: async () => {
      throw new ValidationError(
        'restore_task is not supported by the Mindwtr Cloud API (no restore endpoint). '
          + 'Use the local stdio MCP server for restore.',
      );
    },

    addProject: async (input: AddProjectInput) => {
      const { title, ...rest } = input;
      const props = definedEntries(rest);
      const body = definedEntries({ title, props: Object.keys(props).length ? props : undefined });
      const { project } = await request<{ project: Project }>('POST', '/v1/projects', body);
      return project;
    },

    updateProject: async (input: UpdateProjectInput) => {
      const { id, ...rest } = input;
      const { project } = await request<{ project: Project }>('PATCH', `/v1/projects/${encodeId(id)}`, rest);
      return project;
    },

    deleteProject: async (id) => {
      const project = await findInList<Project>('projects', '/v1/projects', id, 'Project');
      await request<{ ok: true }>('DELETE', `/v1/projects/${encodeId(id)}`);
      return project;
    },

    addSection: async (input: AddSectionInput) => {
      const { title, projectId, ...rest } = input;
      const props = definedEntries(rest);
      const body = definedEntries({ title, projectId, props: Object.keys(props).length ? props : undefined });
      const { section } = await request<{ section: Section }>('POST', '/v1/sections', body);
      return section;
    },

    updateSection: async (input: UpdateSectionInput) => {
      const { id, ...rest } = input;
      const { section } = await request<{ section: Section }>('PATCH', `/v1/sections/${encodeId(id)}`, rest);
      return section;
    },

    deleteSection: async (id) => {
      const section = await findInList<Section>('sections', '/v1/sections', id, 'Section');
      await request<{ ok: true }>('DELETE', `/v1/sections/${encodeId(id)}`);
      return section;
    },

    addArea: async (input: AddAreaInput) => {
      const { name, ...rest } = input;
      const props = definedEntries(rest);
      const body = definedEntries({ name, props: Object.keys(props).length ? props : undefined });
      const { area } = await request<{ area: Area }>('POST', '/v1/areas', body);
      return area;
    },

    updateArea: async (input: UpdateAreaInput) => {
      const { id, ...rest } = input;
      const { area } = await request<{ area: Area }>('PATCH', `/v1/areas/${encodeId(id)}`, rest);
      return area;
    },

    deleteArea: async (id) => {
      const area = await findInList<Area>('areas', '/v1/areas', id, 'Area');
      await request<{ ok: true }>('DELETE', `/v1/areas/${encodeId(id)}`);
      return area;
    },

    close: async () => {
      // Stateless HTTP client — nothing to tear down.
    },
  };
};
