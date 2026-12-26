import { NextResponse } from "next/server";
import { NO_STORE, requireAuth } from "@/lib/auth";
import { fetchCalendarPayload } from "@/lib/caldav";

// Without this, Next 14 prerenders this GET handler at build time and every
// request is served the events that existed when the deployment was built.
export const dynamic  = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  const { status, body } = await fetchCalendarPayload();
  return NextResponse.json(body, { status, headers: NO_STORE });
}
