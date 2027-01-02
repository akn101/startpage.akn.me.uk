import ICAL from "ical.js";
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

const DAY_MS = 24 * 60 * 60 * 1000;

// ── Calendar exclusion (tracker calendars) ─────────────────────────────────
export const DEFAULT_EXCLUDED_CALENDARS = ["worklog", "Location Tracking", "Siri Suggestions", "Scheduled Reminders"];

export function excludedCalendars(): string[] {
  const raw = process.env.STARTPAGE_CALENDAR_EXCLUDE;
  const list = raw !== undefined && raw.trim() !== ""
    ? raw.split(",")
    : DEFAULT_EXCLUDED_CALENDARS;
  return list.map((n) => n.trim().toLowerCase()).filter(Boolean);
}

export function isExcludedCalendar(name: string, excluded = excludedCalendars()): boolean {
  return excluded.includes(name.trim().toLowerCase());
}

// ── Discover calendar collections via PROPFIND ─────────────────────────────
export interface CalendarCollection { path: string; name: string }

function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");
}

/** Parse a PROPFIND multistatus, one <response> at a time. */
export function parseCalendarCollections(xml: string, basePath: string): CalendarCollection[] {
  const out: CalendarCollection[] = [];
  const respRe = /<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi;
  let m: RegExpExecArray | null;
  while ((m = respRe.exec(xml)) !== null) {
    const block = m[1];
    const href = block.match(/<(?:[\w-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?href>/i)?.[1];
    if (!href) continue;
    const rt = block.match(/<(?:[\w-]+:)?resourcetype\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?resourcetype>/i)?.[1] ?? "";
    // Real calendar collections only: <calendar/>, not schedule-inbox/outbox/notification
    if (!/<(?:[\w-]+:)?calendar(?:\s[^>]*)?\/?>/i.test(rt)) continue;
    // Skip VTODO-only task lists when explicit <comp name="..."/> entries exist and none is VEVENT
    const hasAnyComp = /<(?:[\w-]+:)?comp\b[^>]*name\s*=\s*["'][^"']+["']/i.test(block);
    const supportsVevent = /<(?:[\w-]+:)?comp\b[^>]*name\s*=\s*["']VEVENT["']/i.test(block);
    if (hasAnyComp && !supportsVevent) continue;
    const path = decodeXml(href.trim());
    if (!path.endsWith("/")) continue;
    if (path === basePath && !/<(?:[\w-]+:)?calendar(?:\s[^>]*)?\/?>/i.test(rt)) continue;
    const dn = block.match(/<(?:[\w-]+:)?displayname\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?displayname>/i)?.[1] ?? "";
    out.push({ path, name: decodeXml(dn).trim() });
  }
  return out;
}

async function discoverCalendars(): Promise<CalendarCollection[]> {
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
  const basePath = new URL(normalizeCollectionUrl(cfg().url)).pathname;
  return parseCalendarCollections(xml, basePath)
    .map((c) => {
      const resolved = resolveCaldavHref(c.path);
      return resolved ? { ...c, path: resolved } : null;
    })
    .filter((c): c is CalendarCollection => c !== null);
}

// ── Fetch events from a single calendar via REPORT ─────────────────────────
async function fetchCalendarEvents(calPath: string, days: number): Promise<{ ok: boolean; blocks: string[] }> {
  const now = new Date();
  now.setUTCHours(0, 0, 0, 0);
  const weekAhead = new Date(now.getTime() + days * DAY_MS);
  const fmt = (d: Date) =>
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
      Authorization: basicAuth(),
      "Content-Type": "application/xml; charset=utf-8",
      Depth: "1",
    },
    body,
    signal: AbortSignal.timeout(CALDAV_TIMEOUT_MS),
  });

  if (!res.ok) {
    console.error(`CalDAV REPORT ${calPath} → ${res.status} ${res.statusText}`);
    return { ok: false, blocks: [] };
  }
  const xml = await res.text();

  const icsBlocks: string[] = [];
  const re = /<(?:[\w-]+:)?calendar-data\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?calendar-data>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    icsBlocks.push(decodeXmlEntities(m[1]).trim());
  }
  return { ok: true, blocks: icsBlocks };
}

