import { AKNCLIENT_NO_STORE, authorizeAknclient, readJsonObject } from "@/lib/aknclient-auth";
import { fetchReminders, createReminder, toggleReminder } from "@/lib/caldav";

export const dynamic = "force-dynamic";

const MAX_REMINDER_SUMMARY_LEN = 500;
const MAX_REMINDER_NOTES_LEN = 4000;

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

  if (typeof body.summary !== "string" || !body.summary.trim()) {
    return Response.json({ error: "summary is required" }, { status: 400, headers: AKNCLIENT_NO_STORE });
  }
  if (body.summary.trim().length > MAX_REMINDER_SUMMARY_LEN) {
    return Response.json(
      { error: `summary must be at most ${MAX_REMINDER_SUMMARY_LEN} chars` },
      { status: 400, headers: AKNCLIENT_NO_STORE },
    );
  }
  if (body.notes !== undefined && body.notes !== null && typeof body.notes !== "string") {
    return Response.json({ error: "notes must be a string or null" }, { status: 400, headers: AKNCLIENT_NO_STORE });
  }
  if (typeof body.notes === "string" && body.notes.length > MAX_REMINDER_NOTES_LEN) {
    return Response.json(
      { error: `notes must be at most ${MAX_REMINDER_NOTES_LEN} chars` },
      { status: 400, headers: AKNCLIENT_NO_STORE },
    );
  }

  let priority: number | null = null;
  if (body.priority !== undefined && body.priority !== null) {
    if (
      typeof body.priority !== "number" ||
      !Number.isInteger(body.priority) ||
      body.priority < 0 ||
      body.priority > 9
    ) {
      return Response.json(
        { error: "priority must be an integer between 0 and 9" },
        { status: 400, headers: AKNCLIENT_NO_STORE },
      );
    }
    priority = body.priority;
  }

  const result = await createReminder({
    summary: body.summary,
    due: typeof body.due === "string" ? body.due : null,
    priority,
    notes: typeof body.notes === "string" ? body.notes : null,
    calendarUrl: typeof body.calendarUrl === "string" ? body.calendarUrl : null,
  });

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

  if (typeof body.href !== "string" || !body.href.trim() || typeof body.completed !== "boolean") {
    return Response.json(
      { error: "href (string) and completed (boolean) are required" },
      { status: 400, headers: AKNCLIENT_NO_STORE },
    );
  }

  const result = await toggleReminder({
    href: body.href,
    etag: typeof body.etag === "string" ? body.etag : null,
    completed: body.completed,
  });

  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.status, headers: AKNCLIENT_NO_STORE });
  }
  return Response.json({ reminder: result.reminder }, { status: result.status, headers: AKNCLIENT_NO_STORE });
}
