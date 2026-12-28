export interface AlarmEntry {
  id: string;
  time: string; // normalized "HH:MM"
  label: string;
  enabled: boolean;
}

export interface NextAlarmInfo {
  alarm: AlarmEntry;
  minutesUntil: number;
  tomorrow: boolean;
}

export const MAX_ALARM_LABEL = 120;

const ALARM_TIME_RE = /^(\d{1,2}):(\d{2})$/;
const ALARM_TIME_WITH_SEC_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Validates and normalizes an alarm time string to zero-padded 24-hour "HH:MM".
 * Pass `{ allowSeconds: true }` when reading Postgres `time` values like "07:30:00".
 */
export function normalizeAlarmTime(
  raw: unknown,
  opts?: { allowSeconds?: boolean },
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = (opts?.allowSeconds ? ALARM_TIME_WITH_SEC_RE : ALARM_TIME_RE).exec(trimmed);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  const ss = match[3] !== undefined ? Number(match[3]) : 0;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

export function validateAlarmLabel(
  raw: unknown,
): { ok: true; label: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, label: "" };
  if (typeof raw !== "string") return { ok: false, error: "label must be a string" };
  const label = raw.trim();
  if (label.length > MAX_ALARM_LABEL) {
    return { ok: false, error: `label must be at most ${MAX_ALARM_LABEL} characters` };
  }
  return { ok: true, label };
}

export function validateCreateAlarmPayload(
  body: unknown,
): { ok: true; payload: { time: string; label: string } } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Invalid alarm payload" };
  }
  const b = body as Record<string, unknown>;
  const time = normalizeAlarmTime(b.time);
  if (!time) return { ok: false, error: "time must be valid HH:MM (00:00–23:59)" };
  const labelRes = validateAlarmLabel(b.label);
  if (!labelRes.ok) return labelRes;
  return { ok: true, payload: { time, label: labelRes.label } };
}

export function validateUpdateAlarmPayload(
  body: unknown,
): { ok: true; payload: { id: string; enabled: boolean } } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Invalid alarm update" };
  }
  const b = body as Record<string, unknown>;
  const id = typeof b.id === "string" ? b.id.trim() : "";
  if (!id) return { ok: false, error: "id must be a non-empty string" };
  if (typeof b.enabled !== "boolean") return { ok: false, error: "enabled must be a boolean" };
  return { ok: true, payload: { id, enabled: b.enabled } };
}

export function validateDeleteAlarmPayload(
  body: unknown,
): { ok: true; payload: { id: string } } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Invalid alarm delete" };
  }
  const b = body as Record<string, unknown>;
  const id = typeof b.id === "string" ? b.id.trim() : "";
  if (!id) return { ok: false, error: "id must be a non-empty string" };
  return { ok: true, payload: { id } };
}

export function parseAlarmEntry(raw: unknown): AlarmEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  if (!id) return null;
  const time = normalizeAlarmTime(r.time, { allowSeconds: true });
  if (!time) return null;
  const label = typeof r.label === "string" ? r.label.trim().slice(0, MAX_ALARM_LABEL) : "";
  const enabled = typeof r.enabled === "boolean" ? r.enabled : Boolean(r.enabled);
  return { id, time, label, enabled };
}

export function sortAlarms(alarms: AlarmEntry[]): AlarmEntry[] {
  return [...alarms].sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
}

export function parseAlarmEntries(raw: unknown): AlarmEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: AlarmEntry[] = [];
  for (const item of raw) {
    const parsed = parseAlarmEntry(item);
    if (parsed) out.push(parsed);
  }
  return sortAlarms(out);
}

export function upsertAlarm(alarms: AlarmEntry[], next: AlarmEntry): AlarmEntry[] {
  const without = alarms.filter((a) => a.id !== next.id);
  return sortAlarms([...without, next]);
}

function toMinutes(hm: string): number {
  const [h, m] = hm.split(":").map(Number);
  return h * 60 + m;
}

/**
 * Selects the chronologically next enabled alarm from `now` (wrapping past midnight).
 */
export function getNextAlarm(alarms: AlarmEntry[], now = new Date()): NextAlarmInfo | null {
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  let best: NextAlarmInfo | null = null;
  for (const alarm of alarms) {
    if (!alarm.enabled) continue;
    const target = toMinutes(alarm.time);
    const tomorrow = target <= nowMinutes;
    const minutesUntil = tomorrow ? target + 1440 - nowMinutes : target - nowMinutes;
    if (!best || minutesUntil < best.minutesUntil) {
      best = { alarm, minutesUntil, tomorrow };
    }
  }
  return best;
}

export function formatAlarmCountdown(minutesUntil: number, tomorrow: boolean): string {
  if (!Number.isFinite(minutesUntil) || minutesUntil <= 0) return "";
  if (minutesUntil < 60) return `in ${minutesUntil}m`;
  if (tomorrow) return "tomorrow";
  const hours = Math.floor(minutesUntil / 60);
  const mins = minutesUntil % 60;
  return mins > 0 ? `in ${hours}h ${mins}m` : `in ${hours}h`;
}

/** Uses `::` separator so UUID alarm IDs containing hyphens never collide with `HH:MM`. */
export function alarmFiredKey(id: string, hm: string): string {
  return `${id}::${hm}`;
}

export function pruneFiredKeys(keys: Set<string>, currentHm: string): void {
  for (const key of Array.from(keys)) {
    const sep = key.lastIndexOf("::");
    const keyHm = sep === -1 ? "" : key.slice(sep + 2);
    if (keyHm !== currentHm) keys.delete(key);
  }
}

export function normalizeAlarmError(
  status: number,
  body: unknown,
  action: "load" | "save" | "update" | "delete",
): string {
  if (status === 401) return action === "load" ? "Sign in to load alarms" : "Sign in to manage alarms";
  if (status === 423) return "Unlock PIN to manage alarms";
  if (status === 404) return "Alarm no longer exists";
  if (body && typeof body === "object" && "error" in body) {
    const msg = (body as { error?: unknown }).error;
    if (typeof msg === "string" && msg.trim()) return msg.trim().slice(0, 140);
  }
  return `HTTP ${status}`;
}
