import { randomUUID } from "node:crypto";

const cfg = () => ({
  url:          process.env.CALDAV_URL ?? "",
  remindersUrl: process.env.CALDAV_REMINDERS_URL ?? "",
  user:         process.env.CALDAV_USERNAME ?? "",
  pass:         process.env.CALDAV_PASSWORD ?? "",
});

const CALDAV_TIMEOUT_MS = 6000;

function basicAuth() {
  return "Basic " + Buffer.from(`${cfg().user}:${cfg().pass}`).toString("base64");
}

function decodeXmlEntities(s: string): string {
  const cdata = s.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  const raw = cdata ? cdata[1] : s;
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'");
}

function escapeIcalText(s: string): string {
  return s
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

function unescapeIcalText(s: string): string {
  return decodeXmlEntities(s)
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

function unfoldIcal(ics: string): string[] {
  return ics.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n[ \t]/g, "").split("\n");
}

function formatIcalUtc(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function normalizeCollectionUrl(raw: string): string {
  const u = new URL(raw);
  if (!u.pathname.endsWith("/")) u.pathname += "/";
  return u.toString();
}

function getAllowedOrigins(): Set<string> {
  const { url, remindersUrl } = cfg();
  const origins = new Set<string>();
  for (const candidate of [url, remindersUrl]) {
    if (!candidate) continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore malformed env value
    }
  }
  return origins;
}

/**
 * Validates that a caller-supplied href or calendarUrl resolves to the exact
 * configured CalDAV origin (preventing SSRF, protocol tricks, userinfo tricks,
 * and path traversal). Returns the canonical URL string or null.
 */
export function resolveCaldavHref(href: string): string | null {
  const trimmed = href.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;

  const { url, remindersUrl } = cfg();
  const base = remindersUrl || url;
  if (!base) return null;

  const allowed = getAllowedOrigins();
  if (allowed.size === 0) return null;

  // Reject protocol-relative URLs, traversal segments (raw or percent-encoded), backslashes, and malformed escapes
  if (trimmed.startsWith("//")) return null;
  let decodedTrimmed: string;
  try {
    decodedTrimmed = decodeURIComponent(trimmed);
  } catch {
    return null;
  }
  if (
    trimmed.includes("..") ||
    trimmed.includes("\\") ||
    decodedTrimmed.includes("..") ||
    decodedTrimmed.includes("\\")
  ) {
    return null;
  }

  let resolved: URL;
  try {
    resolved = new URL(trimmed, base);
  } catch {
    return null;
  }

  if (resolved.protocol !== "https:" && resolved.protocol !== "http:") return null;
  if (resolved.username || resolved.password) return null;
  if (!allowed.has(resolved.origin)) return null;
  if (resolved.pathname.includes("..")) return null;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(resolved.pathname);
  } catch {
    return null;
  }
  if (decodedPath.includes("..") || decodedPath.includes("\\")) return null;
  // Clear fragments/queries so we never forward unexpected query strings
  resolved.hash = "";
  return resolved.toString();
}

function isSafeHttpUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function zonedLocalToUtcIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  tzid: string
): string | null {
  const guessUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  if (Number.isNaN(guessUtc)) return null;
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tzid,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const offsetAt = (ms: number): number => {
      const parts = fmt.formatToParts(new Date(ms));
      const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
      const h = get("hour") === 24 ? 0 : get("hour");
      const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), h, get("minute"), get("second"));
      return asUtc - ms;
    };
    const first = guessUtc - offsetAt(guessUtc);
    const second = guessUtc - offsetAt(first);
    return new Date(second).toISOString();
  } catch {
    return new Date(guessUtc).toISOString();
  }
}

function extractTzid(params: string): string | null {
  const match = /(?:^|;)TZID=(?:"([^"]+)"|([^;]+))/i.exec(params);
  const tz = (match?.[1] ?? match?.[2] ?? "").trim();
  return tz || null;
}

