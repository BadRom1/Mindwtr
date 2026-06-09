import {
  DEFAULT_PROJECT_COLOR,
  parseQuickAdd,
  normalizeTaskStatus,
  TASK_STATUS_SET,
  type Area as CoreArea,
  type Project as CoreProject,
  type Section as CoreSection,
} from '@mindwtr/core';

import { closeDb, openMindwtrDb, type DbOptions } from './db.js';
import { ValidationError } from './errors.js';
import {
  MAX_AREA_NAME_LENGTH,
  MAX_TASK_QUICK_ADD_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  normalizeNullableTaskTokens,
  normalizeOptionalTaskTokens,
} from './input-validation.js';
import {
  getTask,
  getProject,
  getSection,
  listAreas,
  listProjects,
  listSections,
  listTasks,
  type AddTaskInput,
  type Task,
  type UpdateTaskInput,
} from './queries.js';
import { runCoreService } from './core-adapter.js';
import type { MindwtrService } from './service-types.js';

const filterUndefined = <T extends Record<string, unknown>>(obj: T): Partial<T> => {
  const result: Partial<T> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      (result as Record<string, unknown>)[key] = value;
    }
  }
  return result;
};

type ServiceDeps = {
  openMindwtrDb: typeof openMindwtrDb;
  closeDb: typeof closeDb;
  listTasks: typeof listTasks;
  listProjects: typeof listProjects;
  listSections: typeof listSections;
  listAreas: typeof listAreas;
  getTask: typeof getTask;
  getProject: typeof getProject;
  getSection: typeof getSection;
  parseQuickAdd: typeof parseQuickAdd;
  runCoreService: typeof runCoreService;
};

const defaultServiceDeps: ServiceDeps = {
  openMindwtrDb,
  closeDb,
  listTasks,
  listProjects,
  listSections,
  listAreas,
  getTask,
  getProject,
  getSection,
  parseQuickAdd,
  runCoreService,
};

const createDbAccessor = (options: DbOptions, deps: ServiceDeps) => {
  let dbHandlePromise: Promise<Awaited<ReturnType<typeof openMindwtrDb>>> | null = null;
  const getDbHandle = async () => {
    if (!dbHandlePromise) {
      dbHandlePromise = deps.openMindwtrDb(options);
    }
    return await dbHandlePromise;
  };
  const withDb = async <T>(
    fn: (db: Awaited<ReturnType<typeof openMindwtrDb>>['db']) => T | Promise<T>,
  ): Promise<T> => {
    const { db } = await getDbHandle();
    return await fn(db);
  };
  const close = async (): Promise<void> => {
    if (!dbHandlePromise) return;
    const handle = await dbHandlePromise.catch(() => null);
    dbHandlePromise = null;
    if (handle) {
      deps.closeDb(handle.db);
    }
  };
  return { withDb, close };
};

const parseInputStatus = (value: string | undefined): Task['status'] | undefined => {
  if (value === undefined) return undefined;
  const normalized = normalizeTaskStatus(value);
  if (!TASK_STATUS_SET.has(normalized)) {
    throw new ValidationError(`Invalid task status: ${value}`);
  }
  return normalized;
};

const PROJECT_STATUS_SET = new Set<CoreProject['status']>(['active', 'someday', 'waiting', 'archived']);

const parseProjectStatus = (value: string | undefined): CoreProject['status'] | undefined => {
  if (value === undefined) return undefined;
  if (!PROJECT_STATUS_SET.has(value as CoreProject['status'])) {
    throw new ValidationError(`Invalid project status: ${value}`);
  }
  return value as CoreProject['status'];
};

const validateAddTaskInput = (input: AddTaskInput): AddTaskInput => {
  const hasTitle = typeof input.title === 'string' && input.title.trim().length > 0;
  const hasQuickAdd = typeof input.quickAdd === 'string' && input.quickAdd.trim().length > 0;
  if (!hasTitle && !hasQuickAdd) {
    throw new ValidationError('Either title or quickAdd is required');
  }
  if (hasTitle && hasQuickAdd) {
    throw new ValidationError('Provide either title or quickAdd, not both');
  }
  if (hasTitle && input.title!.trim().length > MAX_TASK_TITLE_LENGTH) {
    throw new ValidationError(`Task title too long (max ${MAX_TASK_TITLE_LENGTH} characters)`);
  }
  if (hasQuickAdd && input.quickAdd!.trim().length > MAX_TASK_QUICK_ADD_LENGTH) {
    throw new ValidationError(`Quick-add input too long (max ${MAX_TASK_QUICK_ADD_LENGTH} characters)`);
  }
  return {
    ...input,
    contexts: normalizeOptionalTaskTokens('contexts', input.contexts),
    tags: normalizeOptionalTaskTokens('tags', input.tags),
  };
};

