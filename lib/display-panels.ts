import {
  calendarDayDiff,
  eventKey,
  formatDayGroupLabel,
  formatEventTimeRange,
  type CalEvent,
} from "@/lib/calendar-widget";
import { parseGithubGrid, type ContribDay } from "@/lib/github-widget";
import { sortReminders, type Reminder } from "@/lib/reminders-widget";

export const DISPLAY_FETCH_TIMEOUT_MS = 6000;

export type PanelFetchResult<T = unknown> =
  | { kind: "ok"; data: T }
  | { kind: "auth"; status: 401 | 423 }
  | { kind: "error"; status?: number; timedOut?: boolean };

export interface DisplayAlarm {
  id: string;
  time: string;
  label: string;
  enabled: boolean;
}

export interface DisplayBrief {
  title: string;
  text: string;
  timeLabel: string;
}

export interface DisplayProject {
  id: string;
  name: string;
  status: string;
  category: string;
}

export interface DisplayTodo {
  id: string;
  text: string;
  done: boolean;
}

export interface DisplayGridSummary {
  days: (ContribDay | null)[];
  total: number;
  streak: number;
}

const CLOSED_PROJECT_STATUSES = new Set(["archived", "complete", "done"]);

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function makeAbortError(): Error {
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}

export function isDisplayAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

export async function fetchPanelJson<T = unknown>(
  url: string,
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<PanelFetchResult<T>> {
  const { signal, timeoutMs = DISPLAY_FETCH_TIMEOUT_MS, fetchImpl = fetch } = options;
  if (signal?.aborted) throw makeAbortError();

  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  signal?.addEventListener("abort", onCallerAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const res = await fetchImpl(url, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 423) {
      return { kind: "auth", status: res.status };
    }
    if (!res.ok) {
      return { kind: "error", status: res.status };
    }
    const data = (await res.json()) as T;
    return { kind: "ok", data };
  } catch (err) {
    if (timedOut) return { kind: "error", timedOut: true };
    if (signal?.aborted || isDisplayAbortError(err)) throw makeAbortError();
    return { kind: "error" };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onCallerAbort);
  }
}

export function formatClockTime(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  const date =
    value instanceof Date
      ? value
      : typeof value === "number" && Number.isFinite(value)
        ? new Date(value)
        : typeof value === "string"
          ? new Date(value)
          : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

export function formatUpdatedAt(date: Date | null): string {
  return date ? formatClockTime(date) || "—" : "—";
}

function capitaliseFirst(label: string): string {
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : "";
}

export function formatDisplayEventWhen(
  ev: Pick<CalEvent, "start" | "end" | "allDay">,
  now: Date = new Date()
): string {
  const day = formatDayGroupLabel(ev, now);
  const timeStr = formatEventTimeRange(ev);
  const dayLabel =
    day.key === "unknown"
      ? ""
      : day.label === "today" || day.label === "tomorrow" || day.label === "yesterday"
        ? capitaliseFirst(day.label)
        : day.label;
  return [dayLabel, timeStr].filter(Boolean).join(" · ");
}

function toCalEvent(raw: unknown): CalEvent | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const summary = asString(rec.summary);
  const start = asString(rec.start);
  if (!summary || !start) return null;
  const uid = asString(rec.uid) || summary;
  const end = asString(rec.end) || start;
  const allDay = rec.allDay === true;
  const location = asString(rec.location);
  return {
    uid,
    summary,
    start,
    end,
    allDay,
    ...(location ? { location } : {}),
  };
}

export function parseDisplayEvents(raw: unknown, limit = 8): CalEvent[] {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(asRecord(raw)?.events)
      ? (asRecord(raw)!.events as unknown[])
      : [];
  const seen = new Set<string>();
  const out: CalEvent[] = [];
  for (const item of list) {
    const ev = toCalEvent(item);
    if (!ev) continue;
    const key = eventKey(ev);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ev);
    if (out.length >= limit) break;
  }
  return out;
}

export function selectNextDisplayEvent(raw: unknown, now: Date = new Date()): CalEvent | null {
  const events = parseDisplayEvents(raw, 50);
  if (events.length === 0) return null;
  const nowMs = now.getTime();
  const upcoming = events.find((ev) => {
    if (ev.allDay) {
      const diff = calendarDayDiff(ev, now);
      return diff !== null && diff >= 0;
    }
    const endMs = Date.parse(ev.end || ev.start);
    return Number.isFinite(endMs) && endMs >= nowMs;
  });
  return upcoming ?? events[0];
}