// ── iCal event interface ───────────────────────────────────────────────────
export interface CalEvent {
  uid: string;
  summary: string;
  start: string;
  end: string;
  allDay: boolean;
  calendar?: string;
  location?: string;
  joinUrl?: string;
}

const MAX_ITERATIONS = 5000;

function validTz(tzid: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tzid }); return true; } catch { return false; }
}

function tzOffsetMs(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23",
    year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(new Date(utcMs));
  const g = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - Math.floor(utcMs / 1000) * 1000;
}

/** Wall-clock fields in an IANA zone → UTC ms (DST-gap safe enough: second pass). */
function wallToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const first = guess - tzOffsetMs(guess, tz);
  return guess - tzOffsetMs(first, tz);
}

/** Zone used for floating times (no TZID, no Z). Default: the server's zone. */
function floatingZone(): string | null {
  const z = process.env.STARTPAGE_CALENDAR_TZ;
  return z && validTz(z) ? z : null;
}

/** Convert an ICAL.Time (any zone kind) to UTC epoch ms. */
function toUtcMs(t: ICAL.Time): number {
  if (t.isDate) return Date.UTC(t.year, t.month - 1, t.day);
  const tzid = t.zone?.tzid;
  if (!tzid || tzid === "UTC" || tzid === "Z") return Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
  if (tzid === "floating") {
    const fz = floatingZone();
    if (fz) return wallToUtc(t.year, t.month, t.day, t.hour, t.minute, t.second, fz);
    return new Date(t.year, t.month - 1, t.day, t.hour, t.minute, t.second).getTime();
  }
  if (validTz(tzid)) return wallToUtc(t.year, t.month, t.day, t.hour, t.minute, t.second, tzid);
  return t.toUnixTime() * 1000; // custom VTIMEZONE (registered)
}

function registerTimezones(root: ICAL.Component) {
  for (const vtz of root.getAllSubcomponents("vtimezone")) {
    const tzid = vtz.getFirstPropertyValue("tzid") as string | null;
    if (!tzid || validTz(tzid)) continue; // IANA names are resolved through Intl
    try {
      const tz = new ICAL.Timezone(vtz);
      ICAL.TimezoneService.register(tz);
    } catch { /* ignore broken VTIMEZONE */ }
  }
}

/** Fix a property whose TZID is IANA but unknown to ical.js: keep tzid on the time. */
function withTzid(time: ICAL.Time, tzid: string | undefined): ICAL.Time {
  if (!tzid || time.isDate || time.zone?.tzid === tzid) return time;
  if (time.zone && time.zone.tzid !== "floating") return time;
  const fixed = time.clone();
  fixed.zone = { tzid } as unknown as ICAL.Timezone;
  return fixed;
}

function propTzid(ve: ICAL.Component, name: string): string | undefined {
  const p = ve.getFirstProperty(name);
  const t = p?.getParameter("tzid");
  return typeof t === "string" ? t : undefined;
}

