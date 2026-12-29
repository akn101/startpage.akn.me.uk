export const MAX_SEARCH_QUERY_LENGTH = 300;
export const MAX_SEARCH_HISTORY = 200;

export interface SearchHistoryItem {
  query: string;
  created_at?: string;
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export function validateSearchQuery(
  raw: unknown,
): { ok: true; query: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "Search query must be a string" };
  }
  const query = raw.trim();
  if (!query) {
    return { ok: false, error: "Search query cannot be empty" };
  }
  if (CONTROL_CHAR_RE.test(query)) {
    return { ok: false, error: "Search query contains invalid characters" };
  }
  if (query.length > MAX_SEARCH_QUERY_LENGTH) {
    return { ok: false, error: `Search query must be at most ${MAX_SEARCH_QUERY_LENGTH} characters` };
  }
  return { ok: true, query };
}

export function parseSearchHistory(rows: unknown, limit = MAX_SEARCH_HISTORY): SearchHistoryItem[] {
  if (!Array.isArray(rows) || limit <= 0) return [];
  const out: SearchHistoryItem[] = [];
  for (const item of rows) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const validated = validateSearchQuery(rec.query);
    if (!validated.ok) continue;
    const entry: SearchHistoryItem = { query: validated.query };
    if (typeof rec.created_at === "string" && rec.created_at.trim()) {
      entry.created_at = rec.created_at;
    }
    out.push(entry);
    if (out.length >= limit) break;
  }
  return out;
}

/** Deduplicate search history case-insensitively while preserving most-recent ordering and casing. */
export function dedupeSearchQueries(
  rows: SearchHistoryItem[],
  limit = MAX_SEARCH_HISTORY,
): string[] {
  if (limit <= 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of rows) {
    const validated = validateSearchQuery(row?.query);
    if (!validated.ok) continue;
    const key = validated.query.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(validated.query);
    if (out.length >= limit) break;
  }
  return out;
}

export function prependUniqueSearchQuery(
  existing: string[],
  raw: unknown,
  limit = MAX_SEARCH_HISTORY,
): string[] {
  const validated = validateSearchQuery(raw);
  if (!validated.ok || limit <= 0) return existing;
  const key = validated.query.toLowerCase();
  return [validated.query, ...existing.filter((q) => q.toLowerCase() !== key)].slice(0, limit);
}
