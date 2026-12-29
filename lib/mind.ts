import { nextRepeat, parseRepeat, parseWhen, type Repeat } from "@/lib/when";

export const MIND_KINDS = ["wish", "thought", "reminder"] as const;
export type MindKind = (typeof MIND_KINDS)[number];
export type MindRepeat = Repeat;

export const MAX_MIND_TEXT_LENGTH = 2000;
export const MAX_MIND_PERSON_LENGTH = 200;
export const MAX_MIND_ID_LENGTH = 128;

export interface MindItem {
  id: string;
  kind: MindKind;
  text: string;
  person: string | null;
  due_at: string | null;
  done: boolean;
  repeat: MindRepeat | null;
  bonds_contact_id?: string | null;
  created_at?: string;
}

export interface BondsTaskView {
  id: number;
  label: string;
  due_at: string | null;
  people: string[];
}

export interface BondsReminderView {
  id: number;
  label: string;
  person: string;
  next: string | null;
}

export interface BondsSnapshotView {
  tasks: BondsTaskView[];
  reminders: BondsReminderView[];
  error?: string;
}

export interface BriefPayload {
  text: string;
  ai: boolean;
}

export interface ValidCreateMindPayload {
  kind: MindKind;
  text: string;
  person: string | null;
  repeat: MindRepeat | null;
  bonds_contact_id: string | null;
}

export interface ValidPatchMindPayload {
  id: string;
  done?: boolean;
  text?: string;
  person?: string | null;
}

export interface ValidDeleteMindPayload {
  id: string;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isMindKind(value: unknown): value is MindKind {
  return typeof value === "string" && (MIND_KINDS as readonly string[]).includes(value);
}

export function isMindRepeat(value: unknown): value is MindRepeat {
  return value === "daily" || value === "weekly";
}

export function isValidMindId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_MIND_ID_LENGTH && !/\s/.test(trimmed);
}

export function validateCreateMindPayload(
  body: unknown,
): { ok: true; value: ValidCreateMindPayload } | { ok: false; error: string } {
  if (!isPlainObject(body)) return { ok: false, error: "Invalid request body" };
  if (!isMindKind(body.kind)) return { ok: false, error: "bad kind" };
  if (typeof body.text !== "string") return { ok: false, error: "text required (≤2000 chars)" };

  const text = body.text.trim();
  if (!text || text.length > MAX_MIND_TEXT_LENGTH) {
    return { ok: false, error: "text required (≤2000 chars)" };
  }

  let person: string | null = null;
  if (body.person !== undefined && body.person !== null) {
    if (typeof body.person !== "string") return { ok: false, error: "person must be a string" };
    const trimmed = body.person.trim();
    person = trimmed ? trimmed.slice(0, MAX_MIND_PERSON_LENGTH) : null;
  }

  let repeat: MindRepeat | null = null;
  if (body.repeat !== undefined && body.repeat !== null) {
    if (!isMindRepeat(body.repeat)) return { ok: false, error: "repeat must be daily or weekly" };
    repeat = body.repeat;
  }

  let bonds_contact_id: string | null = null;
  if (body.bonds_contact_id !== undefined && body.bonds_contact_id !== null) {
    if (typeof body.bonds_contact_id !== "string") {
      return { ok: false, error: "bonds_contact_id must be a string" };
    }
    const trimmed = body.bonds_contact_id.trim();
    if (trimmed.length > MAX_MIND_ID_LENGTH) {
      return { ok: false, error: "bonds_contact_id is too long" };
    }
    bonds_contact_id = trimmed || null;
  }

  return { ok: true, value: { kind: body.kind, text, person, repeat, bonds_contact_id } };
}

export function validatePatchMindPayload(
  body: unknown,
): { ok: true; value: ValidPatchMindPayload } | { ok: false; error: string } {
  if (!isPlainObject(body)) return { ok: false, error: "Invalid request body" };
  if (!isValidMindId(body.id)) return { ok: false, error: "id required" };

  const value: ValidPatchMindPayload = { id: body.id.trim() };
  let hasField = false;

  if (body.done !== undefined) {
    if (typeof body.done !== "boolean") return { ok: false, error: "done must be a boolean" };
    value.done = body.done;
    hasField = true;
  }

  if (body.text !== undefined) {
    if (typeof body.text !== "string") return { ok: false, error: "text must be a string" };
    const trimmed = body.text.trim();
    if (!trimmed || trimmed.length > MAX_MIND_TEXT_LENGTH) {
      return { ok: false, error: "text required (≤2000 chars)" };
    }
    value.text = trimmed;
    hasField = true;
  }

  if (body.person !== undefined) {
    if (body.person !== null && typeof body.person !== "string") {
      return { ok: false, error: "person must be a string or null" };
    }
    const trimmed = typeof body.person === "string" ? body.person.trim() : "";
    value.person = trimmed ? trimmed.slice(0, MAX_MIND_PERSON_LENGTH) : null;
    hasField = true;
  }

  if (!hasField) return { ok: false, error: "No valid fields to update" };
  return { ok: true, value };
}