function cleanText(v: string): string {
  return v.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function joinUrlOf(ve: ICAL.Component): string | undefined {
  const url = ve.getFirstPropertyValue("url");
  if (url) {
    const safe = isSafeHttpUrl(String(url));
    if (safe) return safe;
  }
  const g = ve.getFirstPropertyValue("x-google-conference");
  if (g) {
    const safe = isSafeHttpUrl(String(g));
    if (safe) return safe;
  }
  const desc = ve.getFirstPropertyValue("description");
  if (typeof desc === "string") {
    const match = desc.match(/https?:\/\/(?:[^\s\\]+\.)?(?:teams\.microsoft\.com|meet\.google\.com|zoom\.us|whereby\.com|webex\.com)[^\s\\]*/i);
    if (match) return isSafeHttpUrl(match[0]);
  }
  return undefined;
}

interface Win { fromMs: number; toMs: number; now: number; dayStartMs: number }

/**
 * Parse the ICS blocks of one calendar and expand every occurrence that is
 * still relevant: timed events that have not ended and start before `toMs`,
 * all-day events from today (UTC midnight) on.
 */
export function expandIcsBlocks(blocks: string[], calendar: string, win: Win): CalEvent[] {
  const out: CalEvent[] = [];

  for (const ics of blocks) {
    let root: ICAL.Component;
    try {
      root = new ICAL.Component(ICAL.parse(ics));
    } catch (err) {
      console.error("CalDAV: unparseable ICS block", err);
      continue;
    }
    registerTimezones(root);

    // Group VEVENTs by UID: master + RECURRENCE-ID overrides
    const byUid = new Map<string, { master?: ICAL.Component; overrides: ICAL.Component[] }>();
    for (const ve of root.getAllSubcomponents("vevent")) {
      const uid = ve.getFirstPropertyValue("uid");
      if (typeof uid !== "string") continue;
      const g = byUid.get(uid) ?? { overrides: [] };
      if (ve.hasProperty("recurrence-id")) g.overrides.push(ve); else g.master = g.master ?? ve;
      byUid.set(uid, g);
    }

    for (const [uid, g] of byUid) {
      const base = g.master ?? g.overrides[0];
      if (!base) continue;

      const mkEvent = (ve: ICAL.Component, startT: ICAL.Time, endT: ICAL.Time | null, recurring: boolean): void => {
        if (String(ve.getFirstPropertyValue("status") ?? "").toUpperCase() === "CANCELLED") return;
        const summaryRaw = ve.getFirstPropertyValue("summary");
        if (typeof summaryRaw !== "string" || !summaryRaw) return;
        const allDay = startT.isDate;
        const startMs = toUtcMs(startT);
        let endMs: number;
        if (endT) endMs = toUtcMs(endT);
        else endMs = allDay ? startMs + DAY_MS : startMs;
        if (endMs < startMs) endMs = startMs;

        if (startMs > win.toMs) return;
        if (allDay) { if (endMs <= win.dayStartMs) return; }
        else if (endMs <= win.now && !(endMs === startMs && startMs >= win.now - 60_000)) return;

        const location = ve.getFirstPropertyValue("location");
        const ev: CalEvent = {
          uid: recurring ? `${uid}@${new Date(startMs).toISOString()}` : uid,
          summary: cleanText(summaryRaw),
          start: new Date(startMs).toISOString(),
          end: new Date(endMs).toISOString(),
          allDay,
          calendar,
        };
        if (typeof location === "string" && location) ev.location = location;
        const join = joinUrlOf(ve);
        if (join) ev.joinUrl = join;
        out.push(ev);
      };

      const dtstartProp = base.getFirstProperty("dtstart");
      if (!dtstartProp) continue;
      const startOf = (ve: ICAL.Component) => withTzid(ve.getFirstPropertyValue("dtstart") as ICAL.Time, propTzid(ve, "dtstart"));
      const endOf = (ve: ICAL.Component): ICAL.Time | null => {
        const e = ve.getFirstPropertyValue("dtend") as ICAL.Time | null;
        return e ? withTzid(e, propTzid(ve, "dtend") ?? propTzid(ve, "dtstart")) : null;
      };

      try {
        if (g.master && g.master.hasProperty("rrule")) {
          // Duration of the master in real time, applied to each occurrence
          const mStart = startOf(g.master);
          const mEnd = endOf(g.master);
          const durMs = mEnd ? toUtcMs(mEnd) - toUtcMs(mStart) : (mStart.isDate ? DAY_MS : 0);
          const overridden = new Set<string>();
          for (const o of g.overrides) {
            const rid = o.getFirstPropertyValue("recurrence-id") as ICAL.Time;
            overridden.add(String(toUtcMs(withTzid(rid, propTzid(o, "recurrence-id")))));
          }

          // Iterate the master's own rule; apply overrides at their recurrence-id
          const iter = new ICAL.Event(g.master).iterator();
          let n = 0;
          for (let next = iter.next(); next && n < MAX_ITERATIONS; next = iter.next(), n++) {
            const t = withTzid(next, propTzid(g.master, "dtstart"));
            const ms = toUtcMs(t);
            if (ms > win.toMs) break;
            if (overridden.has(String(ms))) continue; // replaced below
            const startT = t;
            let endT: ICAL.Time | null = null;
            let endOverride: number | null = null;
            if (mEnd) endOverride = ms + durMs;
            if (endOverride !== null) {
              if (startT.isDate) { endT = startT.clone(); endT.adjust(Math.round(durMs / DAY_MS), 0, 0, 0); }
              else { endT = ICAL.Time.fromJSDate(new Date(endOverride), true); }
            }
            mkEvent(g.master, startT, endT, true);
          }
          for (const o of g.overrides) mkEvent(o, startOf(o), endOf(o), true);
        } else {
          // Single event (or orphan override whose master is outside the range)
          mkEvent(base, startOf(base), endOf(base), base.hasProperty("recurrence-id"));
          for (const o of g.overrides) if (o !== base) mkEvent(o, startOf(o), endOf(o), true);
        }
      } catch (err) {
        console.error(`CalDAV: could not expand event ${uid}`, err);
      }
    }
  }

  return out;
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
  const days = opts.days ?? 7;
  const limit = opts.limit ?? 10;
  const { url, user, pass } = cfg();
  if (!url || !user || !pass) {
    return { status: 200, body: { events: [], status: "unconfigured" } };
  }

  try {
    const cals = await discoverCalendars();
    const excluded = excludedCalendars();
    const wanted = cals.filter((c) => !isExcludedCalendar(c.name, excluded));

    const targets: CalendarCollection[] = cals.length > 0 ? wanted : [{ path: new URL(url).pathname, name: "" }];
    if (targets.length === 0) {
      return { status: 200, body: { events: [], status: "ok", fetchedAt: new Date().toISOString() } };
    }

    const results = await Promise.all(targets.map((c) => fetchCalendarEvents(c.path, days)));
    if (!results.some((r) => r.ok)) {
      return { status: 502, body: { events: [], status: "error" } };
    }

    const now = Date.now();
    const midnight = new Date();
    midnight.setUTCHours(0, 0, 0, 0);
    const win: Win = { fromMs: now, toMs: now + days * DAY_MS, now, dayStartMs: midnight.getTime() };

    const seen = new Set<string>();
    const events: CalEvent[] = [];
    for (const e of results.flatMap((r, i) => expandIcsBlocks(r.blocks, targets[i].name, win))) {
      const key = `${e.uid}::${e.start}`;
      if (seen.has(key)) continue;
      seen.add(key);
      events.push(e);
    }

    events.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());

    return { status: 200, body: { events: events.slice(0, limit), status: "ok", fetchedAt: new Date().toISOString() } };
  } catch (err) {
    console.error("CalDAV error:", err);
    return { status: 502, body: { events: [], status: "error" } };
  }
}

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

