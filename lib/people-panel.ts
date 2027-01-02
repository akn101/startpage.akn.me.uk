export type PeopleSourceStatus = "ok" | "unconfigured" | "error";
export type MomentumPeopleTab = "people" | "momentum";

export const MOMENTUM_PEOPLE_TABS: readonly MomentumPeopleTab[] = ["people", "momentum"];

const MOMENTUM_PEOPLE_TAB_LABELS: Record<MomentumPeopleTab, string> = {
  people: "People",
  momentum: "Momentum",
};

export function getMomentumPeopleTabLabel(tab: MomentumPeopleTab): string {
  return MOMENTUM_PEOPLE_TAB_LABELS[tab];
}

export function resolveMomentumPeopleHeader(peopleEnabled: boolean, showTabs: boolean): string {
  if (!peopleEnabled) return "Momentum";
  return showTabs ? "Momentum & People" : "People";
}

export function resolveMomentumPeopleTabKey(
  key: string,
  current: MomentumPeopleTab
): MomentumPeopleTab | null {
  const idx = MOMENTUM_PEOPLE_TABS.indexOf(current);
  if (idx === -1) return null;
  if (key === "ArrowRight") {
    return MOMENTUM_PEOPLE_TABS[(idx + 1) % MOMENTUM_PEOPLE_TABS.length];
  }
  if (key === "ArrowLeft") {
    return MOMENTUM_PEOPLE_TABS[(idx - 1 + MOMENTUM_PEOPLE_TABS.length) % MOMENTUM_PEOPLE_TABS.length];
  }
  if (key === "Home") return MOMENTUM_PEOPLE_TABS[0];
  if (key === "End") return MOMENTUM_PEOPLE_TABS[MOMENTUM_PEOPLE_TABS.length - 1];
  return null;
}

export interface BirthdayItem {
  uid?: string;
  name: string;
  org?: string;
  birthday: string;
  nextDate: string;
  daysUntil: number;
  turnsAge: number | null;
}

export interface SafeContact {
  uid?: string;
  name: string;
  org?: string;
  emails: string[];
  birthday?: string;
  note?: string;
}

export interface PeoplePayload {
  birthdays: BirthdayItem[];
  contacts?: SafeContact[];
  catchups: unknown;
  friends: unknown;
  carddavStatus: PeopleSourceStatus;
  catchupStatus?: PeopleSourceStatus;
  friendsStatus?: PeopleSourceStatus;
  lifeConfigured: boolean;
  fetchedAt?: string;
}

export interface PeopleRow {
  key: string;
  name: string;
  meta: string;
  title?: string;
}

