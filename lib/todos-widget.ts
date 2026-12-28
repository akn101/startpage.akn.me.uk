import { bondsTodoId, type BondsTodo } from "./todo-sync";

export const MAX_TODO_TEXT = 500;
export const MAX_DELETE_IDS = 200;

export interface TodoItem {
  id: string;
  text: string;
  done: boolean;
  is_public: boolean;
  updated_at?: string | null;
}

export interface MigrateSuggestion {
  todoId: string;
  todoText: string;
  project: string | null;
}

export interface TodoRow extends TodoItem {
  bonds?: boolean;
  people?: string[];
}

export function validateTodoText(
  raw: unknown,
): { ok: true; text: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "text must be a string" };
  }
  const text = raw.trim();
  if (!text) {
    return { ok: false, error: "Todo text cannot be empty" };
  }
  if (text.length > MAX_TODO_TEXT) {
    return { ok: false, error: `Todo text must be ${MAX_TODO_TEXT} characters or fewer` };
  }
  return { ok: true, text };
}

export function validateTodoIds(
  raw: unknown,
): { ok: true; ids: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: "ids must be a non-empty array" };
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      return { ok: false, error: "ids must contain strings only" };
    }
    const id = item.trim();
    if (!id || id.length > 128) {
      return { ok: false, error: "Invalid todo id" };
    }
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  if (ids.length > MAX_DELETE_IDS) {
    return { ok: false, error: `Cannot delete more than ${MAX_DELETE_IDS} todos at once` };
  }
  return { ok: true, ids };
}

export function validateMigrateSuggestions(raw: unknown): MigrateSuggestion[] {
  if (!Array.isArray(raw)) return [];
  const out: MigrateSuggestion[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const todoId = typeof obj.todoId === "string" ? obj.todoId.trim() : "";
    const todoText = typeof obj.todoText === "string" ? obj.todoText.trim() : "";
    if (!todoId || todoId.length > 128 || !todoText || todoText.length > MAX_TODO_TEXT) continue;
    if (seen.has(todoId)) continue;
    let project: string | null = null;
    if (typeof obj.project === "string" && obj.project.trim() && obj.project.trim() !== "null") {
      project = obj.project.trim().slice(0, 200);
    }
    seen.add(todoId);
    out.push({ todoId, todoText, project });
  }
  return out;
}

export function parseTodoItems(raw: unknown): TodoItem[] {
  if (!Array.isArray(raw)) return [];
  const out: TodoItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.id !== "string" || !obj.id.trim()) continue;
    if (typeof obj.text !== "string") continue;
    out.push({
      id: obj.id,
      text: obj.text,
      done: obj.done === true,
      is_public: obj.is_public === true,
      updated_at: typeof obj.updated_at === "string" ? obj.updated_at : null,
    });
  }
  return out;
}

export function parseBondsTodos(raw: unknown): BondsTodo[] {
  if (!Array.isArray(raw)) return [];
  const out: BondsTodo[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.id !== "number" || !Number.isFinite(obj.id)) continue;
    if (typeof obj.label !== "string" || !obj.label.trim()) continue;
    const people = Array.isArray(obj.people)
      ? obj.people.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      : [];
    out.push({
      id: obj.id,
      label: obj.label,
      due_at: typeof obj.due_at === "string" ? obj.due_at : null,
      people,
    });
  }
  return out;
}

export function getBondsWarning(
  bondsLocked?: boolean,
  bondsError?: string | null,
): string | null {
  if (bondsLocked) return "Bonds locked — enter PIN";
  if (typeof bondsError === "string" && bondsError.trim()) {
    return bondsError.trim().slice(0, 120);
  }
  return null;
}

export function normalizeTodoError(
  status: number,
  body?: { error?: unknown } | null,
  fallback = "Could not update todos",
): string {
  if (status === 401) return "Sign in to edit todos";
  if (status === 423) return "Unlock PIN to update Bonds";
  if (body && typeof body.error === "string" && body.error.trim()) {
    return body.error.trim().slice(0, 120);
  }
  if (status > 0) return `HTTP ${status}`;
  return fallback;
}

export function rollbackBondsDone(
  prev: Set<string>,
  id: string,
  wasDone: boolean,
): Set<string> {
  const next = new Set(prev);
  if (wasDone) next.add(id);
  else next.delete(id);
  return next;
}

export function pruneBondsDone(
  prev: Set<string>,
  activeBonds: BondsTodo[],
): Set<string> {
  if (prev.size === 0) return prev;
  const activeIds = new Set(activeBonds.map((b) => bondsTodoId(b.id)));
  const next = new Set<string>();
  prev.forEach((id) => {
    if (activeIds.has(id)) next.add(id);
  });
  return next.size === prev.size ? prev : next;
}

export function buildTodoRows(
  todos: TodoItem[],
  bonds: BondsTodo[],
  bondsDone: Set<string>,
): TodoRow[] {
  const bondsRows: TodoRow[] = bonds.map((b) => {
    const id = bondsTodoId(b.id);
    return {
      id,
      text: b.label,
      done: bondsDone.has(id),
      is_public: false,
      bonds: true,
      people: b.people,
    };
  });
  return [
    ...todos.filter((t) => !t.done),
    ...bondsRows.filter((t) => !t.done),
    ...todos.filter((t) => t.done),
    ...bondsRows.filter((t) => t.done),
  ];
}