const buildTaskUpdates = (input: UpdateTaskInput): Partial<Task> => {
  const updates: Partial<Task> = {};
  if (input.title !== undefined) updates.title = input.title;
  if (input.status !== undefined) updates.status = parseInputStatus(input.status);
  if (input.projectId !== undefined) updates.projectId = input.projectId ?? undefined;
  if (input.sectionId !== undefined) updates.sectionId = input.sectionId ?? undefined;
  if (input.dueDate !== undefined) updates.dueDate = input.dueDate ?? undefined;
  if (input.startTime !== undefined) updates.startTime = input.startTime ?? undefined;
  if (input.contexts !== undefined) updates.contexts = normalizeNullableTaskTokens('contexts', input.contexts) ?? [];
  if (input.tags !== undefined) updates.tags = normalizeNullableTaskTokens('tags', input.tags) ?? [];
  if (input.description !== undefined) updates.description = input.description ?? undefined;
  if (input.priority !== undefined) updates.priority = input.priority ?? undefined;
  if (input.energyLevel !== undefined) updates.energyLevel = input.energyLevel ?? undefined;
  if (input.assignedTo !== undefined) updates.assignedTo = input.assignedTo ?? undefined;
  if (input.timeEstimate !== undefined) updates.timeEstimate = input.timeEstimate ?? undefined;
  if (input.reviewAt !== undefined) updates.reviewAt = input.reviewAt ?? undefined;
  if (input.isFocusedToday !== undefined) updates.isFocusedToday = input.isFocusedToday;
  return updates;
};

export type {
  AddAreaInput,
  AddProjectInput,
  AddSectionInput,
  MindwtrService,
  UpdateAreaInput,
  UpdateProjectInput,
  UpdateSectionInput,
} from './service-types.js';

const validateProjectTitle = (title: string): string => {
  const trimmed = title.trim();
  if (!trimmed) {
    throw new ValidationError('Project title is required');
  }
  if (trimmed.length > MAX_TASK_TITLE_LENGTH) {
    throw new ValidationError(`Project title too long (max ${MAX_TASK_TITLE_LENGTH} characters)`);
  }
  return trimmed;
};

const validateAreaName = (name: string): string => {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new ValidationError('Area name is required');
  }
  if (trimmed.length > MAX_AREA_NAME_LENGTH) {
    throw new ValidationError(`Area name too long (max ${MAX_AREA_NAME_LENGTH} characters)`);
  }
  return trimmed;
};

const validateSectionTitle = (title: string): string => {
  const trimmed = title.trim();
  if (!trimmed) {
    throw new ValidationError('Section title is required');
  }
  if (trimmed.length > MAX_TASK_TITLE_LENGTH) {
    throw new ValidationError(`Section title too long (max ${MAX_TASK_TITLE_LENGTH} characters)`);
  }
  return trimmed;
};

