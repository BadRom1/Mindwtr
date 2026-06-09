import type {
  Area as CoreArea,
  Project as CoreProject,
  Section as CoreSection,
  Task as CoreTask,
  TaskEnergyLevel,
  TaskPriority,
  TaskStatus,
  TimeEstimate,
} from '@mindwtr/core';

/**
 * Entity + input contracts consumed by {@link MindwtrService} and the tool layer
 * ({@link registerMindwtrTools}).
 *
 * This module intentionally depends on `@mindwtr/core` only — no storage-specific
 * imports (no SQLite, no `queries.ts`/`db.ts`). That keeps it importable by the
 * HTTP proxy (`apps/mcp-http`) without dragging native dependencies into a Node
 * bundle. The shapes mirror `apps/mcp-server/src/queries.ts`; the stdio server's
 * `createService` return type is checked against {@link MindwtrService}, so any
 * drift between the two surfaces fails `mcp-server`'s typecheck.
 */

export type Task = CoreTask;
export type Project = CoreProject & { orderNum?: number };
export type Section = CoreSection;
export type Area = CoreArea;
export type TaskRow = Task;

export type ListTasksInput = {
  status?: TaskStatus | 'all';
  projectId?: string;
  includeDeleted?: boolean;
  limit?: number;
  offset?: number;
  search?: string;
  dueDateFrom?: string;
  dueDateTo?: string;
  sortBy?: 'updatedAt' | 'createdAt' | 'dueDate' | 'title' | 'priority';
  sortOrder?: 'asc' | 'desc';
};

export type AddTaskInput = {
  title?: string;
  quickAdd?: string;
  status?: TaskStatus;
  projectId?: string;
  sectionId?: string;
  dueDate?: string;
  startTime?: string;
  contexts?: string[];
  tags?: string[];
  description?: string;
  priority?: TaskPriority;
  energyLevel?: TaskEnergyLevel;
  assignedTo?: string;
  timeEstimate?: TimeEstimate;
};

export type UpdateTaskInput = {
  id: string;
  title?: string;
  status?: TaskStatus;
  projectId?: string | null;
  sectionId?: string | null;
  dueDate?: string | null;
  startTime?: string | null;
  contexts?: string[] | null;
  tags?: string[] | null;
  description?: string | null;
  priority?: TaskPriority | null;
  energyLevel?: TaskEnergyLevel | null;
  assignedTo?: string | null;
  timeEstimate?: TimeEstimate | null;
  reviewAt?: string | null;
  isFocusedToday?: boolean;
};

export type GetTaskInput = { id: string; includeDeleted?: boolean };
export type GetProjectInput = { id: string; includeDeleted?: boolean };
export type GetSectionInput = { id: string; includeDeleted?: boolean };
export type ListSectionsInput = { projectId?: string; includeDeleted?: boolean };

export type AddProjectInput = {
  title: string;
  color?: string;
  status?: CoreProject['status'];
  areaId?: string | null;
  isSequential?: boolean;
  isFocused?: boolean;
  dueDate?: string | null;
  reviewAt?: string | null;
  supportNotes?: string | null;
};

export type UpdateProjectInput = {
  id: string;
  title?: string;
  color?: string | null;
  status?: CoreProject['status'];
  areaId?: string | null;
  isSequential?: boolean;
  isFocused?: boolean;
  dueDate?: string | null;
  reviewAt?: string | null;
  supportNotes?: string | null;
};

export type AddAreaInput = {
  name: string;
  color?: string;
  icon?: string;
};

export type UpdateAreaInput = {
  id: string;
  name?: string;
  color?: string | null;
  icon?: string | null;
};

export type AddSectionInput = {
  projectId: string;
  title: string;
  description?: string | null;
  order?: number;
  isCollapsed?: boolean;
};

export type UpdateSectionInput = {
  id: string;
  title?: string;
  description?: string | null;
  order?: number;
  isCollapsed?: boolean;
};

/**
 * Backend-agnostic contract consumed by {@link registerMindwtrTools}.
 *
 * The stdio server (`apps/mcp-server`) implements this over SQLite; the HTTP
 * proxy (`apps/mcp-http`) implements it over the Mindwtr Cloud REST API. The
 * tool layer never touches a concrete backend, only this interface — keep it
 * free of any storage-specific imports.
 */
export type MindwtrService = {
  listTasks: (input: ListTasksInput) => Promise<TaskRow[]>;
  listProjects: () => Promise<Project[]>;
  listSections: (input?: ListSectionsInput) => Promise<Section[]>;
  listAreas: () => Promise<Area[]>;
  getTask: (input: GetTaskInput) => Promise<TaskRow>;
  getProject: (input: GetProjectInput) => Promise<Project>;
  getSection: (input: GetSectionInput) => Promise<Section>;
  addTask: (input: AddTaskInput) => Promise<Task>;
  updateTask: (input: UpdateTaskInput) => Promise<Task>;
  completeTask: (id: string) => Promise<Task>;
  deleteTask: (id: string) => Promise<Task>;
  restoreTask: (id: string) => Promise<Task>;
  addProject: (input: AddProjectInput) => Promise<Project>;
  updateProject: (input: UpdateProjectInput) => Promise<Project>;
  deleteProject: (id: string) => Promise<Project>;
  addSection: (input: AddSectionInput) => Promise<Section>;
  updateSection: (input: UpdateSectionInput) => Promise<Section>;
  deleteSection: (id: string) => Promise<Section>;
  addArea: (input: AddAreaInput) => Promise<Area>;
  updateArea: (input: UpdateAreaInput) => Promise<Area>;
  deleteArea: (id: string) => Promise<Area>;
  close: () => Promise<void>;
};
