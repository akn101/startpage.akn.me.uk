import { createHash, timingSafeEqual } from "node:crypto";

export const AKNCLIENT_NO_STORE = { "Cache-Control": "no-store, private" } as const;

/**
 * Service-key auth for /api/aknclient/*.
 * Returns null when the request is authorised, otherwise the Response to send.
 * Missing env var -> 503, missing/invalid key -> 401. Comparison is constant time
 * (both sides hashed to equal length first).
 */
export function authorizeAknclient(req: Request): Response | null {
  const expected = process.env.AKNCLIENT_API_KEY?.trim();
  if (!expected) {
    return Response.json(
      { error: "AKNCLIENT_API_KEY not configured" },
      { status: 503, headers: AKNCLIENT_NO_STORE },
    );
  }
  const header = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!m) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers: AKNCLIENT_NO_STORE });
  }
  const a = createHash("sha256").update(m[1]).digest();
  const b = createHash("sha256").update(expected).digest();
  if (!timingSafeEqual(a, b)) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers: AKNCLIENT_NO_STORE });
  }
  return null;
}

/** Parses a JSON request body and rejects malformed or non-object payloads with 400. */
export async function readJsonObject(req: Request): Promise<Record<string, unknown> | Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: AKNCLIENT_NO_STORE });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json(
      { error: "Request body must be a JSON object" },
      { status: 400, headers: AKNCLIENT_NO_STORE },
    );
  }
  return body as Record<string, unknown>;
}

/** The startpage owner's uid, needed so aknclient rows show in the owner's own views. */
export function ownerUid(): string | null {
  return process.env.STARTPAGE_OWNER_UID?.trim() || null;
}

export function missingOwner(): Response {
  return Response.json(
    { error: "STARTPAGE_OWNER_UID not configured" },
    { status: 503, headers: AKNCLIENT_NO_STORE },
  );
}
