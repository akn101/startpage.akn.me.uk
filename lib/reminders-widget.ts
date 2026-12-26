export interface Reminder {
  uid: string;
  href: string;
  etag: string | null;
  calendarUrl: string;
  summary: string;
  due: string | null;
  priority: number;
  completed: boolean;
  notes: string | null;
}

export type RemindersStatus = "ok" | "unconfigured" | "error";
export type PriorityChoice = "high" | "med" | "low";

export const PRIORITY_VALUE: Record<PriorityChoice, number> = {
  high: 1,
  med: 5,
  low: 9,
};

const MS_PER_DAY = 86_400_000;

export function priorityBadge(p: number): { label: string; cls: string } | null {
  if (p >= 1 && p <= 3) return { label: "High", cls: "prio-high" };
  if (p >= 4 && p <= 6) return { label: "Med", cls: "prio-med" };
  if (p >= 7 && p <= 9) return { label: "Low", cls: "prio-low" };
  return null;
}

export function reminderKey(item: Pick<Reminder, "href" | "uid">): string {
  return item.href || item.uid;
}

function parseValidDateOnly(raw: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]) - 1;
  const d = Number(match[3]);
  const check = new Date(Date.UTC(y, m, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return { y, m, d };
}

function getDueTimestamp(due: string | null): number | null {
  if (!due) return null;
  const trimmed = due.trim();
  if (!trimmed) return null;
  const dateOnly = parseValidDateOnly(trimmed);
  if (dateOnly) {
    return Date.UTC(dateOnly.y, dateOnly.m, dateOnly.d, 23, 59, 59, 999);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed.getTime();
}

export function isReminderOverdue(due: string | null, now = new Date()): boolean {
  const ts = getDueTimestamp(due);
  return ts !== null && ts < now.getTime();
}

export function formatReminderDue(due: string | null, now = new Date()): string {
  if (!due) return "";
  const trimmed = due.trim();
  if (!trimmed) return "";

  const nowUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const dateOnly = parseValidDateOnly(trimmed);
  if (dateOnly) {
    const dueUtc = Date.UTC(dateOnly.y, dateOnly.m, dateOnly.d);
    const diff = Math.round((dueUtc - nowUtc) / MS_PER_DAY);
    if (diff === 0) return "Today";
    if (diff === 1) return "Tomorrow";
    if (diff === -1) return "Yesterday";
    return new Date(dueUtc).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return "";

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return "";

  const dueUtc = Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
  const diff = Math.round((dueUtc - nowUtc) / MS_PER_DAY);
  const timeStr = parsed.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (diff === 0) return `Today ${timeStr}`;
  if (diff === 1) return `Tomorrow ${timeStr}`;
  if (diff === -1) return `Yesterday ${timeStr}`;

  return parsed.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export function sortReminders(items: Reminder[]): Reminder[] {
  return [...items].sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    const ta = getDueTimestamp(a.due);
    const tb = getDueTimestamp(b.due);
    if (ta !== null && tb !== null) {
      if (ta !== tb) return ta - tb;
    } else if (ta !== tb) {
      return ta !== null ? -1 : 1;
    }
    const pa = a.priority > 0 ? a.priority : 10;
    const pb = b.priority > 0 ? b.priority : 10;
    if (pa !== pb) return pa - pb;
    return a.summary.localeCompare(b.summary);
  });
}

export function upsertReminder(items: Reminder[], next: Reminder): Reminder[] {
  const key = reminderKey(next);
  const exists = items.some((r) => reminderKey(r) === key);
  const updated = exists
    ? items.map((r) => (reminderKey(r) === key ? next : r))
    : [next, ...items];
  return sortReminders(updated);
}

export function normalizeReminderError(
  status: number,
  payload: unknown,
  fallback = "Request failed"
): string {
  if (status === 401) return "Session expired — sign in again";
  if (status === 409) return "Reminder changed elsewhere — refreshing";
  if (payload && typeof payload === "object" && "error" in payload) {
    const err = (payload as { error?: unknown }).error;
    if (typeof err === "string" && err.trim()) return err.trim();
  }
  return fallback;
}