// ── Discover calendar collections via PROPFIND ─────────────────────────────
async function discoverCalendars(): Promise<string[]> {
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:resourcetype/>
    <d:displayname/>
    <c:supported-calendar-component-set/>
  </d:prop>
</d:propfind>`;

  const res = await fetch(cfg().url, {
    method: "PROPFIND",
    headers: {
      Authorization: basicAuth(),
      "Content-Type": "application/xml; charset=utf-8",
      Depth: "1",
    },
    body,
    signal: AbortSignal.timeout(CALDAV_TIMEOUT_MS),
  });

  if (!res.ok) return [];
  const xml = await res.text();
  const baseNormalized = normalizeCollectionUrl(cfg().url);
  const basePath = new URL(baseNormalized).pathname;

  // Parse each <d:response> independently so non-calendar collections
  // (inbox/outbox/proxy) and VTODO-only task lists are never queried as VEVENTs.
  const hrefs: string[] = [];
  const respRe = /<[^>]*:?response\b[^>]*>([\s\S]*?)<\/[^>]*:?response>/gi;
  let rm: RegExpExecArray | null;
  while ((rm = respRe.exec(xml)) !== null) {
    const block = rm[1];
    const rtMatch = /<[^>]*:?resourcetype\b[^>]*>([\s\S]*?)<\/[^>]*:?resourcetype>/i.exec(block);
    if (!rtMatch) continue;
    const isCalendar = /<(?:[a-z0-9_-]+:)?calendar(?:\s[^>]*)?\/?>/i.test(rtMatch[1]);
    if (!isCalendar) continue;

    // Only exclude when explicit <comp name="..."/> entries exist and none is VEVENT
    // (an empty <supported-calendar-component-set/> inside a 404 propstat should not skip).
    const hasAnyComp = /<(?:[a-z0-9_-]+:)?comp\b[^>]*name\s*=\s*["'][^"']+["']/i.test(block);
    const supportsVevent = /<(?:[a-z0-9_-]+:)?comp\b[^>]*name\s*=\s*["']VEVENT["']/i.test(block);
    if (hasAnyComp && !supportsVevent) continue;

    const hrefMatch = /<[^>]*:?href[^>]*>([^<]+)<\/[^>]*:?href>/i.exec(block);
    if (!hrefMatch) continue;
    const href = decodeXmlEntities(hrefMatch[1]).trim();
    if (!href.endsWith("/")) continue;
    const resolved = resolveCaldavHref(href);
    if (!resolved) continue;
    const normalized = normalizeCollectionUrl(resolved);
    if (normalized !== baseNormalized) hrefs.push(normalized);
  }

  // Fallback for servers that omit <resourcetype> calendar markers
  if (hrefs.length === 0) {
    const allHrefRe = /<[^>]*:?href[^>]*>([^<]+)<\/[^>]*:?href>/gi;
    let m: RegExpExecArray | null;
    while ((m = allHrefRe.exec(xml)) !== null) {
      const href = decodeXmlEntities(m[1]).trim();
      if (href !== basePath && href.startsWith(basePath) && href.endsWith("/")) {
        const resolved = resolveCaldavHref(href);
        if (resolved) hrefs.push(normalizeCollectionUrl(resolved));
      }
    }
  }

  return Array.from(new Set(hrefs));
}

// ── Fetch events from a single calendar via REPORT ─────────────────────────
async function fetchCalendarEvents(calPath: string, days: number): Promise<{ ok: boolean; blocks: string[] }> {
  // Start at midnight, not "now" — otherwise today's all-day events (which are
  // stamped 00:00) fall outside the window as soon as the day starts.
  const now       = new Date();
  now.setUTCHours(0, 0, 0, 0);
  const weekAhead = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  const fmt       = (d: Date) =>
    d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

  const url = resolveCaldavHref(calPath);
  if (!url) return { ok: false, blocks: [] };

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <c:calendar-data/>
  </d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VEVENT">
        <c:time-range start="${fmt(now)}" end="${fmt(weekAhead)}"/>
      </c:comp-filter>
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`;

  const res = await fetch(url, {
    method: "REPORT",
    headers: {
      Authorization:  basicAuth(),
      "Content-Type": "application/xml; charset=utf-8",
      Depth:          "1",
    },
    body,
    signal: AbortSignal.timeout(CALDAV_TIMEOUT_MS),
  });

  if (!res.ok) {
    console.error(`CalDAV REPORT ${calPath} → ${res.status} ${res.statusText}`);
    return { ok: false, blocks: [] };
  }
  const xml = await res.text();

  // Extract calendar-data sections (XML-decoded and CDATA-unwrapped)
  const icsBlocks: string[] = [];
  const re = /<[^>]*:?calendar-data[^>]*>([\s\S]*?)<\/[^>]*:?calendar-data>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    icsBlocks.push(decodeXmlEntities(m[1]).trim());
  }
  return { ok: true, blocks: icsBlocks };
}

