export interface PhotoEntry {
  id: string;
  url: string;
  caption?: string;
  is_public?: boolean;
}

export interface PhotosPayload {
  photos: PhotoEntry[];
  signingError: boolean;
}

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/** Accept only explicit http/https URLs; return original string to preserve signed query tokens. */
export function safePhotoUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return trimmed;
  } catch {
    return null;
  }
}

/** Accept safe relative Supabase storage object paths (rejecting URI schemes, protocol-relative URLs, and traversal). */
export function normalizeStoragePath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;
  if (trimmed.startsWith("//") || trimmed.includes("://") || SCHEME_RE.test(trimmed)) return null;
  if (trimmed.startsWith("/") || trimmed.includes("\\")) return null;
  if (trimmed.split("/").some((seg) => !seg || seg === "." || seg === "..")) return null;
  return trimmed;
}

/** Resolve database rows against signed storage URLs, dropping unsafe or unsigned entries. */
export function resolvePhotoRows(
  rows: unknown,
  signedMap: Record<string, string> = {},
): PhotoEntry[] {
  if (!Array.isArray(rows)) return [];
  const out: PhotoEntry[] = [];
  for (const item of rows) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const rawId = row.id;
    const id =
      typeof rawId === "string"
        ? rawId.trim()
        : typeof rawId === "number" && Number.isFinite(rawId)
          ? String(rawId)
          : "";
    if (!id) continue;

    let url = safePhotoUrl(row.url);
    if (!url) {
      const storagePath = normalizeStoragePath(row.url);
      if (storagePath && Object.prototype.hasOwnProperty.call(signedMap, storagePath)) {
        url = safePhotoUrl(signedMap[storagePath]);
      }
    }
    if (!url) continue;

    const entry: PhotoEntry = { id, url };
    if (typeof row.caption === "string" && row.caption.trim()) {
      entry.caption = row.caption.trim();
    }
    if (typeof row.is_public === "boolean") {
      entry.is_public = row.is_public;
    }
    out.push(entry);
  }
  return out;
}

/** Validate the JSON body returned by GET /api/data/photos. */
export function parsePhotosPayload(payload: unknown): PhotosPayload | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const rec = payload as Record<string, unknown>;
  if (!Array.isArray(rec.photos)) return null;
  return {
    photos: resolvePhotoRows(rec.photos),
    signingError: rec.signingError === true,
  };
}

/** Wrap-around index stepping that always returns a valid index in [0, length - 1] (or 0 when empty). */
export function stepPhotoIndex(current: number, delta: number, length: number): number {
  if (!Number.isFinite(length) || length <= 0) return 0;
  const len = Math.trunc(length);
  if (len <= 0) return 0;
  const cur = Number.isFinite(current) ? Math.trunc(current) : 0;
  const step = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  return (((cur + step) % len) + len) % len;
}

export function normalizePhotoError(status: number, payload: unknown): string {
  if (status === 401) return "Sign in to load photos";
  if (status === 423) return "Unlock PIN to load photos";
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const err = (payload as Record<string, unknown>).error;
    if (typeof err === "string" && err.trim()) {
      return err.trim().slice(0, 160);
    }
  }
  return `HTTP ${status}`;
}
