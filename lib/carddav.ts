export interface ContactCard {
  uid?: string;
  name: string;
  org?: string;
  emails: string[];
  /** Parsed internally for completeness — never exposed in default API list payloads. */
  tels: string[];
  birthday?: string; // Raw normalised YYYY-MM-DD or --MM-DD
  note?: string;
}

export interface SafeContactSummary {
  uid?: string;
  name: string;
  org?: string;
  emails: string[];
  birthday?: string;
  note?: string;
}

export interface UpcomingBirthday {
  uid?: string;
  name: string;
  org?: string;
  birthday: string;
  nextDate: string; // YYYY-MM-DD
  daysUntil: number;
  turnsAge: number | null;
}

const CARDDAV_TIMEOUT_MS = 6000;

/**
 * Derives the Nextcloud CardDAV addressbook URL from env vars.
 * - Explicit `CARDDAV_URL` wins (validated as http/https).
 * - Otherwise parses `CALDAV_URL` origin + `CALDAV_USERNAME` (fallback `akn`)
 *   and targets `<origin>/remote.php/dav/addressbooks/users/<username>/contacts/`.
 */
export function resolveCarddavUrl(
  env: { carddavUrl?: string; caldavUrl?: string; caldavUsername?: string } = {
    carddavUrl: process.env.CARDDAV_URL,
    caldavUrl: process.env.CALDAV_URL,
    caldavUsername: process.env.CALDAV_USERNAME,
  }
): string {
  const explicit = (env.carddavUrl ?? "").trim();
  if (explicit) {
    try {
      const parsed = new URL(explicit);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        if (parsed.username || parsed.password) return "";
        return parsed.toString();
      }
    } catch {
      return "";
    }
    return "";
  }

  const calUrl = (env.caldavUrl ?? "").trim();
  if (!calUrl) return "";

  try {
    const parsed = new URL(calUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    if (parsed.username || parsed.password) return "";
    const username = (env.caldavUsername ?? "").trim() || "akn";
    return `${parsed.origin}/remote.php/dav/addressbooks/users/${encodeURIComponent(username)}/contacts/`;
  } catch {
    return "";
  }
}

/** Validates that a discovered CardDAV href resolves to the exact configured origin. */
export function resolveCarddavHref(href: string, baseUrl: string): string | null {
  const trimmed = href.trim();
  if (!trimmed || /[\r\n]/.test(trimmed) || trimmed.startsWith("//")) return null;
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
  try {
    const base = new URL(baseUrl);
    if (base.protocol !== "https:" && base.protocol !== "http:") return null;
    const resolved = new URL(trimmed, base);
    if (resolved.protocol !== "https:" && resolved.protocol !== "http:") return null;
    if (resolved.username || resolved.password) return null;
    if (resolved.origin !== base.origin) return null;
    if (resolved.pathname.includes("..")) return null;
    const decodedPath = decodeURIComponent(resolved.pathname);
    if (decodedPath.includes("..") || decodedPath.includes("\\")) return null;
    resolved.hash = "";
    return resolved.toString();
  } catch {
    return null;
  }
}

function cardCfg() {
  const url = resolveCarddavUrl();
  return {
    url,
    user: (process.env.CALDAV_USERNAME ?? "").trim(),
    pass: process.env.CALDAV_PASSWORD ?? "",
  };
}

function basicAuth(user: string, pass: string): string {
  return "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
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

function unescapeVcardText(s: string): string {
  return s
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

/** RFC 6350 unfolding: joins lines that start with space or horizontal tab. */
export function unfoldVcardLines(raw: string): string[] {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");
}

/** Splits a vCard content line on the first colon outside double quotes. */
export function splitVcardLine(line: string): [string, string] | null {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ":" && !inQuotes) {
      return [line.slice(0, i), line.slice(i + 1)];
    }
  }
  return null;
}

