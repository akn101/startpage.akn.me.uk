import { requireAuth, NO_STORE } from "@/lib/auth";
import { SubsonicError, SubsonicNotConfigured, subsonicConfigured } from "@/lib/subsonic";

/** Auth gate + config check + uniform errors for the /api/music/subsonic/* routes. */
export async function subsonicRoute(label: string, fn: () => Promise<Response>): Promise<Response> {
  const denied = await requireAuth();
  if (denied) return denied;
  if (!subsonicConfigured()) {
    return Response.json({ error: "not_configured" }, { status: 503, headers: NO_STORE });
  }
  try {
    return await fn();
  } catch (e) {
    if (e instanceof SubsonicNotConfigured) {
      return Response.json({ error: "not_configured" }, { status: 503, headers: NO_STORE });
    }
    const msg = e instanceof SubsonicError ? e.message : "upstream error";
    console.error(`subsonic/${label}:`, msg);
    return Response.json({ error: "upstream_failed" }, { status: 502, headers: NO_STORE });
  }
}
