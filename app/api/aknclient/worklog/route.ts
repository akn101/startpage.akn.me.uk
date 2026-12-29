import { AKNCLIENT_NO_STORE, authorizeAknclient, missingOwner, ownerUid, readJsonObject } from "@/lib/aknclient-auth";
import { parseWorklog, syncAknclientBlocks } from "@/lib/time-sessions";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const denied = authorizeAknclient(req);
  if (denied) return denied;
  const uid = ownerUid();
  if (!uid) return missingOwner();

  const body = await readJsonObject(req);
  if (body instanceof Response) return body;
  const parsed = parseWorklog(body);
  if ("error" in parsed) {
    return Response.json({ error: parsed.error }, { status: 400, headers: AKNCLIENT_NO_STORE });
  }

  const res = await syncAknclientBlocks(uid, parsed.blocks, parsed.range);
  if ("error" in res) {
    return Response.json({ error: res.error }, { status: 500, headers: AKNCLIENT_NO_STORE });
  }
  return Response.json(res, { headers: AKNCLIENT_NO_STORE });
}
