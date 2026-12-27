export interface LifeSnapshotErrors {
  brief?: boolean;
  pursuits?: boolean;
  food?: boolean;
  activities?: boolean;
}

export interface LifeSnapshot {
  configured: boolean;
  brief?: Record<string, unknown> | null;
  pursuits?: unknown;
  food?: unknown;
  activities?: unknown;
  errors?: LifeSnapshotErrors;
  fetchedAt?: string;
}

export interface PursuitRow {
  key: string;
  label: string;
  duration: string;
}

export interface MomentumStats {
  sleepHours: number | null;
  steps: number | null;
  calories: number | null;
  proteinG: number | null;
  waterMl: number | null;
  pursuitsToday: number | null;
  pursuitsWeek: number | null;
}

export function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export function asObjectArray(v: unknown, ...keys: string[]): Record<string, unknown>[] {
  if (Array.isArray(v)) {
    return v.filter((x): x is Record<string, unknown> => asRecord(x) !== null);
  }
  const rec = asRecord(v);
  if (!rec) return [];
  for (const k of keys) {
    const candidate = rec[k];
    if (Array.isArray(candidate)) {
      return candidate.filter((x): x is Record<string, unknown> => asRecord(x) !== null);
    }
  }
  return [];
}

function nonEmptyString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export function formatSleepHours(hours: number): string {
  const rounded = Math.round(hours * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}h`;
}

export function numFrom(obj: Record<string, unknown> | null, ...paths: string[]): number | null {
  if (!obj) return null;
  for (const p of paths) {
    const parts = p.split(".");
    let cur: unknown = obj;
    for (const part of parts) {
      cur = asRecord(cur)?.[part];
      if (cur === undefined || cur === null) break;
    }
    if (typeof cur === "number" && Number.isFinite(cur)) return cur;
  }
  return null;
}

export function isTodayUtcOrLocal(ts: unknown, now: Date = new Date()): boolean {
  if (typeof ts !== "string" || !ts.trim()) return false;
  const trimmed = ts.trim();
  const todayUtc = now.toISOString().slice(0, 10);
  const localToday = now.toLocaleDateString("en-CA");
  return trimmed.startsWith(todayUtc) || trimmed.startsWith(localToday);
}

export function isThisWeek(ts: unknown, now: Date = new Date()): boolean {
  if (typeof ts !== "string" || !ts.trim()) return false;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return false;
  const diff = now.getTime() - d.getTime();
  return diff >= -86_400_000 && diff <= 7 * 86_400_000;
}

function sumFiniteField(items: Record<string, unknown>[], field: string): number {
  return items.reduce((acc, it) => {
    const v = it[field];
    return acc + (typeof v === "number" && Number.isFinite(v) ? v : 0);
  }, 0);
}

export function isLifeSnapshot(value: unknown): value is LifeSnapshot {
  const rec = asRecord(value);
  return rec !== null && typeof rec.configured === "boolean";
}

export function extractMomentumStats(data: LifeSnapshot, now: Date = new Date()): MomentumStats {
  const brief = asRecord(data.brief);
  const foodRec = asRecord(data.food);
  const pursuitsRec = asRecord(data.pursuits);
  const foodEntries = asObjectArray(data.food, "entries", "items", "food", "logs");
  const pursuitEntries = asObjectArray(data.pursuits, "entries", "items", "pursuits", "sessions", "logs");

  const sleepHours =
    numFrom(brief, "health.sleep_hours", "sleep.hours", "sleep_hours") ??
    (() => {
      const mins = numFrom(brief, "health.sleep_minutes", "sleep.minutes", "sleep_minutes");
      return mins !== null ? Math.round((mins / 60) * 10) / 10 : null;
    })();

  const steps = numFrom(brief, "health.steps", "steps", "activity.steps");

  const todayFood = foodEntries.filter((f) =>
    isTodayUtcOrLocal(f.date ?? f.logged_at ?? f.created_at ?? f.timestamp, now)
  );

  const calories =
    numFrom(foodRec, "today.calories", "totals.calories", "calories_today") ??
    (todayFood.length > 0 ? Math.round(sumFiniteField(todayFood, "calories")) : null);
  const proteinG =
    numFrom(foodRec, "today.protein_g", "totals.protein_g", "protein_today_g") ??
    (todayFood.length > 0 ? Math.round(sumFiniteField(todayFood, "protein_g")) : null);
  const waterMl =
    numFrom(foodRec, "today.water_ml", "totals.water_ml", "water_today_ml") ??
    (todayFood.length > 0 ? Math.round(sumFiniteField(todayFood, "water_ml")) : null);

  const pursuitsUnavailable = data.pursuits == null || data.errors?.pursuits === true;
  const pursuitsToday = pursuitsUnavailable
    ? null
    : (numFrom(pursuitsRec, "today_count", "summary.today_count") ??
        pursuitEntries.filter((p) =>
          isTodayUtcOrLocal(p.date ?? p.logged_at ?? p.created_at ?? p.started_at, now)
        ).length);
  const pursuitsWeek = pursuitsUnavailable
    ? null
    : (numFrom(pursuitsRec, "week_count", "summary.week_count") ??
        pursuitEntries.filter((p) =>
          isThisWeek(p.date ?? p.logged_at ?? p.created_at ?? p.started_at, now)
        ).length);

  return {
    sleepHours,
    steps,
    calories,
    proteinG,
    waterMl,
    pursuitsToday,
    pursuitsWeek,
  };
}

export function extractRecentPursuits(pursuits: unknown, limit = 3): PursuitRow[] {
  const entries = asObjectArray(pursuits, "entries", "items", "pursuits", "sessions", "logs");
  return entries.slice(0, Math.max(0, limit)).map((p, idx) => {
    const label =
      nonEmptyString(p.pursuit) ||
      nonEmptyString(p.name) ||
      nonEmptyString(p.title) ||
      "Pursuit";
    const dur =
      typeof p.duration_min === "number" && Number.isFinite(p.duration_min) && p.duration_min > 0
        ? p.duration_min
        : null;
    const duration =
      dur !== null ? `${Number.isInteger(dur) ? dur : Math.round(dur * 10) / 10}m` : "";
    const rawId = nonEmptyString(p.id) || (typeof p.id === "number" && Number.isFinite(p.id) ? String(p.id) : "");
    return {
      key: rawId || `${label}-${idx}`,
      label,
      duration,
    };
  });
}

export function getMomentumWarning(data: LifeSnapshot | null): string | null {
  const errors = data?.errors;
  if (!errors) return null;
  const issues: string[] = [];
  if (errors.brief) issues.push("health");
  if (errors.food) issues.push("food");
  if (errors.pursuits) issues.push("pursuits");
  if (issues.length === 0) return null;
  return `Unavailable: ${issues.join(", ")}`;
}

export function normalizeMomentumError(
  status: number,
  payload: unknown,
  fallback = "Couldn't load Momentum"
): string {
  if (status === 401) return "Session expired — sign in again";
  if (status === 423) return "Locked — unlock PIN to view Momentum";
  const rec = asRecord(payload);
  const msg = rec ? nonEmptyString(rec.error) : "";
  if (msg) return msg;
  if (status === 503) return "Life API not configured";
  return fallback;
}