export const MAX_REMINDER_SUMMARY_LEN = 500;
export const MAX_REMINDER_NOTES_LEN = 4000;

function isValidCalendarDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0
): boolean {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day &&
    d.getUTCHours() === hour &&
    d.getUTCMinutes() === minute &&
    d.getUTCSeconds() === second
  );
}

/** Validate and normalize a user-supplied reminder due date/timestamp. */
export function normalizeReminderDue(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const isoDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoDate) {
    const [, y, mo, d] = isoDate;
    return isValidCalendarDate(Number(y), Number(mo), Number(d)) ? trimmed : null;
  }

  const compactDate = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  if (compactDate) {
    const [, y, mo, d] = compactDate;
    return isValidCalendarDate(Number(y), Number(mo), Number(d))
      ? `${y}-${mo}-${d}`
      : null;
  }

  const isoDt =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|([+-])(\d{2}):?(\d{2}))?$/i.exec(
      trimmed
    );
  if (!isoDt) return null;
  const year = Number(isoDt[1]);
  const month = Number(isoDt[2]);
  const day = Number(isoDt[3]);
  const hour = Number(isoDt[4]);
  const minute = Number(isoDt[5]);
  const second = isoDt[6] !== undefined ? Number(isoDt[6]) : 0;
  if (!isValidCalendarDate(year, month, day, hour, minute, second)) return null;
  if (isoDt[8] !== undefined && (Number(isoDt[9]) > 23 || Number(isoDt[10]) > 59)) {
    return null;
  }
  const normalized = isoDt[7] === undefined ? `${trimmed}Z` : trimmed;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