export interface FilteredPeople {
  birthdays: BirthdayItem[];
  friends: PeopleRow[];
  catchups: PeopleRow[];
  contacts: SafeContact[];
  hasQuery: boolean;
  totalMatches: number;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function nonEmptyString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export function extractPeopleArray(v: unknown, ...keys: string[]): Record<string, unknown>[] {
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

/** Validates strict YYYY-MM-DD and formats in UTC so negative-UTC browsers never shift the day back. */
export function formatBirthdayDate(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!m) return "";
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return "";
  }
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

export function formatBirthdayRelative(daysUntil: number): string {
  if (daysUntil === 0) return "today";
  if (daysUntil === 1) return "tomorrow";
  return `in ${daysUntil}d`;
}

export function formatFriendRow(entry: Record<string, unknown>, idx: number): PeopleRow {
  const name = nonEmptyString(entry.name) || nonEmptyString(entry.person) || "Friend";
  const place =
    nonEmptyString(entry.city) ||
    nonEmptyString(entry.location) ||
    nonEmptyString(entry.area) ||
    nonEmptyString(entry.place);
  const id = nonEmptyString(entry.id) || (typeof entry.id === "number" ? String(entry.id) : "");
  return {
    key: id || `friend-${name}-${idx}`,
    name,
    meta: place,
    ...(place ? { title: `${name} — ${place}` } : {}),
  };
}

export function formatCatchupRow(entry: Record<string, unknown>, idx: number): PeopleRow {
  const name = nonEmptyString(entry.name) || nonEmptyString(entry.person) || "Contact";
  const note = nonEmptyString(entry.note) || nonEmptyString(entry.reason);
  const lastSeen = nonEmptyString(entry.last_seen);
  const daysSince =
    typeof entry.days_since === "number" && Number.isFinite(entry.days_since) && entry.days_since >= 0
      ? `${Math.floor(entry.days_since)}d ago`
      : "";
  const meta = note || daysSince || lastSeen;
  const id = nonEmptyString(entry.id) || (typeof entry.id === "number" ? String(entry.id) : "");
  return {
    key: id || `catchup-${name}-${idx}`,
    name,
    meta,
    ...(meta ? { title: `${name} — ${meta}` } : {}),
  };
}

/** Safe subtitle from CardDAV summary (org or primary email; never phone numbers). */
export function formatContactSubtitle(contact: SafeContact): string {
  const org = nonEmptyString(contact.org);
  if (org) return org;
  const firstEmail = Array.isArray(contact.emails) ? nonEmptyString(contact.emails[0]) : "";
  return firstEmail;
}

export function filterPeoplePayload(data: PeoplePayload | null, rawQuery: string): FilteredPeople {
  if (!data) {
    return {
      birthdays: [],
      friends: [],
      catchups: [],
      contacts: [],
      hasQuery: Boolean(rawQuery.trim()),
      totalMatches: 0,
    };
  }

  const q = rawQuery.trim().toLowerCase();
  const hasQuery = q.length > 0;
  const rowCap = hasQuery ? 12 : 6;

  const rawBirthdays = Array.isArray(data.birthdays) ? data.birthdays : [];
  const birthdays = hasQuery
    ? rawBirthdays.filter(
        (b) =>
          b.name.toLowerCase().includes(q) ||
          (b.org && b.org.toLowerCase().includes(q)) ||
          b.nextDate.includes(q)
      )
    : rawBirthdays;

  const rawFriends = extractPeopleArray(data.friends, "friends", "locations", "items", "entries").map(
    formatFriendRow
  );
  const friends = (hasQuery
    ? rawFriends.filter((f) => f.name.toLowerCase().includes(q) || f.meta.toLowerCase().includes(q))
    : rawFriends
  ).slice(0, rowCap);

  const rawCatchups = extractPeopleArray(data.catchups, "people", "catchups", "items", "entries").map(
    formatCatchupRow
  );
  const catchups = (hasQuery
    ? rawCatchups.filter((c) => c.name.toLowerCase().includes(q) || c.meta.toLowerCase().includes(q))
    : rawCatchups
  ).slice(0, rowCap);

  const rawContacts = Array.isArray(data.contacts) ? data.contacts : [];
  const contacts = hasQuery
    ? rawContacts
        .filter(
          (c) =>
            c.name.toLowerCase().includes(q) ||
            (c.org && c.org.toLowerCase().includes(q)) ||
            (Array.isArray(c.emails) && c.emails.some((e) => e.toLowerCase().includes(q))) ||
            (c.note && c.note.toLowerCase().includes(q))
        )
        .slice(0, 12)
    : [];

  return {
    birthdays,
    friends,
    catchups,
    contacts,
    hasQuery,
    totalMatches: birthdays.length + friends.length + catchups.length + contacts.length,
  };
}

export function normalizePeopleError(
  status: number,
  payload: unknown,
  fallback = "Couldn't load people"
): string {
  if (status === 401) return "Session expired — sign in again";
  if (status === 423) return "Unlock PIN to view people";
  const rec = asRecord(payload);
  const msg = rec ? nonEmptyString(rec.error) : "";
  return msg || fallback;
}

export function getPeopleWarning(data: PeoplePayload | null): string | null {
  if (!data) return null;
  const issues: string[] = [];
  if (data.carddavStatus === "error") issues.push("CardDAV");
  if (data.catchupStatus === "error") issues.push("catch-ups");
  if (data.friendsStatus === "error") issues.push("nearby friends");
  if (issues.length === 0) return null;
  if (issues.length === 1 && issues[0] === "CardDAV") {
    return "CardDAV unavailable — showing Life contacts";
  }
  return `Unavailable: ${issues.join(", ")}`;
}

/** Returns a concise error message when CardDAV failed and no unfiltered rows are available. */
export function getPeopleEmptyErrorMessage(data: PeoplePayload | null): string | null {
  if (!data || data.carddavStatus !== "error") return null;
  if (data.catchupStatus === "error" || data.friendsStatus === "error") {
    return getPeopleWarning(data);
  }
  return "Could not reach CardDAV addressbook";
}

export function isPeoplePayload(value: unknown): value is PeoplePayload {
  const rec = asRecord(value);
  if (!rec) return false;
  return (
    Array.isArray(rec.birthdays) &&
    (rec.carddavStatus === "ok" || rec.carddavStatus === "unconfigured" || rec.carddavStatus === "error") &&
    typeof rec.lifeConfigured === "boolean"
  );
}
