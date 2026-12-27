import { NO_STORE, requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

const GH_TIMEOUT_MS = 6000;

interface ContribDay {
  date: string;
  contributionCount: number;
}
interface ContribWeek {
  contributionDays: ContribDay[];
}

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  const token = process.env.GITHUB_TOKEN?.trim() ?? "";
  if (!token) {
    return Response.json(
      { weeks: [], totalContributions: 0, streak: 0 },
      { headers: NO_STORE }
    );
  }

  const now = new Date();
  const from = new Date(now);
  from.setDate(from.getDate() - 55); // ~8 weeks back

  const query = `{
    viewer {
      contributionsCollection(from: "${from.toISOString()}", to: "${now.toISOString()}") {
        contributionCalendar {
          totalContributions
          weeks {
            contributionDays {
              date
              contributionCount
            }
          }
        }
      }
    }
  }`;

  try {
    const res = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(GH_TIMEOUT_MS),
    });

    if (!res.ok) {
      return Response.json(
        { weeks: [], totalContributions: 0, streak: 0, error: "upstream_failed" },
        { status: 502, headers: NO_STORE }
      );
    }

    const data = await res.json();
    const cal = data?.data?.viewer?.contributionsCollection?.contributionCalendar;
    if (!cal || !Array.isArray(cal.weeks)) {
      return Response.json(
        { weeks: [], totalContributions: 0, streak: 0, error: "upstream_failed" },
        { status: 502, headers: NO_STORE }
      );
    }

    const weeks: ContribWeek[] = cal.weeks.map((w: ContribWeek) => ({
      contributionDays: Array.isArray(w?.contributionDays) ? w.contributionDays : [],
    }));

    // Compute current streak (consecutive days with >=1 contribution, going back from today)
    const allDays: ContribDay[] = weeks.flatMap((w) => w.contributionDays);
    const todayStr = now.toISOString().slice(0, 10);
    const sorted = [...allDays].sort((a, b) => b.date.localeCompare(a.date));
    let streak = 0;
    for (const day of sorted) {
      if (day.date > todayStr) continue;
      if (day.contributionCount > 0) streak++;
      else break;
    }

    const totalContributions =
      typeof cal.totalContributions === "number" && Number.isFinite(cal.totalContributions)
        ? cal.totalContributions
        : 0;

    return Response.json(
      { weeks, totalContributions, streak },
      { headers: NO_STORE }
    );
  } catch {
    return Response.json(
      { weeks: [], totalContributions: 0, streak: 0, error: "upstream_failed" },
      { status: 502, headers: NO_STORE }
    );
  }
}
