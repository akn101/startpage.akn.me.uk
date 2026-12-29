import { AKNCLIENT_NO_STORE, authorizeAknclient, missingOwner, ownerUid, readJsonObject } from "@/lib/aknclient-auth";
import { listTodos, setTodoDone } from "@/lib/todos";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const denied = authorizeAknclient(req);
  if (denied) return denied;
  const uid = ownerUid();
  if (!uid) return missingOwner();
  const { data, error } = await listTodos(uid);
  if (error) return Response.json({ error: error.message }, { status: 500, headers: AKNCLIENT_NO_STORE });
  return Response.json({ todos: data ?? [] }, { headers: AKNCLIENT_NO_STORE });
}

export async function PATCH(req: Request) {
  const denied = authorizeAknclient(req);
  if (denied) return denied;
  const uid = ownerUid();
  if (!uid) return missingOwner();
  const body = await readJsonObject(req);
  if (body instanceof Response) return body;
  if (typeof body.id !== "string" || !body.id.trim() || typeof body.done !== "boolean") {
    return Response.json(
      { error: "id (string) and done (boolean) are required" },
      { status: 400, headers: AKNCLIENT_NO_STORE },
    );
  }
  const { data, error } = await setTodoDone(uid, body.id.trim(), body.done);
  if (error) return Response.json({ error: error.message }, { status: 500, headers: AKNCLIENT_NO_STORE });
  if (!data) return Response.json({ error: "Not found" }, { status: 404, headers: AKNCLIENT_NO_STORE });
  return Response.json(data, { headers: AKNCLIENT_NO_STORE });
}