// ── iCal parser ────────────────────────────────────────────────────────────
export interface CalEvent {
  uid: string;
  summary: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
  joinUrl?: string;
}

export function parseIcalDate(val: string, params = ""): { iso: string; allDay: boolean } | null {
  const v = val.trim();
  if (!v) return null;

  const isDateValue = /(?:^|;)VALUE=DATE(?:;|$)/i.test(params);
  if (isDateValue || /^\d{8}$/.test(v)) {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
    if (!m) return null;
    const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime())) return null;
    return { iso: d.toISOString(), allDay: true };
  }

  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/i.exec(v);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, zFlag] = m;
  const tzid = zFlag ? null : extractTzid(params);
  if (tzid) {
    const iso = zonedLocalToUtcIso(Number(y), Number(mo), Number(d), Number(h), Number(mi), Number(s), tzid);
    return iso ? { iso, allDay: false } : null;
  }

  const dt = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`);
  if (Number.isNaN(dt.getTime())) return null;
  return { iso: dt.toISOString(), allDay: false };
}

function splitIcalLine(raw: string): { header: string; val: string } | null {
  let inQuotes = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ":" && !inQuotes) {
      return { header: raw.slice(0, i), val: raw.slice(i + 1) };
    }
  }
  return null;
}

export function parseIcsBlock(ics: string): CalEvent | null {
  const lines = unfoldIcal(ics);

  let inEvent = false;
  let depth = 0;
  let cancelled = false;
  const ev: Partial<CalEvent> = {};

  for (const raw of lines) {
    const upper = raw.toUpperCase();
    if (upper === "BEGIN:VEVENT") { inEvent = true; depth = 0; continue; }
    if (!inEvent) continue;
    if (upper.startsWith("BEGIN:")) { depth++; continue; }
    if (upper === "END:VEVENT" && depth === 0) { inEvent = false; break; }
    if (upper.startsWith("END:")) { depth = Math.max(0, depth - 1); continue; }
    if (depth > 0) continue; // Ignore nested VALARM properties

    const split = splitIcalLine(raw);
    if (!split) continue;
    const { header, val } = split;
    const semi = header.indexOf(";");
    const key = (semi === -1 ? header : header.slice(0, semi)).toUpperCase();
    const params = semi === -1 ? "" : header.slice(semi + 1);

    if (key === "STATUS" && val.trim().toUpperCase() === "CANCELLED") {
      cancelled = true;
    } else if (key === "UID") {
      ev.uid = val.trim();
    } else if (key === "SUMMARY") {
      ev.summary = unescapeIcalText(val).replace(/\n/g, " ").trim();
    } else if (key === "LOCATION") {
      const loc = unescapeIcalText(val).replace(/\n/g, " ").trim();
      if (loc) ev.location = loc;
    } else if (key === "URL" || key === "X-GOOGLE-CONFERENCE") {
      const safe = isSafeHttpUrl(unescapeIcalText(val));
      if (safe) ev.joinUrl = safe;
    } else if (key === "DESCRIPTION" && !ev.joinUrl) {
      const desc = unescapeIcalText(val);
      const match = desc.match(/https?:\/\/(?:[^\s]+\.)?(?:teams\.microsoft\.com|meet\.google\.com|zoom\.us|whereby\.com|webex\.com)[^\s]*/i);
      if (match) {
        const safe = isSafeHttpUrl(match[0]);
        if (safe) ev.joinUrl = safe;
      }
    } else if (key === "DTSTART") {
      const parsed = parseIcalDate(val, params);
      if (parsed) {
        ev.start = parsed.iso;
        ev.allDay = parsed.allDay;
      }
    } else if (key === "DTEND") {
      const parsed = parseIcalDate(val, params);
      if (parsed) ev.end = parsed.iso;
    }
  }

  if (cancelled || !ev.uid || !ev.summary || !ev.start) return null;
  return ev as CalEvent;
}

// ── Shared fetch (GET /api/integrations/calendar and /api/aknclient/calendar) ──
export async function fetchCalendarPayload(opts: { days?: number; limit?: number } = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const days  = opts.days  ?? 7;
  const limit = opts.limit ?? 10;
  const { url, user, pass } = cfg();
  if (!url || !user || !pass) {
    return { status: 200, body: { events: [], status: "unconfigured" } };
  }

  try {
    const calPaths = await discoverCalendars();

    // If discovery returned nothing, try a direct REPORT on the base URL
    const paths = calPaths.length > 0 ? calPaths : [new URL(url).pathname];

    const results = await Promise.all(paths.map((p) => fetchCalendarEvents(p, days)));

    // Every collection erroring is a failure, not an empty week
    if (!results.some((r) => r.ok)) {
      return { status: 502, body: { events: [], status: "error" } };
    }

    const icsBlocks = results.flatMap((r) => r.blocks);

    const now       = Date.now();
    const weekAhead = now + days * 24 * 60 * 60 * 1000;
    const midnight  = new Date();
    midnight.setUTCHours(0, 0, 0, 0);

    const seenEvents = new Set<string>();
    const events: CalEvent[] = [];
    for (const e of icsBlocks.map(parseIcsBlock)) {
      if (!e) continue;
      const t = new Date(e.start).getTime();
      if (Number.isNaN(t)) continue;
      // All-day events sit at 00:00 — keep them for the whole of their day
      const cutoff = e.allDay ? midnight.getTime() : now - 60_000;
      if (t < cutoff || t > weekAhead) continue;
      const dedupKey = `${e.uid}::${e.start}`;
      if (seenEvents.has(dedupKey)) continue;
      seenEvents.add(dedupKey);
      events.push(e);
    }

    events.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());

    return { status: 200, body: { events: events.slice(0, limit), status: "ok", fetchedAt: new Date().toISOString() } };
  } catch (err) {
    console.error("CalDAV error:", err);
    return { status: 502, body: { events: [], status: "error" } };
  }
}

// ── CalDAV VTODO Reminders ──────────────────────────────────────────────────

export interface CalReminder {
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

export interface CreateReminderInput {
  summary: string;
  due?: string | null;
  priority?: number | null;
  notes?: string | null;
  calendarUrl?: string | null;
}

export interface ToggleReminderInput {
  href: string;
  etag?: string | null;
  completed: boolean;
}

export interface ReminderOpResult {
  ok: boolean;
  status: number;
  reminder?: CalReminder;
  error?: string;
}

function parseDueValue(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  if (/^\d{8}$/.test(v)) {
    return `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`;
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (m) {
    const [, y, mo, d, h, mi, s] = m;
    return new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`).toISOString();
  }
  const parsed = new Date(v);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function formatDueLine(due: string): string | null {
  const trimmed = due.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `DUE;VALUE=DATE:${trimmed.replace(/-/g, "")}`;
  }
  if (/^\d{8}$/.test(trimmed)) {
    return `DUE;VALUE=DATE:${trimmed}`;
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return null;
  return `DUE:${formatIcalUtc(d)}`;
}

