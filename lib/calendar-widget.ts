export interface CalEvent {
  uid: string;
  summary: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
  joinUrl?: string;
}

export interface CalendarDayGroup {
  key: string;
  label: string;
  items: CalEvent[];
}

const MS_PER_DAY = 86_400_000;

export function safeJoinHref(raw: string | null | undefined): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  try {
    const parsed = new URL(s);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? s : "";
  } catch {
    return "";
  }
}

export function eventKey(ev: Pick<CalEvent, "uid" | "start">): string {
  return `${ev.uid}::${ev.start}`;
}

function getEventDateParts(
  ev: Pick<CalEvent, "start" | "allDay">
): { y: number; m: number; d: number } | null {
  const raw = (ev.start ?? "").trim();
  if (!raw) return null;

  if (ev.allDay) {
    const prefix = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (prefix) {
      const y = Number(prefix[1]);
      const m = Number(prefix[2]) - 1;
      const d = Number(prefix[3]);
      const check = new Date(Date.UTC(y, m, d));
      if (
        check.getUTCFullYear() === y &&
        check.getUTCMonth() === m &&
        check.getUTCDate() === d
      ) {
        return { y, m, d };
      }
      return null;
    }
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return null;
    return {
      y: parsed.getUTCFullYear(),
      m: parsed.getUTCMonth(),
      d: parsed.getUTCDate(),
    };
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return {
    y: parsed.getFullYear(),
    m: parsed.getMonth(),
    d: parsed.getDate(),
  };
}

export function calendarDayDiff(
  ev: Pick<CalEvent, "start" | "allDay">,
  now = new Date()
): number | null {
  const parts = getEventDateParts(ev);
  if (!parts) return null;
  const evUtc = Date.UTC(parts.y, parts.m, parts.d);
  const nowUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((evUtc - nowUtc) / MS_PER_DAY);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatDayGroupLabel(
  ev: Pick<CalEvent, "start" | "allDay">,
  now = new Date()
): { key: string; label: string } {
  const parts = getEventDateParts(ev);
  if (!parts) return { key: "unknown", label: "upcoming" };

  const key = `${parts.y}-${pad2(parts.m + 1)}-${pad2(parts.d)}`;
  const evUtc = Date.UTC(parts.y, parts.m, parts.d);
  const nowUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((evUtc - nowUtc) / MS_PER_DAY);

  if (diff === 0) return { key, label: "today" };
  if (diff === 1) return { key, label: "tomorrow" };
  if (diff === -1) return { key, label: "yesterday" };

  const label = new Date(evUtc).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return { key, label };
}

export function groupCalendarEvents(
  events: CalEvent[],
  now = new Date()
): CalendarDayGroup[] {
  const groups = new Map<string, CalendarDayGroup>();
  for (const ev of events) {
    const { key, label } = formatDayGroupLabel(ev, now);
    const existing = groups.get(key);
    if (existing) {
      existing.items.push(ev);
    } else {
      groups.set(key, { key, label, items: [ev] });
    }
  }
  return Array.from(groups.values());
}

export function formatEventTimeRange(ev: Pick<CalEvent, "start" | "end" | "allDay">): string {
  if (ev.allDay) return "All day";

  const start = new Date(ev.start);
  if (Number.isNaN(start.getTime())) return "";

  const startStr = start.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (!ev.end) return startStr;

  const end = new Date(ev.end);
  if (Number.isNaN(end.getTime())) return startStr;

  const sameLocalDay =
    end.getFullYear() === start.getFullYear() &&
    end.getMonth() === start.getMonth() &&
    end.getDate() === start.getDate();

  if (sameLocalDay && end.getTime() > start.getTime()) {
    const endStr = end.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    return `${startStr} – ${endStr}`;
  }
  return startStr;
}
