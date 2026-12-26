import { requireAuth } from "@/lib/auth";
import { isLifeConfigured, lifePost } from "@/lib/life-api";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const repo = typeof body.repo === "string" ? body.repo.trim() : "";
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const url = typeof body.url === "string" ? body.url.trim() : "";
  const kind = typeof body.kind === "string" ? body.kind.trim().slice(0, 32) : "ci";
  const pr = typeof body.pr === "number" && Number.isInteger(body.pr) && body.pr > 0 ? body.pr : undefined;
  const issue =
    typeof body.issue === "number" && Number.isInteger(body.issue) && body.issue > 0 ? body.issue : undefined;

  if (!REPO_RE.test(repo)) {
    return Response.json({ error: "repo must match owner/name" }, { status: 400 });
  }
  const [ownerSeg, nameSeg] = repo.split("/");
  if (ownerSeg === "." || ownerSeg === ".." || nameSeg === "." || nameSeg === "..") {
    return Response.json({ error: "repo must match owner/name" }, { status: 400 });
  }
  if (!title || title.length > 300) {
    return Response.json({ error: "title is required (1-300 chars)" }, { status: 400 });
  }
  if (!url || !isSafeHttpUrl(url)) {
    return Response.json({ error: "A valid http(s) url is required" }, { status: 400 });
  }

  if (!isLifeConfigured()) {
    return Response.json(
      {
        configured: false,
        error: "Set LIFE_API_URL and LIFE_API_TOKEN in Vercel to dispatch to Aria",
      },
      { status: 503 }
    );
  }

  const refLabel = pr ? `PR #${pr}` : issue ? `Issue #${issue}` : kind;
  const message = `CI failure autofix requested from Startpage for ${repo} (${refLabel}): ${title}\n${url}`;

  const result = await lifePost("/handoffs", {
    from_agent: "user",
    to_agent: "aria",
    priority: "normal",
    wake: true,
    subject: `Fix CI: ${repo} — ${title}`.slice(0, 200),
    message,
    metadata: {
      source: "startpage",
      repo,
      title,
      url,
      ...(pr !== undefined ? { pr } : {}),
      ...(issue !== undefined ? { issue } : {}),
      kind,
    },
  });

  if (!result.ok) {
    return Response.json(
      { configured: true, error: result.error ?? "Failed to dispatch handoff to Aria" },
      { status: result.status && result.status >= 400 && result.status < 500 ? result.status : 502 }
    );
  }

  return Response.json({ ok: true, configured: true, handoff: result.data ?? null });
}
