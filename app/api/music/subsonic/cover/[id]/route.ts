import { NO_STORE } from "@/lib/auth";
import { proxy, validId } from "@/lib/subsonic";
import { subsonicRoute } from "@/lib/subsonic-route";

export const dynamic = "force-dynamic";
export const maxDuration = 20;

/** Cover art (600px). Authenticated sessions only. */
export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  return subsonicRoute("cover", async () => {
    const { id } = await context.params;
    if (!validId(id)) {
      return Response.json({ error: "bad_request" }, { status: 400, headers: NO_STORE });
    }
    return proxy("getCoverArt", { id, size: 600 }, req);
  });
}