function parseSingleVtodo(
  ics: string,
  meta: { href: string; etag: string | null; calendarUrl: string }
): CalReminder | null {
  const lines = unfoldIcal(ics);
  let inTodo = false;
  let depth = 0;

  let uid = "";
  let summary = "";
  let due: string | null = null;
  let priority = 0;
  let completed = false;
  let notes: string | null = null;

  for (const raw of lines) {
    const upper = raw.toUpperCase();
    if (upper === "BEGIN:VTODO") {
      inTodo = true;
      depth = 0;
      continue;
    }
    if (!inTodo) continue;
    if (upper.startsWith("BEGIN:")) {
      depth++;
      continue;
    }
    if (upper === "END:VTODO" && depth === 0) {
      inTodo = false;
      break;
    }
    if (upper.startsWith("END:")) {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth > 0) continue; // Ignore nested VALARM properties

    const split = splitIcalLine(raw);
    if (!split) continue;
    const { header, val } = split;
    const semi = header.indexOf(";");
    const key = (semi === -1 ? header : header.slice(0, semi)).toUpperCase();

    switch (key) {
      case "UID":
        uid = val.trim();
        break;
      case "SUMMARY":
        summary = unescapeIcalText(val).trim();
        break;
      case "DUE":
        due = parseDueValue(val);
        break;
      case "PRIORITY": {
        const n = Number.parseInt(val.trim(), 10);
        priority = Number.isFinite(n) && n >= 0 && n <= 9 ? n : 0;
        break;
      }
      case "STATUS":
        if (val.trim().toUpperCase() === "COMPLETED") completed = true;
        break;
      case "COMPLETED":
        if (val.trim()) completed = true;
        break;
      case "PERCENT-COMPLETE": {
        const pct = Number.parseInt(val.trim(), 10);
        if (pct >= 100) completed = true;
        break;
      }
      case "DESCRIPTION": {
        const desc = unescapeIcalText(val).trim();
        notes = desc || null;
        break;
      }
      default:
        break;
    }
  }

  if (!uid || !summary) return null;
  return {
    uid,
    href: meta.href,
    etag: meta.etag,
    calendarUrl: meta.calendarUrl,
    summary,
    due,
    priority,
    completed,
    notes,
  };
}

