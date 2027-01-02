import { NextResponse } from "next/server";
import { NO_STORE, requireAuth } from "@/lib/auth";
import {
  fetchReminders,
  createReminder,
  toggleReminder,
  validateCreateReminderInput,
  validateToggleReminderInput,
} from "@/lib/caldav";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  const params = new URL(req.url).searchParams;
  const includeCompleted = params.get("includeCompleted") === "true" || params.get("includeCompleted") === "1";
  const rawLimit = Number(params.get("limit") ?? 100);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.floor(rawLimit), 1), 250) : 100;

  const { status, body } = await fetchReminders({ includeCompleted, limit });
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  const parsed = validateCreateReminderInput(raw);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE });
  }

  const result = await createReminder(parsed.value);

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE });
  }
  return NextResponse.json({ reminder: result.reminder }, { status: result.status, headers: NO_STORE });
}

export async function PATCH(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  const parsed = validateToggleReminderInput(raw);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE });
  }

  const result = await toggleReminder(parsed.value);

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE });
  }
  return NextResponse.json({ reminder: result.reminder }, { status: result.status, headers: NO_STORE });
}