function isValidMonthDay(year: number | null, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (year === null) {
    // Use leap year 2000 so year-omitted --02-29 stays valid while --02-30/--04-31 are rejected
    const probe = new Date(Date.UTC(2000, month - 1, day));
    return probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function normaliseBirthday(val: string, omitYear: boolean): string | undefined {
  const v = val.trim();
  if (!v) return undefined;

  // --MM-DD or --MMDD (year omitted per RFC 6350)
  const noYear = /^--(\d{2})-?(\d{2})$/.exec(v);
  if (noYear) {
    const month = Number(noYear[1]);
    const day = Number(noYear[2]);
    if (!isValidMonthDay(null, month, day)) return undefined;
    return `--${noYear[1]}-${noYear[2]}`;
  }

  // YYYY-MM-DD or YYYYMMDD (optionally with trailing T... time)
  const full = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(v);
  if (full) {
    const [, y, m, d] = full;
    const month = Number(m);
    const day = Number(d);
    if (omitYear || y === "1604") {
      if (!isValidMonthDay(null, month, day)) return undefined;
      return `--${m}-${d}`;
    }
    if (!isValidMonthDay(Number(y), month, day)) return undefined;
    return `${y}-${m}-${d}`;
  }
  return undefined;
}

/** Parse one or more VCARD blocks into typed ContactCard records. Never logs contact data. */
export function parseVcards(raw: string): ContactCard[] {
  const lines = unfoldVcardLines(raw);
  const contacts: ContactCard[] = [];
  let current: ContactCard | null = null;

  for (const line of lines) {
    const upper = line.toUpperCase();
    if (upper === "BEGIN:VCARD") {
      current = { name: "", emails: [], tels: [] };
      continue;
    }
    if (upper === "END:VCARD") {
      if (current && current.name.trim()) {
        current.name = current.name.trim();
        contacts.push(current);
      }
      current = null;
      continue;
    }
    if (!current) continue;

    const split = splitVcardLine(line);
    if (!split) continue;

    const [header, rawVal] = split;
    const semi = header.indexOf(";");
    const rawKey = (semi === -1 ? header : header.slice(0, semi)).toUpperCase();
    const params = (semi === -1 ? "" : header.slice(semi + 1)).toUpperCase();
    // Strip optional property group prefix (e.g. item1.BDAY -> BDAY)
    const key = rawKey.includes(".") ? rawKey.slice(rawKey.lastIndexOf(".") + 1) : rawKey;

    switch (key) {
      case "UID":
        current.uid = rawVal.trim();
        break;
      case "FN":
        current.name = unescapeVcardText(rawVal).trim();
        break;
      case "ORG": {
        const parts = rawVal
          .split(/(?<!\\);/)
          .map((p) => unescapeVcardText(p).trim())
          .filter(Boolean);
        if (parts.length > 0) current.org = parts.join(" · ");
        break;
      }
      case "EMAIL": {
        const email = unescapeVcardText(rawVal).trim();
        if (email) current.emails.push(email);
        break;
      }
      case "TEL": {
        const tel = unescapeVcardText(rawVal).trim();
        if (tel) current.tels.push(tel);
        break;
      }
      case "BDAY": {
        const omitYear = params.includes("X-APPLE-OMIT-YEAR");
        const bday = normaliseBirthday(rawVal, omitYear);
        if (bday) current.birthday = bday;
        break;
      }
      case "NOTE": {
        const note = unescapeVcardText(rawVal).trim();
        if (note) current.note = note;
        break;
      }
      default:
        break;
    }
  }

  return contacts;
}

/** Strips raw phone numbers for safe API list payloads. */
export function toSafeContactSummary(contact: ContactCard): SafeContactSummary {
  const out: SafeContactSummary = {
    name: contact.name,
    emails: contact.emails,
  };
  if (contact.uid) out.uid = contact.uid;
  if (contact.org) out.org = contact.org;
  if (contact.birthday) out.birthday = contact.birthday;
  if (contact.note) out.note = contact.note;
  return out;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function birthdayDateForYear(year: number, month: number, day: number): Date {
  // Handle Feb 29 in non-leap years as Feb 28
  const safeDay = month === 2 && day === 29 && !isLeapYear(year) ? 28 : day;
  return new Date(Date.UTC(year, month - 1, safeDay));
}

function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Returns birthdays occurring within [0, days] from `now` (UTC calendar days),
 * handling year boundaries (e.g. Dec -> Jan) and Feb 29 gracefully.
 */
export function upcomingBirthdays(
  contacts: ContactCard[],
  days = 30,
  now = new Date()
): UpcomingBirthday[] {
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const todayYear = todayUtc.getUTCFullYear();
  const msPerDay = 86_400_000;
  const results: UpcomingBirthday[] = [];

  for (const c of contacts) {
    if (!c.birthday) continue;
    let birthYear: number | null = null;
    let month: number;
    let day: number;

    const full = /^(\d{4})-(\d{2})-(\d{2})$/.exec(c.birthday);
    const partial = /^--(\d{2})-(\d{2})$/.exec(c.birthday);
    if (full) {
      birthYear = Number(full[1]);
      month = Number(full[2]);
      day = Number(full[3]);
    } else if (partial) {
      month = Number(partial[1]);
      day = Number(partial[2]);
    } else {
      continue;
    }

    if (!isValidMonthDay(birthYear, month, day)) continue;

    let next = birthdayDateForYear(todayYear, month, day);
    if (next.getTime() < todayUtc.getTime()) {
      next = birthdayDateForYear(todayYear + 1, month, day);
    }

    const daysUntil = Math.round((next.getTime() - todayUtc.getTime()) / msPerDay);
    if (daysUntil < 0 || daysUntil > days) continue;

    const entry: UpcomingBirthday = {
      name: c.name,
      birthday: c.birthday,
      nextDate: toIsoDate(next),
      daysUntil,
      turnsAge: birthYear !== null ? next.getUTCFullYear() - birthYear : null,
    };
    if (c.uid) entry.uid = c.uid;
    if (c.org) entry.org = c.org;
    results.push(entry);
  }

  return results.sort((a, b) => a.daysUntil - b.daysUntil || a.name.localeCompare(b.name));
}

async function discoverAddressbooks(url: string, auth: string): Promise<string[]> {
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<d:propfind xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav">
  <d:prop>
    <d:resourcetype/>
    <d:displayname/>
  </d:prop>
</d:propfind>`;

  const res = await fetch(url, {
    method: "PROPFIND",
    headers: {
      Authorization: auth,
      "Content-Type": "application/xml; charset=utf-8",
      Depth: "1",
    },
    body,
    signal: AbortSignal.timeout(CARDDAV_TIMEOUT_MS),
  });

  if (!res.ok) return [];
  const xml = await res.text();
  const basePath = new URL(url).pathname;
  const hrefs: string[] = [];

  const respRe = /<[^>]*:?response\b[^>]*>([\s\S]*?)<\/[^>]*:?response>/gi;
  let rm: RegExpExecArray | null;
  while ((rm = respRe.exec(xml)) !== null) {
    const block = rm[1];
    const hasAddressbookType = /<[^>]*:?addressbook\b[^>]*\/?>/i.test(block);
    const hm = /<[^>]*:?href[^>]*>([^<]+)<\/[^>]*:?href>/i.exec(block);
    if (!hm) continue;
    const href = decodeXmlEntities(hm[1]).trim();
    if (hasAddressbookType && href.endsWith("/")) {
      const resolved = resolveCarddavHref(href, url);
      if (resolved) hrefs.push(resolved);
    }
  }

  // Fallback: direct collection if it is itself an addressbook or sub-collections
  if (hrefs.length === 0) {
    const allHrefRe = /<[^>]*:?href[^>]*>([^<]+)<\/[^>]*:?href>/gi;
    let m: RegExpExecArray | null;
    while ((m = allHrefRe.exec(xml)) !== null) {
      const href = decodeXmlEntities(m[1]).trim();
      if (href !== basePath && href.startsWith(basePath) && href.endsWith("/")) {
        const resolved = resolveCarddavHref(href, url);
        if (resolved) hrefs.push(resolved);
      }
    }
  }

  return Array.from(new Set(hrefs));
}

async function fetchAddressbookCards(
  baseUrl: string,
  path: string,
  auth: string
): Promise<{ ok: boolean; cards: ContactCard[] }> {
  const target = resolveCarddavHref(path, baseUrl);
  if (!target) return { ok: false, cards: [] };
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<card:addressbook-query xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav">
  <d:prop>
    <d:getetag/>
    <card:address-data/>
  </d:prop>
</card:addressbook-query>`;

  const res = await fetch(target, {
    method: "REPORT",
    headers: {
      Authorization: auth,
      "Content-Type": "application/xml; charset=utf-8",
      Depth: "1",
    },
    body,
    signal: AbortSignal.timeout(CARDDAV_TIMEOUT_MS),
  });

  if (!res.ok) return { ok: false, cards: [] };
  const xml = await res.text();

  const cards: ContactCard[] = [];
  const dataRe = /<[^>]*:?address-data[^>]*>([\s\S]*?)<\/[^>]*:?address-data>/gi;
  let m: RegExpExecArray | null;
  while ((m = dataRe.exec(xml)) !== null) {
    const vcardText = decodeXmlEntities(m[1]);
    cards.push(...parseVcards(vcardText));
  }
  return { ok: true, cards };
}

export async function fetchContactsPayload(): Promise<{
  contacts: ContactCard[];
  status: "ok" | "unconfigured" | "error";
}> {
  const { url, user, pass } = cardCfg();
  if (!url || !user || !pass) {
    return { contacts: [], status: "unconfigured" };
  }

  try {
    const auth = basicAuth(user, pass);
    const parsedUrl = new URL(url);
    const discovered = (await discoverAddressbooks(url, auth))
      .map((p) => resolveCarddavHref(p, url))
      .filter((p): p is string => Boolean(p));
    const paths = discovered.length > 0 ? discovered : [parsedUrl.toString()];

    const results = await Promise.allSettled(
      paths.map((p) => fetchAddressbookCards(url, p, auth))
    );

    const fulfilled = results
      .filter((r): r is PromiseFulfilledResult<{ ok: boolean; cards: ContactCard[] }> => r.status === "fulfilled")
      .map((r) => r.value);

    if (!fulfilled.some((r) => r.ok)) {
      return { contacts: [], status: "error" };
    }

    // Deduplicate by UID when available, otherwise by lowercase name + birthday
    const seen = new Set<string>();
    const contacts: ContactCard[] = [];
    for (const c of fulfilled.flatMap((r) => r.cards)) {
      const key = c.uid || `${c.name.toLowerCase()}|${c.birthday ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      contacts.push(c);
    }

    return { contacts, status: "ok" };
  } catch {
    // Never log contact payloads or credentials
    return { contacts: [], status: "error" };
  }
}
