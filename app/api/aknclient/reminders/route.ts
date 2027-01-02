import { AKNCLIENT_NO_STORE, authorizeAknclient, readJsonObject } from "@/lib/aknclient-auth";
import {
  fetchReminders,
  createReminder,
  toggleReminder,
  validateCreateReminderInput,
  validateToggleReminderInput,
} from "@/lib/caldav";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const denied = authorizeAknclient(req);
  if (denied) return denied;

  const params = new URL(req.url).searchParams;
  const includeCompleted = params.get("includeCompleted") === "true" || params.get("includeCompleted") === "1";
  const rawLimit = Number(params.get("limit") ?? 100);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.floor(rawLimit), 1), 250) : 100;

  const { status, body } = await fetchReminders({ includeCompleted, limit });
  return Response.json(body, { status, headers: AKNCLIENT_NO_STORE });
}

export async function POST(req: Request) {
  const denied = authorizeAknclient(req);
  if (denied) return denied;

  const body = await readJsonObject(req);
  if (body instanceof Response) return body;

  const parsed = validateCreateReminderInput(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400, headers: AKNCLIENT_NO_STORE });
  }

  const result = await createReminder(parsed.value);

  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.status, headers: AKNCLIENT_NO_STORE });
  }
  return Response.json({ reminder: result.reminder }, { status: result.status, headers: AKNCLIENT_NO_STORE });
}

export async function PATCH(req: Request) {
  const denied = authorizeAknclient(req);
  if (denied) return denied;

  const body = await readJsonObject(req);
  if (body instanceof Response) return body;

  const parsed = validateToggleReminderInput(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400, headers: AKNCLIENT_NO_STORE });
  }

  const result = await toggleReminder(parsed.value);

  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.status, headers: AKNCLIENT_NO_STORE });
  }
  return Response.json({ reminder: result.reminder }, { status: result.status, headers: AKNCLIENT_NO_STORE });
}