export function validateCreateReminderInput(
  raw: unknown
): { ok: true; value: CreateReminderInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Invalid JSON" };
  }
  const body = raw as Record<string, unknown>;

  if (typeof body.summary !== "string" || !body.summary.trim()) {
    return { ok: false, error: "summary is required" };
  }
  if (body.summary.trim().length > MAX_REMINDER_SUMMARY_LEN) {
    return {
      ok: false,
      error: `summary must be at most ${MAX_REMINDER_SUMMARY_LEN} chars`,
    };
  }
  if (body.notes !== undefined && body.notes !== null && typeof body.notes !== "string") {
    return { ok: false, error: "notes must be a string or null" };
  }
  if (typeof body.notes === "string" && body.notes.length > MAX_REMINDER_NOTES_LEN) {
    return {
      ok: false,
      error: `notes must be at most ${MAX_REMINDER_NOTES_LEN} chars`,
    };
  }

  let priority: number | null = null;
  if (body.priority !== undefined && body.priority !== null) {
    if (
      typeof body.priority !== "number" ||
      !Number.isInteger(body.priority) ||
      body.priority < 0 ||
      body.priority > 9
    ) {
      return { ok: false, error: "priority must be an integer between 0 and 9" };
    }
    priority = body.priority;
  }

  let due: string | null = null;
  if (body.due !== undefined && body.due !== null) {
    if (typeof body.due !== "string") {
      return { ok: false, error: "due must be a string or null" };
    }
    if (body.due.trim()) {
      due = normalizeReminderDue(body.due);
      if (!due) {
        return {
          ok: false,
          error: "due must be a valid date (YYYY-MM-DD) or ISO-8601 timestamp",
        };
      }
    }
  }

  if (
    body.calendarUrl !== undefined &&
    body.calendarUrl !== null &&
    typeof body.calendarUrl !== "string"
  ) {
    return { ok: false, error: "calendarUrl must be a string or null" };
  }

  return {
    ok: true,
    value: {
      summary: body.summary,
      due,
      priority,
      notes: typeof body.notes === "string" ? body.notes : null,
      calendarUrl: typeof body.calendarUrl === "string" ? body.calendarUrl : null,
    },
  };
}

export function validateToggleReminderInput(
  raw: unknown
): { ok: true; value: ToggleReminderInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Invalid JSON" };
  }
  const body = raw as Record<string, unknown>;
  if (
    typeof body.href !== "string" ||
    !body.href.trim() ||
    typeof body.completed !== "boolean"
  ) {
    return { ok: false, error: "href (string) and completed (boolean) are required" };
  }
  if (body.etag !== undefined && body.etag !== null && typeof body.etag !== "string") {
    return { ok: false, error: "etag must be a string or null" };
  }
  return {
    ok: true,
    value: {
      href: body.href,
      etag: typeof body.etag === "string" ? body.etag : null,
      completed: body.completed,
    },
  };
}

