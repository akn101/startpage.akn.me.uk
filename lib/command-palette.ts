import { normalizeAlarmTime } from "@/lib/alarms";

export interface SafeContact {
  uid?: string;
  name: string;
  org?: string;
  emails: string[];
  birthday?: string;
}

export interface PaletteFilterFlags {
  isBrief: boolean;
  isMind: boolean;
  isTodo: boolean;
  isRemind: boolean;
  isPursuit: boolean;
  isFood: boolean;
  isWater: boolean;
  isRecord: boolean;
  isAlarm: boolean;
  isDim: boolean;
  isBright: boolean;
  isCamera: boolean;
  isDisplay: boolean;
  isLogin: boolean;
  isLogout: boolean;
  isClear: boolean;
  isJustSlash: boolean;
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const BARE_DOMAIN_RE = /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.[a-zA-Z]{2,}(?::\d{1,5})?(?:[/?#]|$)/;
const MAX_ERROR_LEN = 160;

export function normalizePaletteUrl(input: string): string | null {
  const s = input.trim();
  if (!s || /\s/.test(s) || CONTROL_CHAR_RE.test(s)) return null;

  let candidate: string | null = null;
  if (/^https?:\/\//i.test(s)) {
    candidate = s;
  } else if (BARE_DOMAIN_RE.test(s)) {
    candidate = `https://${s}`;
  }
  if (!candidate) return null;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname || parsed.hostname.includes("..")) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function safeHostname(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export function parseAlarmCommand(input: string): { time: string; label: string } | null {
  const m = input.trim().match(/^\/alarm\s+(\d{1,2}:\d{2})(?:\s+(.*))?$/i);
  if (!m) return null;
  const time = normalizeAlarmTime(m[1]);
  if (!time) return null;
  return { time, label: (m[2] ?? "").trim() };
}

export function parseWaterCommand(input: string): number | null {
  const m = input.trim().match(/^\/water(?:\s+(\d+(?:\.\d+)?)\s*(ml|l)?)?$/i);
  if (!m) return null;
  if (!m[1]) return 250;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = (m[2] ?? "ml").toLowerCase();
  const ml = Math.round(unit === "l" ? n * 1000 : n);
  return ml > 0 && ml <= 5000 ? ml : null;
}

export function parseSafeContacts(raw: unknown): SafeContact[] {
  if (!Array.isArray(raw)) return [];
  const out: SafeContact[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    if (!name) continue;
    const uid = typeof rec.uid === "string" && rec.uid.trim() ? rec.uid.trim() : undefined;
    const org = typeof rec.org === "string" && rec.org.trim() ? rec.org.trim() : undefined;
    const birthday = typeof rec.birthday === "string" && rec.birthday.trim() ? rec.birthday.trim() : undefined;
    const emails = Array.isArray(rec.emails)
      ? rec.emails
          .filter((e): e is string => typeof e === "string" && e.trim().length > 0)
          .map((e) => e.trim())
      : [];
    out.push({ ...(uid ? { uid } : {}), name, ...(org ? { org } : {}), emails, ...(birthday ? { birthday } : {}) });
  }
  return out;
}

export function matchContacts(contacts: SafeContact[], query: string, limit = 5): SafeContact[] {
  const lc = query.trim().toLowerCase();
  if (!lc || limit <= 0) return [];
  return contacts
    .filter(
      (c) =>
        c.name.toLowerCase().includes(lc) ||
        (c.org && c.org.toLowerCase().includes(lc)) ||
        c.emails.some((e) => e.toLowerCase().includes(lc))
    )
    .slice(0, limit);
}

export function shouldSuppressPaletteFilter(flags: PaletteFilterFlags): boolean {
  return (
    flags.isBrief ||
    flags.isMind ||
    flags.isTodo ||
    flags.isRemind ||
    flags.isPursuit ||
    flags.isFood ||
    flags.isWater ||
    flags.isRecord ||
    flags.isAlarm ||
    flags.isDim ||
    flags.isBright ||
    flags.isCamera ||
    flags.isDisplay ||
    flags.isLogin ||
    flags.isLogout ||
    flags.isClear ||
    flags.isJustSlash
  );
}

export function extractErrorMessage(data: unknown): string | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const raw = (data as Record<string, unknown>).error;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.replace(/\s+/g, " ").trim();
  if (!trimmed) return undefined;
  return trimmed.length > MAX_ERROR_LEN ? `${trimmed.slice(0, MAX_ERROR_LEN - 1)}…` : trimmed;
}

export function normalizePaletteActionError(
  label: string,
  status?: number,
  serverError?: unknown
): string {
  if (status === 401) return "Session expired — sign in again at /access.";
  if (status === 423) return "Locked — open the Mind panel and enter your PIN, then try again.";
  const detail = extractErrorMessage(serverError);
  if (status === 503) return detail ?? `${label}: integration is not configured.`;
  if (detail) return `${label}: ${detail}`;
  if (status !== undefined) return `${label} failed (HTTP ${status}).`;
  return `${label} failed — check your connection and try again.`;
}
