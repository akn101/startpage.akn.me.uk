export const MAX_SESSION_LABEL = 200;
export const MAX_SESSION_DURATION_S = 7 * 86400; // 7 days
export const MAX_VISIBLE_SESSIONS = 30;

export interface TrackerSession {
  id: string;
  label: string;
  duration_s: number;
  project?: string | null;
  started_at?: string | null;
}

export interface ValidatedSessionPayload {
  label: string;
  started_at: string;
  ended_at: string;
  duration_s: number;
}

/** Formats elapsed seconds as MM:SS or H:MM:SS, clamping invalid/negative inputs to 00:00. */
export function formatDuration(seconds: number): string {
  const safe = typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
    ? Math.floor(seconds)
    : 0;
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const sec = safe % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
    : `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function normalizeDurationSeconds(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return 0;
  return Math.round(raw);
}

export function validateSessionLabel(
  raw: unknown,
): { ok: true; label: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "label must be a string" };
  }
  const label = raw.trim();
  if (!label) {
    return { ok: false, error: "label cannot be empty" };
  }
  if (label.length > MAX_SESSION_LABEL) {
    return { ok: false, error: `label must be at most ${MAX_SESSION_LABEL} characters` };
  }
  return { ok: true, label };
}

function isValidIso(raw: unknown): raw is string {
  return typeof raw === "string" && raw.trim().length > 0 && !Number.isNaN(Date.parse(raw));
}

export function validateSessionPayload(
  body: unknown,
): { ok: true; payload: ValidatedSessionPayload } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const b = body as Record<string, unknown>;
  const labelResult = validateSessionLabel(b.label);
  if (!labelResult.ok) return labelResult;

  if (!isValidIso(b.started_at)) {
    return { ok: false, error: "started_at must be a valid ISO-8601 timestamp" };
  }
  if (!isValidIso(b.ended_at)) {
    return { ok: false, error: "ended_at must be a valid ISO-8601 timestamp" };
  }
  const startedMs = Date.parse(b.started_at);
  const endedMs = Date.parse(b.ended_at);
  if (endedMs < startedMs) {
    return { ok: false, error: "ended_at cannot be before started_at" };
  }

  if (typeof b.duration_s !== "number" || !Number.isFinite(b.duration_s) || b.duration_s < 0) {
    return { ok: false, error: "duration_s must be a non-negative number" };
  }
  const duration_s = Math.round(b.duration_s);
  if (duration_s > MAX_SESSION_DURATION_S) {
    return { ok: false, error: `duration_s cannot exceed ${MAX_SESSION_DURATION_S} seconds` };
  }

  return {
    ok: true,
    payload: {
      label: labelResult.label,
      started_at: new Date(startedMs).toISOString(),
      ended_at: new Date(endedMs).toISOString(),
      duration_s,
    },
  };
}

export function parseTrackerSession(raw: unknown): TrackerSession | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !r.id.trim()) return null;
  if (typeof r.label !== "string" || !r.label.trim()) return null;
  const project = typeof r.project === "string" && r.project.trim() ? r.project.trim() : null;
  const started_at = isValidIso(r.started_at) ? r.started_at : null;
  return {
    id: r.id,
    label: r.label,
    duration_s: normalizeDurationSeconds(r.duration_s),
    project,
    started_at,
  };
}

export function parseTrackerSessions(raw: unknown): TrackerSession[] {
  if (!Array.isArray(raw)) return [];
  const out: TrackerSession[] = [];
  for (const item of raw) {
    const parsed = parseTrackerSession(item);
    if (parsed) out.push(parsed);
  }
  return out;
}

export function normalizeSessionError(
  status: number,
  body?: unknown,
  action: "load" | "save" = "load",
): string {
  if (status === 401) {
    return action === "save" ? "Sign in to save timer" : "Sign in to load timers";
  }
  if (status === 423) {
    return action === "save" ? "Unlock PIN to save timer" : "Unlock PIN to load timers";
  }
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const err = (body as { error?: unknown }).error;
    if (typeof err === "string" && err.trim()) return err.trim();
  }
  return `HTTP ${status}`;
}