function parseDueValue(raw: string, params = ""): string | null {
  const v = raw.trim();
  if (!v) return null;

  const isDateValue = /(?:^|;)VALUE=DATE(?:;|$)/i.test(params);
  if (isDateValue || /^\d{8}$/.test(v)) {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
    if (!m) return null;
    const [, y, mo, d] = m;
    return isValidCalendarDate(Number(y), Number(mo), Number(d)) ? `${y}-${mo}-${d}` : null;
  }

  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/i.exec(v);
  if (m) {
    const [, y, mo, d, h, mi, s, zFlag] = m;
    if (
      !isValidCalendarDate(
        Number(y),
        Number(mo),
        Number(d),
        Number(h),
        Number(mi),
        Number(s)
      )
    ) {
      return null;
    }
    const tzid = zFlag ? null : extractTzid(params);
    if (tzid) {
      return zonedLocalToUtcIso(
        Number(y),
        Number(mo),
        Number(d),
        Number(h),
        Number(mi),
        Number(s),
        tzid
      );
    }
    return new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`).toISOString();
  }

  return normalizeReminderDue(v);
}

function formatDueLine(due: string): string | null {
  const normalized = normalizeReminderDue(due);
  if (!normalized) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    return `DUE;VALUE=DATE:${normalized.replace(/-/g, "")}`;
  }
  const d = new Date(normalized);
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
  let cancelled = false;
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
    const params = semi === -1 ? "" : header.slice(semi + 1);

    switch (key) {
      case "UID":
        uid = val.trim();
        break;
      case "SUMMARY":
        summary = unescapeIcalText(val).trim();
        break;
      case "DUE":
        due = parseDueValue(val, params);
        break;
      case "PRIORITY": {
        const n = Number.parseInt(val.trim(), 10);
        priority = Number.isFinite(n) && n >= 0 && n <= 9 ? n : 0;
        break;
      }
      case "STATUS": {
        const status = val.trim().toUpperCase();
        if (status === "CANCELLED") cancelled = true;
        else if (status === "COMPLETED") completed = true;
        break;
      }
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

  if (cancelled || !uid || !summary) return null;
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
    const hrefMatch = /<(?:[\w-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?href>/i.exec(block);
    const dataMatch = /<(?:[\w-]+:)?calendar-data\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?calendar-data>/i.exec(block);
    if (!hrefMatch || !dataMatch) continue;

    const etagMatch = /<(?:[\w-]+:)?getetag\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?getetag>/i.exec(block);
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
        const split = splitIcalLine(line);
        if (split) {
          const { header } = split;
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

/** Parse a PROPFIND multistatus XML response for VTODO-capable calendar collections. */
export function parseVtodoCalendars(xml: string): string[] {
  const results: string[] = [];
  const respRe = /<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi;
  let rm: RegExpExecArray | null;
  while ((rm = respRe.exec(xml)) !== null) {
    const block = rm[1];
    const rt = block.match(/<(?:[\w-]+:)?resourcetype\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?resourcetype>/i)?.[1] ?? "";
    if (!/<(?:[\w-]+:)?calendar(?:\s[^>]*)?\/?>/i.test(rt)) continue;

    const hasAnyComp = /<(?:[\w-]+:)?comp\b[^>]*name\s*=\s*["'][^"']+["']/i.test(block);
    const supportsVtodo = /<(?:[\w-]+:)?comp\b[^>]*name\s*=\s*["']VTODO["']/i.test(block);
    if (hasAnyComp && !supportsVtodo) continue;

    const hrefMatch = /<(?:[\w-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?href>/i.exec(block);
    if (!hrefMatch) continue;
    const href = decodeXmlEntities(hrefMatch[1]).trim();
    if (!href.endsWith("/")) continue;
    const resolved = resolveCaldavHref(href);
    if (!resolved) continue;
    results.push(normalizeCollectionUrl(resolved));
  }

  return Array.from(new Set(results));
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
  return parseVtodoCalendars(xml);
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

function reminderDueTimestamp(due: string | null): number | null {
  if (!due) return null;
  const trimmed = due.trim();
  if (!trimmed) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const y = Number(dateOnly[1]);
    const mo = Number(dateOnly[2]);
    const d = Number(dateOnly[3]);
    if (!isValidCalendarDate(y, mo, d)) return null;
    // Match lib/reminders-widget.ts: date-only deadlines expire at end of day UTC.
    return Date.UTC(y, mo - 1, d, 23, 59, 59, 999);
  }
  const ts = Date.parse(trimmed);
  return Number.isFinite(ts) ? ts : null;
}

function sortReminders(items: CalReminder[]): CalReminder[] {
  return [...items].sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    const ta = reminderDueTimestamp(a.due);
    const tb = reminderDueTimestamp(b.due);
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
  if (!summary || summary.length > MAX_REMINDER_SUMMARY_LEN) {
    return {
      ok: false,
      status: 400,
      error: `summary is required (1-${MAX_REMINDER_SUMMARY_LEN} chars)`,
    };
  }

  let normalizedDue: string | null = null;
  if (input.due && input.due.trim()) {
    normalizedDue = normalizeReminderDue(input.due);
    if (!normalizedDue) {
      return {
        ok: false,
        status: 400,
        error: "due must be a valid date (YYYY-MM-DD) or ISO-8601 timestamp",
      };
    }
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
    due: normalizedDue,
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