/** Parse a CalDAV multistatus XML response containing VTODO resources. */
export function parseVtodoMultistatus(xml: string, calendarUrl: string): CalReminder[] {
  const reminders: CalReminder[] = [];
  const respRe = /<[^>]*:?response\b[^>]*>([\s\S]*?)<\/[^>]*:?response>/gi;
  let rm: RegExpExecArray | null;

  while ((rm = respRe.exec(xml)) !== null) {
    const block = rm[1];
    const hrefMatch = /<[^>]*:?href[^>]*>([^<]+)<\/[^>]*:?href>/i.exec(block);
    const dataMatch = /<[^>]*:?calendar-data[^>]*>([\s\S]*?)<\/[^>]*:?calendar-data>/i.exec(block);
    if (!hrefMatch || !dataMatch) continue;

    const etagMatch = /<[^>]*:?getetag[^>]*>([^<]+)<\/[^>]*:?getetag>/i.exec(block);
    const href = decodeXmlEntities(hrefMatch[1]).trim();
    const etag = etagMatch ? decodeXmlEntities(etagMatch[1]).trim() : null;
    const ics = decodeXmlEntities(dataMatch[1]);

    const parsed = parseSingleVtodo(ics, { href, etag, calendarUrl });
    if (parsed) reminders.push(parsed);
  }

  return reminders;
}

/** Serialize a new RFC 5545 VCALENDAR/VTODO payload with CRLF line endings. */
export function serializeVtodo(input: {
  uid: string;
  summary: string;
  due?: string | null;
  priority?: number | null;
  notes?: string | null;
  now?: Date;
}): string {
  const stamp = formatIcalUtc(input.now ?? new Date());
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//startpage.akn.me.uk//Reminders//EN",
    "BEGIN:VTODO",
    `UID:${input.uid.replace(/[\r\n]/g, "")}`,
    `DTSTAMP:${stamp}`,
    `CREATED:${stamp}`,
    `LAST-MODIFIED:${stamp}`,
    `SUMMARY:${escapeIcalText(input.summary.trim())}`,
    "STATUS:NEEDS-ACTION",
    "PERCENT-COMPLETE:0",
  ];

  if (input.due) {
    const dueLine = formatDueLine(input.due);
    if (dueLine) lines.push(dueLine);
  }
  if (typeof input.priority === "number" && Number.isFinite(input.priority)) {
    const clamped = Math.min(Math.max(Math.round(input.priority), 0), 9);
    if (clamped > 0) lines.push(`PRIORITY:${clamped}`);
  }
  if (input.notes && input.notes.trim()) {
    lines.push(`DESCRIPTION:${escapeIcalText(input.notes.trim())}`);
  }

  lines.push("END:VTODO", "END:VCALENDAR", "");
  return lines.join("\r\n");
}

