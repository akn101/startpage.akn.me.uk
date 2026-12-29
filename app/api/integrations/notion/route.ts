import { NextResponse } from "next/server";
import { NO_STORE, requireAuth } from "@/lib/auth";
import { NOTION_TIMEOUT_MS, NOTION_VERSION, isPlainObject, safeNotionHref } from "@/lib/notion-tasks";

// Same trap as the calendar route: with no dynamic API in the handler, Next 14
// prerenders it at build time. The `revalidate` below doesn't rescue it either
// — that only applies to cached GET fetches, and Notion's query is a POST.
export const dynamic = "force-dynamic";
export const revalidate = 0;

function extractNotionTitle(props: Record<string, unknown>): string {
  const candidate =
    props["Name"] ??
    props["Task"] ??
    props["Title"] ??
    Object.values(props).find((p) => isPlainObject(p) && Array.isArray(p.title));
  if (!isPlainObject(candidate) || !Array.isArray(candidate.title)) return "Untitled";
  const joined = candidate.title
    .map((part) => (isPlainObject(part) && typeof part.plain_text === "string" ? part.plain_text : ""))
    .join("")
    .trim();
  return joined || "Untitled";
}

function extractNotionStatus(props: Record<string, unknown>): string {
  const statusProp = props["Status"] ?? props["状態"];
  if (!isPlainObject(statusProp)) return "";
  if (isPlainObject(statusProp.status) && typeof statusProp.status.name === "string") {
    return statusProp.status.name;
  }
  if (isPlainObject(statusProp.select) && typeof statusProp.select.name === "string") {
    return statusProp.select.name;
  }
  return "";
}

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  const dbId = process.env.NOTION_DATABASE_ID?.trim() ?? "";
  if (!token || !dbId) {
    return NextResponse.json({ tasks: [], status: "unconfigured" }, { headers: NO_STORE });
  }

  let res: Response;
  try {
    res = await fetch(`https://api.notion.com/v1/databases/${encodeURIComponent(dbId)}/query`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": NOTION_VERSION,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ page_size: 5 }),
      cache: "no-store",
      signal: AbortSignal.timeout(NOTION_TIMEOUT_MS),
    });
  } catch {
    return NextResponse.json(
      { tasks: [], status: "error", error: "Notion request failed" },
      { status: 502, headers: NO_STORE }
    );
  }

  if (!res.ok) {
    return NextResponse.json(
      { tasks: [], status: "error", error: `Notion returned ${res.status}` },
      { status: 502, headers: NO_STORE }
    );
  }

  const data = (await res.json().catch(() => null)) as { results?: unknown } | null;
  if (!isPlainObject(data) || !Array.isArray(data.results)) {
    return NextResponse.json(
      { tasks: [], status: "error", error: "Invalid Notion response" },
      { status: 502, headers: NO_STORE }
    );
  }

  const tasks = data.results
    .filter((page): page is Record<string, unknown> => isPlainObject(page) && typeof page.id === "string" && isPlainObject(page.properties))
    .map((page) => {
      const props = page.properties as Record<string, unknown>;
      return {
        id: page.id as string,
        title: extractNotionTitle(props),
        url: safeNotionHref(page.url),
        status: extractNotionStatus(props),
      };
    });

  return NextResponse.json({ tasks, status: "ok" }, { headers: NO_STORE });
}
