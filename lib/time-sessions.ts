import { db } from "@/lib/supabase-server";
import { MAX_SESSION_DURATION_S } from "@/lib/time-tracker";

export const AKNCLIENT_SOURCE = "aknclient";
export const MAX_WORKLOG_BLOCKS = 5000;
export const MAX_WORKLOG_ID_LEN = 256;
export const MAX_WORKLOG_LABEL_LEN = 500;
export const MAX_WORKLOG_PROJECT_LEN = 160;
export const MAX_WORKLOG_DURATION_S = MAX_SESSION_DURATION_S;

const WORKLOG_UPSERT_CHUNK = 500;
const WORKLOG_SELECT_PAGE = 1000;
const WORKLOG_DELETE_CHUNK = 200;

export interface WorklogBlock {
  id: string;
  label: string;
  project: string | null;
  started_at: string;
  ended_at: string;
  duration_s: number;
}
export interface WorklogRange { from: string; to: string }

const ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|([+-])(\d{2}):?(\d{2}))?)?$/i;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function parseIsoTimestamp(v: unknown): { iso: string; ms: number } | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  const m = ISO_RE.exec(s);
  if (!m) return null;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() !== month - 1 ||
    calendarDate.getUTCDate() !== day
  ) {
    return null;
  }

  let normalized = s;
  if (m[4] !== undefined) {
    const hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = m[6] !== undefined ? Number(m[6]) : 0;
    if (hour > 23 || minute > 59 || second > 59) return null;
    if (m[7] !== undefined && m[8] !== undefined) {
      const tzH = Number(m[9]);
      const tzM = Number(m[10]);
      if (tzH > 23 || tzM > 59) return null;
    } else if (m[7] === undefined) {
      // Treat naive ISO datetimes deterministically as UTC.
      normalized = `${s}Z`;
    }
  }

  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return null;
  return { iso: new Date(ms).toISOString(), ms };
}

/** Validates a POST /api/aknclient/worklog body. Returns an error string or the parsed value. */
export function parseWorklog(body: unknown): { error: string } | { blocks: WorklogBlock[]; range?: WorklogRange } {
  if (!isPlainObject(body)) return { error: "blocks must be an array" };
  if (!Array.isArray(body.blocks)) return { error: "blocks must be an array" };
  if (body.blocks.length > MAX_WORKLOG_BLOCKS) return { error: `too many blocks (max ${MAX_WORKLOG_BLOCKS})` };

  const blocks: WorklogBlock[] = [];
  for (const [i, raw] of body.blocks.entries()) {
    if (!isPlainObject(raw)) return { error: `blocks[${i}] must be an object` };
    if (typeof raw.id !== "string") return { error: `blocks[${i}].id must be a non-empty string` };
    const id = raw.id.trim();
    if (!id || id.length > MAX_WORKLOG_ID_LEN) {
      return { error: `blocks[${i}].id must be 1-${MAX_WORKLOG_ID_LEN} characters` };
    }
    if (typeof raw.label !== "string" || raw.label.length > MAX_WORKLOG_LABEL_LEN) {
      return { error: `blocks[${i}].label must be a string (max ${MAX_WORKLOG_LABEL_LEN} chars)` };
    }
    if (raw.project != null && (typeof raw.project !== "string" || raw.project.length > MAX_WORKLOG_PROJECT_LEN)) {
      return { error: `blocks[${i}].project must be a string (max ${MAX_WORKLOG_PROJECT_LEN} chars) or null` };
    }
    const started = parseIsoTimestamp(raw.started_at);
    if (!started) return { error: `blocks[${i}].started_at must be valid ISO-8601` };
    const ended = parseIsoTimestamp(raw.ended_at);
    if (!ended) return { error: `blocks[${i}].ended_at must be valid ISO-8601` };
    if (ended.ms < started.ms) return { error: `blocks[${i}].ended_at must not be before started_at` };
    if (typeof raw.duration_s !== "number" || !Number.isFinite(raw.duration_s) || raw.duration_s < 0) {
      return { error: `blocks[${i}].duration_s must be a non-negative number` };
    }
    const duration_s = Math.round(raw.duration_s);
    if (duration_s > MAX_WORKLOG_DURATION_S) {
      return { error: `blocks[${i}].duration_s cannot exceed ${MAX_WORKLOG_DURATION_S} seconds` };
    }
    blocks.push({
      id,
      label: raw.label,
      project: raw.project ?? null,
      started_at: started.iso,
      ended_at: ended.iso,
      duration_s,
    });
  }

  let range: WorklogRange | undefined;
  if (body.range != null) {
    if (!isPlainObject(body.range)) return { error: "range must be an object" };
    const from = parseIsoTimestamp(body.range.from);
    const to = parseIsoTimestamp(body.range.to);
    if (!from || !to) return { error: "range.from and range.to must be valid ISO-8601" };
    if (from.ms >= to.ms) return { error: "range.from must be before range.to" };
    range = { from: from.iso, to: to.iso };
  }
  return { blocks, range };
}

/**
 * Upserts aknclient blocks into time_sessions (key: source+external_id) as private rows owned by
 * `uid`, then, if a range is given, deletes this uid's aknclient rows that start in [from,to) and
 * are not in the payload. Rows with any other source (or NULL) are never touched.
 *
 * Stale-row deletion diffs in memory and deletes by primary-key chunks so large sync payloads
 * never exceed PostgREST query-URL length limits.
 */
export async function syncAknclientBlocks(uid: string, blocks: WorklogBlock[], range?: WorklogRange) {
  // Last occurrence of a repeated id wins (a single upsert statement cannot touch a row twice).
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const rows = [...byId.values()].map((b) => ({
    source: AKNCLIENT_SOURCE,
    external_id: b.id,
    label: b.label,
    project: b.project,
    started_at: b.started_at,
    ended_at: b.ended_at,
    duration_s: b.duration_s,
    user_id: uid,
    is_public: false,
  }));

  for (let i = 0; i < rows.length; i += WORKLOG_UPSERT_CHUNK) {
    const { error } = await db.from("time_sessions")
      .upsert(rows.slice(i, i + WORKLOG_UPSERT_CHUNK), { onConflict: "source,external_id" });
    if (error) return { error: error.message };
  }

  let deleted = 0;
  if (range) {
    const staleIds: (string | number)[] = [];
    for (let offset = 0; ; offset += WORKLOG_SELECT_PAGE) {
      const { data, error } = await db.from("time_sessions")
        .select("id, external_id")
        .eq("source", AKNCLIENT_SOURCE)
        .eq("user_id", uid)
        .gte("started_at", range.from)
        .lt("started_at", range.to)
        .order("id", { ascending: true })
        .range(offset, offset + WORKLOG_SELECT_PAGE - 1);
      if (error) return { error: error.message };
      const page = (data ?? []) as { id: string | number; external_id: string | null }[];
      for (const row of page) {
        // Match SQL NOT IN semantics: never delete rows with NULL external_id.
        if (typeof row.external_id === "string" && !byId.has(row.external_id)) {
          staleIds.push(row.id);
        }
      }
      if (page.length < WORKLOG_SELECT_PAGE) break;
    }

    for (let i = 0; i < staleIds.length; i += WORKLOG_DELETE_CHUNK) {
      const { data, error } = await db.from("time_sessions")
        .delete()
        .eq("source", AKNCLIENT_SOURCE)
        .eq("user_id", uid)
        .in("id", staleIds.slice(i, i + WORKLOG_DELETE_CHUNK))
        .select("id");
      if (error) return { error: error.message };
      deleted += data?.length ?? 0;
    }
  }
  return { upserted: rows.length, deleted };
}