/**
 * Updates STATUS, PERCENT-COMPLETE, COMPLETED, and LAST-MODIFIED on an existing
 * VTODO ICS document while preserving all other properties and nested VALARMs.
 */
export function applyVtodoCompletion(ics: string, completed: boolean, now = new Date()): string {
  const stamp = formatIcalUtc(now);
  const rawLines = unfoldIcal(ics);
  const out: string[] = [];

  let inTodo = false;
  let depth = 0;
  let inserted = false;

  const dropKeys = new Set(["STATUS", "COMPLETED", "PERCENT-COMPLETE", "LAST-MODIFIED"]);

  for (const line of rawLines) {
    const upper = line.toUpperCase();
    if (upper === "BEGIN:VTODO") {
      inTodo = true;
      depth = 0;
      inserted = false;
      out.push(line);
      continue;
    }

    if (inTodo && depth === 0 && upper === "END:VTODO") {
      if (!inserted) {
        out.push(`LAST-MODIFIED:${stamp}`);
        if (completed) {
          out.push("STATUS:COMPLETED");
          out.push("PERCENT-COMPLETE:100");
          out.push(`COMPLETED:${stamp}`);
        } else {
          out.push("STATUS:NEEDS-ACTION");
          out.push("PERCENT-COMPLETE:0");
        }
        inserted = true;
      }
      inTodo = false;
      out.push(line);
      continue;
    }

    if (inTodo) {
      if (upper.startsWith("BEGIN:")) {
        if (depth === 0 && !inserted) {
          out.push(`LAST-MODIFIED:${stamp}`);
          if (completed) {
            out.push("STATUS:COMPLETED");
            out.push("PERCENT-COMPLETE:100");
            out.push(`COMPLETED:${stamp}`);
          } else {
            out.push("STATUS:NEEDS-ACTION");
            out.push("PERCENT-COMPLETE:0");
          }
          inserted = true;
        }
        depth++;
        out.push(line);
        continue;
      }
      if (upper.startsWith("END:")) {
        depth = Math.max(0, depth - 1);
        out.push(line);
        continue;
      }
      if (depth === 0) {
        const colon = line.indexOf(":");
        if (colon !== -1) {
          const header = line.slice(0, colon);
          const semi = header.indexOf(";");
          const key = (semi === -1 ? header : header.slice(0, semi)).toUpperCase();
          if (dropKeys.has(key)) continue;
        }
      }
    }

    out.push(line);
  }

  return out.join("\r\n") + (out[out.length - 1] === "" ? "" : "\r\n");
}

async function discoverVtodoCalendars(baseUrl: string): Promise<string[]> {
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:resourcetype/>
    <d:displayname/>
    <c:supported-calendar-component-set/>
  </d:prop>
</d:propfind>`;

  const res = await fetch(baseUrl, {
    method: "PROPFIND",
    headers: {
      Authorization: basicAuth(),
      "Content-Type": "application/xml; charset=utf-8",
      Depth: "1",
    },
    body,
    signal: AbortSignal.timeout(CALDAV_TIMEOUT_MS),
  });

  if (!res.ok) return [];
  const xml = await res.text();
  const results: string[] = [];

  const respRe = /<[^>]*:?response\b[^>]*>([\s\S]*?)<\/[^>]*:?response>/gi;
  let rm: RegExpExecArray | null;
  while ((rm = respRe.exec(xml)) !== null) {
    const block = rm[1];
    const isCalendar = /<[^>]*:?calendar\b[^>]*\/?>/i.test(block);
    if (!isCalendar) continue;

    const hasCompSet = /supported-calendar-component-set/i.test(block);
    const supportsVtodo = /<[^>]*:?comp[^>]*name\s*=\s*["']VTODO["']/i.test(block);
    if (hasCompSet && !supportsVtodo) continue;

    const hrefMatch = /<[^>]*:?href[^>]*>([^<]+)<\/[^>]*:?href>/i.exec(block);
    if (!hrefMatch) continue;
    const href = decodeXmlEntities(hrefMatch[1]).trim();
    if (!href.endsWith("/")) continue;
    const resolved = resolveCaldavHref(href);
    if (!resolved) continue;
    results.push(normalizeCollectionUrl(resolved));
  }

  return Array.from(new Set(results));
}

async function fetchCalendarTodos(calendarUrl: string): Promise<{ ok: boolean; reminders: CalReminder[] }> {
  const targetUrl = resolveCaldavHref(calendarUrl);
  if (!targetUrl) return { ok: false, reminders: [] };

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:getetag/>
    <c:calendar-data/>
  </d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VTODO"/>
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`;

  const res = await fetch(targetUrl, {
    method: "REPORT",
    headers: {
      Authorization: basicAuth(),
      "Content-Type": "application/xml; charset=utf-8",
      Depth: "1",
    },
    body,
    signal: AbortSignal.timeout(CALDAV_TIMEOUT_MS),
  });

  if (!res.ok) {
    console.error(`CalDAV VTODO REPORT → ${res.status}`);
    return { ok: false, reminders: [] };
  }

  const xml = await res.text();
  return { ok: true, reminders: parseVtodoMultistatus(xml, calendarUrl) };
}

