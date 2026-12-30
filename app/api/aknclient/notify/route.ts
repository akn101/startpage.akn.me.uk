import { AKNCLIENT_NO_STORE, authorizeAknclient, readJsonObject } from "@/lib/aknclient-auth";
import { MAX_NOTIFY_BODY_LEN, MAX_NOTIFY_TITLE_LEN, storeNotification } from "@/lib/notify";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const denied = authorizeAknclient(req);
  if (denied) return denied;
  const body = await readJsonObject(req);
  if (body instanceof Response) return body;
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const message = typeof body.body === "string" ? body.body.trim() : "";
  if (!title || !message) {
    return Response.json(
      { error: "title and body are required" },
      { status: 400, headers: AKNCLIENT_NO_STORE },
    );
  }
  if (title.length > MAX_NOTIFY_TITLE_LEN || message.length > MAX_NOTIFY_BODY_LEN) {
    return Response.json(
      { error: `title (max ${MAX_NOTIFY_TITLE_LEN}) or body (max ${MAX_NOTIFY_BODY_LEN}) is too long` },
      { status: 400, headers: AKNCLIENT_NO_STORE },
    );
  }
  const { data, error } = await storeNotification({ title, body: message, source: "aknclient" });
  if (error || !data) {
    return Response.json(
      { error: error?.message ?? "Failed to store notification" },
      { status: 500, headers: AKNCLIENT_NO_STORE },
    );
  }
  return Response.json({ ok: true, id: data.id }, { headers: AKNCLIENT_NO_STORE });
}
