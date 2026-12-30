export type NotifySource = "android" | "openclaw" | "aknclient" | "other";

export const MAX_NOTIFY_TITLE_LEN = 200;
export const MAX_NOTIFY_BODY_LEN = 2000;
export const MAX_VISIBLE_TOASTS = 5;
export const MAX_SEEN_IDS = 200;
export const NOTIFICATIONS_TIMEOUT_MS = 6_000;

export interface NotificationPayload {
  id: string;
  title: string;
  body: string;
  source: NotifySource;
  timestamp: number;
}

const STRICT_DIGITS_RE = /^\d+$/;
const MAX_FUTURE_SKEW_MS = 60_000;

export function normaliseSource(s: unknown): NotifySource {
  return s === "android" || s === "openclaw" || s === "aknclient" ? s : "other";
}

export function validateNotifyInput(
  raw: unknown
):
  | { ok: true; title: string; body: string; source: NotifySource }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === "string" ? obj.title.trim() : "";
  const body = typeof obj.body === "string" ? obj.body.trim() : "";
  if (!title || !body) {
    return { ok: false, error: "title and body are required" };
  }
  if (title.length > MAX_NOTIFY_TITLE_LEN || body.length > MAX_NOTIFY_BODY_LEN) {
    return {
      ok: false,
      error: `title (max ${MAX_NOTIFY_TITLE_LEN}) or body (max ${MAX_NOTIFY_BODY_LEN}) is too long`,
    };
  }
  return { ok: true, title, body, source: normaliseSource(obj.source) };
}

export function parseSinceParam(
  raw: string | null,
  nowMs: number = Date.now()
): { ok: true; sinceMs: number | null } | { ok: false; error: string } {
  if (raw === null || raw === "") {
    return { ok: true, sinceMs: null };
  }
  if (!STRICT_DIGITS_RE.test(raw)) {
    return { ok: false, error: "Invalid since parameter" };
  }
  const ts = Number(raw);
  if (!Number.isSafeInteger(ts) || ts < 0 || ts > nowMs + MAX_FUTURE_SKEW_MS) {
    return { ok: false, error: "Invalid since parameter" };
  }
  return { ok: true, sinceMs: ts };
}

export function parseNotificationsResponse(raw: unknown): NotificationPayload[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const rows = (raw as { notifications?: unknown }).notifications;
  if (!Array.isArray(rows)) return [];

  const parsed: NotificationPayload[] = [];
  for (const item of rows) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    if (!id) continue;
    const title = typeof rec.title === "string" ? rec.title.trim() : "";
    const body = typeof rec.body === "string" ? rec.body.trim() : "";
    if (!title && !body) continue;
    const createdAt = typeof rec.created_at === "string" ? rec.created_at : "";
    const timestamp = createdAt ? Date.parse(createdAt) : Number.NaN;
    if (!Number.isFinite(timestamp)) continue;

    parsed.push({
      id,
      title,
      body,
      source: normaliseSource(rec.source),
      timestamp,
    });
  }
  return parsed;
}

export function rememberSeenId(
  seen: Set<string>,
  id: string,
  max: number = MAX_SEEN_IDS
): void {
  if (seen.has(id)) {
    seen.delete(id);
  }
  seen.add(id);
  while (seen.size > max) {
    const oldest = seen.values().next().value;
    if (oldest === undefined) break;
    seen.delete(oldest);
  }
}

export function collectNewNotifications(
  items: NotificationPayload[],
  seen: Set<string>,
  lastSeenMs: number,
  maxSeen: number = MAX_SEEN_IDS
): { fresh: NotificationPayload[]; nextLastSeenMs: number } {
  let nextLastSeenMs = lastSeenMs;
  const fresh: NotificationPayload[] = [];

  for (const item of items) {
    if (Number.isFinite(item.timestamp) && item.timestamp > nextLastSeenMs) {
      nextLastSeenMs = item.timestamp;
    }
    if (seen.has(item.id)) continue;
    rememberSeenId(seen, item.id, maxSeen);
    fresh.push(item);
  }

  return { fresh, nextLastSeenMs };
}

export function appendVisibleToasts(
  prev: NotificationPayload[],
  fresh: NotificationPayload[],
  maxVisible: number = MAX_VISIBLE_TOASTS
): { next: NotificationPayload[]; evictedIds: string[] } {
  if (fresh.length === 0) return { next: prev, evictedIds: [] };
  const existing = new Set(prev.map((t) => t.id));
  const merged = [...prev];
  for (const item of fresh) {
    if (existing.has(item.id)) continue;
    existing.add(item.id);
    merged.push(item);
  }
  if (merged.length <= maxVisible) {
    return { next: merged, evictedIds: [] };
  }
  const cut = merged.length - maxVisible;
  return {
    next: merged.slice(cut),
    evictedIds: merged.slice(0, cut).map((t) => t.id),
  };
}