function sortReminders(items: CalReminder[]): CalReminder[] {
  return [...items].sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    if (a.due && b.due) {
      const diff = new Date(a.due).getTime() - new Date(b.due).getTime();
      if (diff !== 0) return diff;
    } else if (a.due !== b.due) {
      return a.due ? -1 : 1;
    }
    const pa = a.priority > 0 ? a.priority : 10;
    const pb = b.priority > 0 ? b.priority : 10;
    if (pa !== pb) return pa - pb;
    return a.summary.localeCompare(b.summary);
  });
}

export async function fetchReminders(opts: { includeCompleted?: boolean; limit?: number } = {}): Promise<{
  status: number;
  body: {
    reminders: CalReminder[];
    status: "ok" | "unconfigured" | "error";
    fetchedAt?: string;
  };
}> {
  const { url, remindersUrl, user, pass } = cfg();
  const baseUrl = remindersUrl || url;
  if (!baseUrl || !user || !pass) {
    return { status: 200, body: { reminders: [], status: "unconfigured" } };
  }

  const includeCompleted = opts.includeCompleted ?? false;
  const limit = opts.limit ?? 100;

  try {
    let calUrls: string[];
    if (remindersUrl) {
      const normalized = normalizeCollectionUrl(remindersUrl);
      const discovered = await discoverVtodoCalendars(normalized).catch(() => []);
      calUrls = discovered.length > 0 ? discovered : [normalized];
    } else {
      const discovered = await discoverVtodoCalendars(url);
      calUrls = discovered.length > 0 ? discovered : [normalizeCollectionUrl(url)];
    }

    const results = await Promise.all(calUrls.map((cu) => fetchCalendarTodos(cu)));
    if (!results.some((r) => r.ok)) {
      return { status: 502, body: { reminders: [], status: "error" } };
    }

    const dedup = new Map<string, CalReminder>();
    for (const r of results.flatMap((x) => x.reminders)) {
      if (!includeCompleted && r.completed) continue;
      dedup.set(r.href || r.uid, r);
    }

    const reminders = sortReminders(Array.from(dedup.values())).slice(0, limit);
    return { status: 200, body: { reminders, status: "ok", fetchedAt: new Date().toISOString() } };
  } catch {
    console.error("CalDAV VTODO fetch error");
    return { status: 502, body: { reminders: [], status: "error" } };
  }
}