export function extractNextAlarm(raw: unknown): DisplayAlarm | null {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(asRecord(raw)?.alarms)
      ? (asRecord(raw)!.alarms as unknown[])
      : [];
  const enabled: DisplayAlarm[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    if (!rec || rec.enabled !== true) continue;
    const time = asString(rec.time);
    if (!/^\d{2}:\d{2}/.test(time)) continue;
    const id = asString(rec.id) || time;
    const label = asString(rec.label);
    enabled.push({ id, time, label, enabled: true });
  }
  enabled.sort((a, b) => a.time.localeCompare(b.time));
  return enabled[0] ?? null;
}

export function extractMacPlayingLabel(raw: unknown): string | null {
  const rec = asRecord(raw);
  if (!rec || rec.playing !== true) return null;
  const track = asRecord(rec.track);
  const title = asString(track?.title) || asString(rec.title);
  if (!title) return null;
  const artist = asString(track?.artist) || asString(rec.artist);
  return artist ? `${title} — ${artist}` : title;
}

export function extractSubsonicPlayingLabel(raw: unknown): string | null {
  const rec = asRecord(raw);
  const sub = asRecord(rec?.subsonic);
  const nowPlaying = Array.isArray(sub?.nowPlaying) ? sub!.nowPlaying : [];
  const first = asRecord(nowPlaying[0]);
  const title = asString(first?.title);
  if (!title) return null;
  const artist = asString(first?.artist);
  return artist ? `${title} — ${artist}` : title;
}

export function parseBriefPayload(raw: unknown): DisplayBrief | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const title = asString(rec.title);
  const text = asString(rec.text) || asString(rec.brief) || asString(rec.summary);
  const timeLabel = formatClockTime(rec.at ?? rec.generatedAt);
  if (!title && !text) return null;
  return { title, text, timeLabel };
}

export function filterActiveProjects(raw: unknown, limit = 5): DisplayProject[] {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(asRecord(raw)?.projects)
      ? (asRecord(raw)!.projects as unknown[])
      : [];
  const out: DisplayProject[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    if (!rec) continue;
    const name = asString(rec.name);
    if (!name) continue;
    const status = asString(rec.status);
    if (CLOSED_PROJECT_STATUSES.has(status.toLowerCase())) continue;
    const id = asString(rec.id) || name;
    const category = asString(rec.category);
    out.push({ id, name, status, category });
    if (out.length >= limit) break;
  }
  return out;
}

export function filterOpenReminders(raw: unknown, limit = 6): Reminder[] {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(asRecord(raw)?.reminders)
      ? (asRecord(raw)!.reminders as unknown[])
      : [];
  const parsed: Reminder[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    if (!rec || rec.completed === true) continue;
    const summary = asString(rec.summary);
    if (!summary) continue;
    const uid = asString(rec.uid) || asString(rec.id) || `${summary}-${parsed.length}`;
    const href = asString(rec.href);
    const etag = typeof rec.etag === "string" ? rec.etag : null;
    const calendarUrl = asString(rec.calendarUrl);
    const due = asString(rec.due) || null;
    const rawPriority = typeof rec.priority === "number" && Number.isFinite(rec.priority) ? rec.priority : 0;
    const notes = typeof rec.notes === "string" ? rec.notes : null;
    parsed.push({
      uid,
      href,
      etag,
      calendarUrl,
      summary,
      due,
      priority: rawPriority,
      completed: false,
      notes,
    });
  }
  return sortReminders(parsed).slice(0, limit);
}

export function filterOpenTodos(raw: unknown, limit = 6): DisplayTodo[] {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(asRecord(raw)?.todos)
      ? (asRecord(raw)!.todos as unknown[])
      : [];
  const out: DisplayTodo[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    if (!rec || rec.done === true) continue;
    const text = asString(rec.text);
    const id = asString(rec.id);
    if (!id || !text) continue;
    out.push({ id, text, done: false });
    if (out.length >= limit) break;
  }
  return out;
}

export function extractDevGrid(raw: unknown, maxWeeks = 20): DisplayGridSummary | null {
  const parsed = parseGithubGrid(raw);
  if (!parsed) return null;
  const weeks = parsed.weeks.slice(-Math.max(1, maxWeeks));
  const days: (ContribDay | null)[] = [];
  for (const w of weeks) {
    for (let i = 0; i < 7; i++) {
      days.push(w.contributionDays[i] ?? null);
    }
  }
  return {
    days,
    total: parsed.totalContributions,
    streak: parsed.streak,
  };
}

export function ciBadge(ci?: string | null): { text: string; solid: boolean } {
  const s = (ci ?? "").trim().toLowerCase();
  if (s === "success" || s === "pass" || s === "passed") return { text: "PASS", solid: false };
  if (s === "failure" || s === "failed" || s === "error") return { text: "FAIL", solid: true };
  if (s === "pending" || s === "in_progress") return { text: "RUN", solid: false };
  return { text: "OPEN", solid: false };
}
