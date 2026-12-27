import { NO_STORE, requireAuth } from "@/lib/auth";
import { fetchLifeSnapshot, isLifeConfigured, postLifeEntry, validateLifePost } from "@/lib/life-api";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  const snapshot = await fetchLifeSnapshot();
  return Response.json(snapshot, { headers: NO_STORE });
}

export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  if (!isLifeConfigured()) {
    return Response.json(
      { configured: false, error: "LIFE_API_TOKEN not configured" },
      { status: 503, headers: NO_STORE }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  const parsed = validateLifePost(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400, headers: NO_STORE });
  }

  const result = await postLifeEntry(parsed.value);
  if (!result.ok) {
    return Response.json(
      { error: result.error ?? "Life API request failed" },
      {
        status: result.status && result.status >= 400 && result.status < 500 ? result.status : 502,
        headers: NO_STORE,
      }
    );
  }

  return Response.json(
    { ok: true, kind: parsed.value.kind, result: result.data ?? null },
    { headers: NO_STORE }
  );
}
