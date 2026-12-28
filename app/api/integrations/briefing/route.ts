import { NO_STORE, requireAuth } from "@/lib/auth";
import { BriefingKind, fetchLifeBriefing, isLifeConfigured } from "@/lib/life-api";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const ALLOWED_KINDS = new Set<BriefingKind>(["auto", "morning", "midday", "evening", "weekly"]);

function normalizeBriefingResponse(raw: unknown, requestedKind: BriefingKind) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      configured: true,
      ok: true,
      active_kind: requestedKind === "auto" ? null : requestedKind,
      briefing: null,
      recent: [] as unknown[],
    };
  }
  const obj = raw as Record<string, unknown>;
  const recent = Array.isArray(obj.recent) ? obj.recent : [];
  const active_kind =
    typeof obj.active_kind === "string"
      ? obj.active_kind
      : requestedKind === "auto"
        ? null
        : requestedKind;

  if ("briefing" in obj) {
    return {
      configured: true,
      ok: true,
      active_kind,
      briefing: obj.briefing ?? null,
      recent,
    };
  }

  return {
    configured: true,
    ok: true,
    active_kind:
      active_kind ?? (typeof obj.kind === "string" ? obj.kind : null),
    briefing: obj,
    recent,
  };
}

export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  const rawKind = new URL(req.url).searchParams.get("kind");
  const kind = (rawKind === null || rawKind.trim() === "" ? "auto" : rawKind.trim().toLowerCase()) as BriefingKind;

  if (!ALLOWED_KINDS.has(kind)) {
    return Response.json(
      { error: "kind must be one of: auto, morning, midday, evening, weekly" },
      { status: 400, headers: NO_STORE }
    );
  }

  if (!isLifeConfigured()) {
    return Response.json(
      { configured: false, active_kind: null, briefing: null, recent: [] },
      { status: 200, headers: NO_STORE }
    );
  }

  const result = await fetchLifeBriefing(kind);
  if (!result.ok) {
    const status = result.status && result.status >= 400 && result.status < 500 ? result.status : 502;
    return Response.json(
      {
        configured: true,
        ok: false,
        error: result.error ?? "Life API request failed",
        active_kind: null,
        briefing: null,
        recent: [],
      },
      { status, headers: NO_STORE }
    );
  }

  return Response.json(
    {
      ...normalizeBriefingResponse(result.data, kind),
      fetchedAt: new Date().toISOString(),
    },
    { status: 200, headers: NO_STORE }
  );
}