export async function createReminder(input: CreateReminderInput): Promise<ReminderOpResult> {
  const { url, remindersUrl, user, pass } = cfg();
  const baseUrl = remindersUrl || url;
  if (!baseUrl || !user || !pass) {
    return { ok: false, status: 503, error: "CalDAV not configured" };
  }

  const summary = input.summary.trim();
  if (!summary || summary.length > 500) {
    return { ok: false, status: 400, error: "summary is required (1-500 chars)" };
  }

  let targetCollection: string;
  if (input.calendarUrl) {
    const resolved = resolveCaldavHref(input.calendarUrl);
    if (!resolved) {
      return { ok: false, status: 400, error: "Invalid calendarUrl origin" };
    }
    targetCollection = normalizeCollectionUrl(resolved);
  } else if (remindersUrl) {
    targetCollection = normalizeCollectionUrl(remindersUrl);
  } else {
    const discovered = await discoverVtodoCalendars(url).catch(() => []);
    if (discovered.length === 0) {
      return { ok: false, status: 502, error: "No VTODO-capable calendar found" };
    }
    targetCollection = discovered[0];
  }

  const uid = randomUUID();
  const targetUrl = `${targetCollection}${uid}.ics`;
  const validated = resolveCaldavHref(targetUrl);
  if (!validated) {
    return { ok: false, status: 400, error: "Invalid target reminder URL" };
  }

  const body = serializeVtodo({
    uid,
    summary,
    due: input.due ?? null,
    priority: input.priority ?? null,
    notes: input.notes ?? null,
  });

  try {
    const res = await fetch(validated, {
      method: "PUT",
      headers: {
        Authorization: basicAuth(),
        "Content-Type": "text/calendar; charset=utf-8",
        "If-None-Match": "*",
      },
      body,
      signal: AbortSignal.timeout(CALDAV_TIMEOUT_MS),
    });

    if (!res.ok) {
      return { ok: false, status: 502, error: `CalDAV PUT failed (${res.status})` };
    }

    const parsed = parseSingleVtodo(body, {
      href: new URL(validated).pathname,
      etag: res.headers.get("etag"),
      calendarUrl: targetCollection,
    });
    if (!parsed) {
      return { ok: false, status: 502, error: "Failed to parse created reminder" };
    }
    return { ok: true, status: 201, reminder: parsed };
  } catch {
    return { ok: false, status: 502, error: "CalDAV PUT request failed" };
  }
}

export async function toggleReminder(input: ToggleReminderInput): Promise<ReminderOpResult> {
  const { url, remindersUrl, user, pass } = cfg();
  const baseUrl = remindersUrl || url;
  if (!baseUrl || !user || !pass) {
    return { ok: false, status: 503, error: "CalDAV not configured" };
  }

  const targetUrl = resolveCaldavHref(input.href);
  if (!targetUrl) {
    return { ok: false, status: 400, error: "Invalid reminder href" };
  }

  try {
    const getRes = await fetch(targetUrl, {
      method: "GET",
      headers: { Authorization: basicAuth() },
      signal: AbortSignal.timeout(CALDAV_TIMEOUT_MS),
    });
    if (getRes.status === 404) {
      return { ok: false, status: 404, error: "Reminder not found" };
    }
    if (!getRes.ok) {
      return { ok: false, status: 502, error: `CalDAV GET failed (${getRes.status})` };
    }

    const existingIcs = await getRes.text();
    const etag = input.etag?.trim() || getRes.headers.get("etag") || undefined;
    const updatedIcs = applyVtodoCompletion(existingIcs, input.completed);

    const putHeaders: Record<string, string> = {
      Authorization: basicAuth(),
      "Content-Type": "text/calendar; charset=utf-8",
    };
    if (etag) putHeaders["If-Match"] = etag;

    const putRes = await fetch(targetUrl, {
      method: "PUT",
      headers: putHeaders,
      body: updatedIcs,
      signal: AbortSignal.timeout(CALDAV_TIMEOUT_MS),
    });

    if (putRes.status === 412) {
      return { ok: false, status: 409, error: "Reminder changed remotely (ETag mismatch)" };
    }
    if (!putRes.ok) {
      return { ok: false, status: 502, error: `CalDAV PUT failed (${putRes.status})` };
    }

    const parsedUrl = new URL(targetUrl);
    const parentPath = parsedUrl.pathname.slice(0, parsedUrl.pathname.lastIndexOf("/") + 1);
    const reminder = parseSingleVtodo(updatedIcs, {
      href: parsedUrl.pathname,
      etag: putRes.headers.get("etag") || etag || null,
      calendarUrl: `${parsedUrl.origin}${parentPath}`,
    });

    if (!reminder) {
      return { ok: false, status: 502, error: "Failed to parse updated reminder" };
    }
    return { ok: true, status: 200, reminder };
  } catch {
    return { ok: false, status: 502, error: "CalDAV update request failed" };
  }
}