export const createService = (options: DbOptions, deps: ServiceDeps = defaultServiceDeps): MindwtrService => {
  const { withDb, close } = createDbAccessor(options, deps);
  return {
    listTasks: async (input) => withDb((db) => deps.listTasks(db, input)),
    listProjects: async () => withDb((db) => deps.listProjects(db)),
    listSections: async (input = {}) => withDb((db) => deps.listSections(db, input)),
    listAreas: async () => withDb((db) => deps.listAreas(db)),
    getTask: async (input) => withDb((db) => deps.getTask(db, input)),
    getProject: async (input) => withDb((db) => deps.getProject(db, input)),
    getSection: async (input) => withDb((db) => deps.getSection(db, input)),
    addTask: async (input) => {
      const normalizedInput = validateAddTaskInput(input);
      return await deps.runCoreService(options, async (core) => {
        if (normalizedInput.quickAdd) {
          const projects = await withDb((db) => deps.listProjects(db));
          const quick = deps.parseQuickAdd(normalizedInput.quickAdd, projects as CoreProject[]);
          const title = normalizedInput.title ?? quick.title ?? normalizedInput.quickAdd;
          const status = parseInputStatus(normalizedInput.status);
          const props = filterUndefined({
            ...quick.props,
            status: status ?? quick.props.status,
            projectId: normalizedInput.projectId ?? quick.props.projectId,
            sectionId: normalizedInput.sectionId ?? quick.props.sectionId,
            dueDate: normalizedInput.dueDate ?? quick.props.dueDate,
            startTime: normalizedInput.startTime ?? quick.props.startTime,
            contexts: normalizedInput.contexts ?? quick.props.contexts,
            tags: normalizedInput.tags ?? quick.props.tags,
            description: normalizedInput.description ?? quick.props.description,
            priority: normalizedInput.priority ?? quick.props.priority,
            energyLevel: normalizedInput.energyLevel ?? quick.props.energyLevel,
            assignedTo: normalizedInput.assignedTo ?? quick.props.assignedTo,
            timeEstimate: normalizedInput.timeEstimate ?? quick.props.timeEstimate,
          });
          return core.addTask({ title, props });
        }
        const status = parseInputStatus(normalizedInput.status);
        return core.addTask({
          title: normalizedInput.title ?? '',
          props: filterUndefined({
            status,
            projectId: normalizedInput.projectId,
            sectionId: normalizedInput.sectionId,
            dueDate: normalizedInput.dueDate,
            startTime: normalizedInput.startTime,
            contexts: normalizedInput.contexts,
            tags: normalizedInput.tags,
            description: normalizedInput.description,
            priority: normalizedInput.priority,
            energyLevel: normalizedInput.energyLevel,
            assignedTo: normalizedInput.assignedTo,
            timeEstimate: normalizedInput.timeEstimate,
          }),
        });
      });
    },
    updateTask: async (input) =>
      deps.runCoreService(options, async (core) => {
        return core.updateTask({
          id: input.id,
          updates: buildTaskUpdates(input),
        });
      }),
    completeTask: async (id) => deps.runCoreService(options, (core) => core.completeTask(id)),
    deleteTask: async (id) => deps.runCoreService(options, (core) => core.deleteTask(id)),
    restoreTask: async (id) => deps.runCoreService(options, (core) => core.restoreTask(id)),
    addProject: async (input) =>
      deps.runCoreService(options, async (core) => {
        const title = validateProjectTitle(input.title);
        return core.addProject({
          title,
          color: input.color ?? DEFAULT_PROJECT_COLOR,
          props: filterUndefined({
            status: parseProjectStatus(input.status),
            areaId: input.areaId ?? undefined,
            isSequential: input.isSequential,
            isFocused: input.isFocused,
            dueDate: input.dueDate ?? undefined,
            reviewAt: input.reviewAt ?? undefined,
            supportNotes: input.supportNotes ?? undefined,
          }) as Partial<CoreProject>,
        });
      }),
    updateProject: async (input) =>
      deps.runCoreService(options, async (core) => {
        const updates = filterUndefined({
          title: input.title !== undefined ? validateProjectTitle(input.title) : undefined,
          color: input.color ?? undefined,
          status: parseProjectStatus(input.status),
          areaId: input.areaId ?? undefined,
          isSequential: input.isSequential,
          isFocused: input.isFocused,
          dueDate: input.dueDate ?? undefined,
          reviewAt: input.reviewAt ?? undefined,
          supportNotes: input.supportNotes ?? undefined,
        }) as Partial<CoreProject>;
        return core.updateProject({ id: input.id, updates });
      }),
    deleteProject: async (id) => deps.runCoreService(options, (core) => core.deleteProject(id)),
    addSection: async (input) =>
      deps.runCoreService(options, async (core) => {
        const projectId = input.projectId.trim();
        if (!projectId) throw new ValidationError('Section projectId is required');
        const title = validateSectionTitle(input.title);
        const props: Partial<CoreSection> = {};
        if (input.description !== undefined) props.description = input.description ?? undefined;
        if (input.order !== undefined) props.order = input.order;
        if (input.isCollapsed !== undefined) props.isCollapsed = input.isCollapsed;
        return core.addSection({ projectId, title, props });
      }),
    updateSection: async (input) =>
      deps.runCoreService(options, async (core) => {
        const updates: Partial<CoreSection> = {};
        if (input.title !== undefined) updates.title = validateSectionTitle(input.title);
        if (input.description !== undefined) updates.description = input.description ?? undefined;
        if (input.order !== undefined) updates.order = input.order;
        if (input.isCollapsed !== undefined) updates.isCollapsed = input.isCollapsed;
        return core.updateSection({ id: input.id, updates });
      }),
    deleteSection: async (id) => deps.runCoreService(options, (core) => core.deleteSection(id)),
    addArea: async (input) =>
      deps.runCoreService(options, async (core) => {
        const name = validateAreaName(input.name);
        return core.addArea({
          name,
          props: filterUndefined({
            color: input.color,
            icon: input.icon,
          }) as Partial<CoreArea>,
        });
      }),
    updateArea: async (input) =>
      deps.runCoreService(options, async (core) => {
        const updates = filterUndefined({
          name: input.name !== undefined ? validateAreaName(input.name) : undefined,
          color: input.color ?? undefined,
          icon: input.icon ?? undefined,
        }) as Partial<CoreArea>;
        return core.updateArea({ id: input.id, updates });
      }),
    deleteArea: async (id) => deps.runCoreService(options, (core) => core.deleteArea(id)),
    close,
  };
};