export function validateDeleteMindPayload(
  body: unknown,
): { ok: true; value: ValidDeleteMindPayload } | { ok: false; error: string } {
  if (!isPlainObject(body)) return { ok: false, error: "Invalid request body" };
  if (!isValidMindId(body.id)) return { ok: false, error: "id required" };
  return { ok: true, value: { id: body.id.trim() } };
}

export function parseMindItems(raw: unknown): MindItem[] | null {
  if (!Array.isArray(raw)) return null;
  const items: MindItem[] = [];
  for (const row of raw) {
    if (!isPlainObject(row)) continue;
    if (typeof row.id !== "string" || !row.id.trim()) continue;
    if (!isMindKind(row.kind)) continue;
    if (typeof row.text !== "string" || !row.text.trim()) continue;
    items.push({
      id: row.id,
      kind: row.kind,
      text: row.text,
      person: typeof row.person === "string" && row.person.trim() ? row.person : null,
      due_at: typeof row.due_at === "string" && !Number.isNaN(Date.parse(row.due_at)) ? row.due_at : null,
      done: Boolean(row.done),
      repeat: isMindRepeat(row.repeat) ? row.repeat : null,
      bonds_contact_id: typeof row.bonds_contact_id === "string" ? row.bonds_contact_id : null,
      created_at: typeof row.created_at === "string" ? row.created_at : undefined,
    });
  }
  return items;
}

export function parseBondsSnapshot(raw: unknown): BondsSnapshotView | null {
  if (raw === null || raw === undefined) return null;
  if (!isPlainObject(raw)) return null;

  const tasks: BondsTaskView[] = [];
  if (Array.isArray(raw.tasks)) {
    for (const row of raw.tasks) {
      if (!isPlainObject(row)) continue;
      if (typeof row.id !== "number" || !Number.isFinite(row.id)) continue;
      if (typeof row.label !== "string" || !row.label.trim()) continue;
      tasks.push({
        id: row.id,
        label: row.label,
        due_at: typeof row.due_at === "string" && !Number.isNaN(Date.parse(row.due_at)) ? row.due_at : null,
        people: Array.isArray(row.people) ? row.people.filter((p): p is string => typeof p === "string" && p.trim().length > 0) : [],
      });
    }
  }

  const reminders: BondsReminderView[] = [];
  if (Array.isArray(raw.reminders)) {
    for (const row of raw.reminders) {
      if (!isPlainObject(row)) continue;
      if (typeof row.id !== "number" || !Number.isFinite(row.id)) continue;
      if (typeof row.label !== "string" || !row.label.trim()) continue;
      reminders.push({
        id: row.id,
        label: row.label,
        person: typeof row.person === "string" ? row.person : "",
        next: typeof row.next === "string" && row.next.trim() ? row.next : null,
      });
    }
  }

  const error = typeof raw.error === "string" && raw.error.trim() ? raw.error.trim().slice(0, 160) : undefined;
  return error ? { tasks, reminders, error } : { tasks, reminders };
}

export function parseMindResponse(raw: unknown): { items: MindItem[]; bonds: BondsSnapshotView | null } | null {
  if (!isPlainObject(raw)) return null;
  const items = parseMindItems(raw.items);
  if (!items) return null;
  return { items, bonds: parseBondsSnapshot(raw.bonds) };
}

export function parseBriefResponse(raw: unknown): BriefPayload | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.text !== "string" || !raw.text.trim()) return null;
  return { text: raw.text, ai: Boolean(raw.ai) };
}

export function formatMindDue(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  return new Date(ms).toLocaleString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/London",
  });
}

export function isItemOverdue(dueAt: string | null | undefined, nowMs = Date.now()): boolean {
  if (!dueAt) return false;
  const ms = Date.parse(dueAt);
  return !Number.isNaN(ms) && ms < nowMs;
}

export function parseMindPreview(
  kind: MindKind,
  text: string,
  now = new Date(),
): { due: Date | null; repeat: MindRepeat | null } {
  if (kind !== "reminder" || !text.trim()) return { due: null, repeat: null };
  const r = parseRepeat(text);
  const p = parseWhen(r.text, now);
  const due = p.due ?? (r.repeat ? nextRepeat(null, r.repeat, now) : null);
  return { due, repeat: r.repeat };
}

export function normalizeMindError(status: number, fallback?: string): string {
  if (status === 401) return "Sign in to view Mind.";
  if (status === 423) return "PIN required to unlock Mind.";
  if (status === 404) return "Item no longer exists — refreshed list.";
  if (fallback && fallback.trim()) return fallback.trim().slice(0, 160);
  if (status >= 500) return `Mind unavailable (${status}).`;
  if (status === 0) return "Could not reach Mind — check connection.";
  return `Request failed (${status}).`;
}
