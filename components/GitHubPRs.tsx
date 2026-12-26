"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/context/AuthContext";

type CIState = "SUCCESS" | "FAILURE" | "ERROR" | "PENDING" | null;

interface Item { title: string; url: string; repo: string; owner: string; createdAt: string; ci?: CIState }
interface Repo  { name: string; owner: string; url: string; pushedAt: string; ci?: CIState }
interface GHData { prs: Item[]; reviews: Item[]; issues: Item[]; repos: Repo[] }
interface ContribDay  { date: string; contributionCount: number }
interface ContribWeek { contributionDays: ContribDay[] }
interface GridData { weeks: ContribWeek[]; totalContributions: number; streak: number }

type FixState = { status: "sending" | "sent" | "error" | "unconfigured"; tip?: string };

function contribCell(n: number): string {
  if (n === 0) return "·"; if (n <= 2) return "░"; if (n <= 5) return "▒"; if (n <= 9) return "▓"; return "█";
}
function contribClass(n: number): string {
  if (n === 0) return "gh-mini-0"; if (n <= 2) return "gh-mini-1"; if (n <= 5) return "gh-mini-2"; if (n <= 9) return "gh-mini-3"; return "gh-mini-4";
}

const CI_ICON:  Record<string, string> = { SUCCESS: "✓", FAILURE: "✗", ERROR: "✗", PENDING: "●" };
const CI_CLASS: Record<string, string> = { SUCCESS: "ci-pass", FAILURE: "ci-fail", ERROR: "ci-fail", PENDING: "ci-pending" };

function timeAgo(iso: string) {
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  if (d === 0) return "today";
  if (d === 1) return "1d ago";
  if (d < 30) return `${d}d ago`;
  return `${Math.floor(d / 30)}mo ago`;
}

function extractRefNumber(url: string, segment: "pull" | "issues"): number | undefined {
  const match = new RegExp(`/${segment}/(\\d+)`).exec(url);
  return match ? Number(match[1]) : undefined;
}

type Tab = "prs" | "reviews" | "issues" | "repos" | "grid";

export default function GitHubWidget() {
  const { authenticated } = useAuth();
  const [data, setData] = useState<GHData>({ prs: [], reviews: [], issues: [], repos: [] });
  const [grid, setGrid] = useState<GridData | null>(null);
  const [tab, setTab]   = useState<Tab>("repos");
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState(false);
  const [gridLoading, setGridLoading] = useState(false);
  const [fixStates, setFixStates] = useState<Record<string, FixState>>({});

  const load = () => {
    fetch("/api/integrations/github")
      .then((r) => r.json())
      .then((d) => { setData({ prs: d.prs ?? [], reviews: d.reviews ?? [], issues: d.issues ?? [], repos: d.repos ?? [] }); setLoading(false); })
      .catch(() => { setError(true); setLoading(false); });
  };

  useEffect(() => {
    load();
    window.addEventListener("refreshData", load);
    return () => window.removeEventListener("refreshData", load);
  }, []); // eslint-disable-line

  useEffect(() => {
    if (tab !== "grid" || grid || gridLoading) return;
    setGridLoading(true);
    fetch("/api/display/github-grid")
      .then((r) => r.json())
      .then((d) => { setGrid(d); setGridLoading(false); })
      .catch(() => setGridLoading(false));
  }, [tab, grid, gridLoading]);

  const dispatchFix = async (
    key: string,
    payload: { repo: string; title: string; url: string; pr?: number; issue?: number; kind: string }
  ) => {
    setFixStates((prev) => ({ ...prev, [key]: { status: "sending" } }));
    try {
      const res = await fetch("/api/integrations/github-autofix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as { configured?: boolean; error?: string };
      if (res.status === 503 && body.configured === false) {
        setFixStates((prev) => ({
          ...prev,
          [key]: { status: "unconfigured", tip: body.error ?? "Life API not configured" },
        }));
        return;
      }
      if (!res.ok) {
        setFixStates((prev) => ({
          ...prev,
          [key]: { status: "error", tip: body.error ?? "Dispatch failed" },
        }));
        return;
      }
      setFixStates((prev) => ({ ...prev, [key]: { status: "sent", tip: "Dispatched to Aria" } }));
    } catch {
      setFixStates((prev) => ({ ...prev, [key]: { status: "error", tip: "Network error" } }));
    }
  };

  const renderFixButton = (
    key: string,
    ci: CIState | undefined,
    payload: { repo: string; title: string; url: string; pr?: number; issue?: number; kind: string }
  ) => {
    if (!authenticated || (ci !== "FAILURE" && ci !== "ERROR")) return null;
    const state = fixStates[key];
    const label =
      state?.status === "sending"
        ? "…"
        : state?.status === "sent"
          ? "Sent to Aria"
          : state?.status === "unconfigured"
            ? "Setup"
            : state?.status === "error"
              ? "Retry"
              : "Fix";
    const cls = `gh-fix-btn${state?.status === "sent" ? " sent" : ""}${state?.status === "unconfigured" || state?.status === "error" ? " warn" : ""}`;
    return (
      <button
        type="button"
        className={cls}
        disabled={state?.status === "sending" || state?.status === "sent"}
        title={state?.tip ?? "Ask Aria to diagnose & fix failing CI"}
        onClick={() => dispatchFix(key, payload)}
      >
        {label}
      </button>
    );
  };

  const TABS: { key: Tab; label: string; count: number | null }[] = [
    { key: "prs",     label: "PRs",    count: data.prs.length },
    { key: "reviews", label: "Rev",    count: data.reviews.length },
    { key: "issues",  label: "Issues", count: data.issues.length },
    { key: "repos",   label: "Repos",  count: null },
    { key: "grid",    label: "Grid",   count: null },
  ];

  const listItems = (tab === "repos" || tab === "grid") ? null : data[tab];
  const EMPTY: Record<Tab, string> = {
    prs: "no open PRs", reviews: "no reviews requested",
    issues: "no assigned issues", repos: "no recent activity", grid: "",
  };

  const gridRows: (ContribDay | null)[][] = Array.from({ length: 7 }, () => []);
  if (grid?.weeks) {
    for (const week of grid.weeks) {
      for (let d = 0; d < 7; d++) {
        gridRows[d].push(week.contributionDays[d] ?? null);
      }
    }
  }
  const DAY_SHORT = ["S", "M", "T", "W", "T", "F", "S"];

  return (
    <div className="feed-widget glass-sm gh-widget">
      <div className="feed-widget-header">GitHub</div>

      <div className="gh-tabs" role="tablist" aria-label="GitHub views">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`gh-tab${tab === t.key ? " active" : ""}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
            {(t.count ?? 0) > 0 && <span className="gh-tab-count">{t.count}</span>}
          </button>
        ))}
      </div>

      <div className="feed-scroll gh-list">
        {loading && <div className="feed-empty">loading…</div>}
        {!loading && error && <div className="feed-error">could not load</div>}

        {!loading && !error && tab !== "repos" && tab !== "grid" && (listItems as Item[]).length === 0 && (
          <div className="feed-empty">{EMPTY[tab]}</div>
        )}

        {!loading && !error && tab !== "repos" && tab !== "grid" && (listItems as Item[]).map((item) => {
          const fullRepo = `${item.owner}/${item.repo}`;
          const pr = extractRefNumber(item.url, "pull");
          const issue = extractRefNumber(item.url, "issues");
          return (
            <div key={item.url} className="feed-item gh-item">
              <a href={item.url} target="_blank" rel="noopener noreferrer" className="gh-item-link">
                {item.ci != null && (
                  <span className={`ci-dot ${CI_CLASS[item.ci] ?? ""}`} title={item.ci}>{CI_ICON[item.ci]}</span>
                )}
                <span className="gh-item-body">
                  <span className="feed-item-title">{item.title}</span>
                  <span className="feed-item-meta">{fullRepo} · {timeAgo(item.createdAt)}</span>
                </span>
              </a>
              {renderFixButton(item.url, item.ci, {
                repo: fullRepo,
                title: item.title,
                url: item.url,
                ...(pr !== undefined ? { pr } : {}),
                ...(issue !== undefined ? { issue } : {}),
                kind: tab,
              })}
            </div>
          );
        })}

        {tab === "grid" && (
          <div className="gh-grid-wrap">
            {gridLoading && <div className="feed-empty">loading…</div>}
            {!gridLoading && grid && (
              <>
                <div className="gh-grid-stats">
                  <span>{grid.totalContributions} contributions</span>
                  <span className="gh-grid-streak">{grid.streak}d streak</span>
                </div>
                <div className="gh-grid-rows">
                  {gridRows.map((row, di) => (
                    <div key={di} className="gh-grid-row">
                      <span className="gh-grid-day-label">{DAY_SHORT[di]}</span>
                      {row.map((day, wi) =>
                        day ? (
                          <span key={wi} className={`gh-mini-cell ${contribClass(day.contributionCount)}`} title={`${day.date}: ${day.contributionCount}`}>
                            {contribCell(day.contributionCount)}
                          </span>
                        ) : (
                          <span key={wi} className="gh-mini-cell gh-mini-0"> </span>
                        )
                      )}
                    </div>
                  ))}
                </div>
                <div className="gh-grid-legend">· none &nbsp;░ 1-2 &nbsp;▒ 3-5 &nbsp;▓ 6-9 &nbsp;█ 10+</div>
              </>
            )}
            {!gridLoading && !grid && <div className="feed-empty">not available</div>}
          </div>
        )}

        {!loading && !error && tab === "repos" && data.repos.length === 0 && (
          <div className="feed-empty">{EMPTY.repos}</div>
        )}
        {!loading && !error && tab === "repos" && data.repos.map((repo) => {
          const fullRepo = `${repo.owner}/${repo.name}`;
          return (
            <div key={repo.url} className="feed-item gh-item">
              <a href={repo.url} target="_blank" rel="noopener noreferrer" className="gh-item-link">
                <span className={`ci-badge${repo.ci ? ` ci-badge-${repo.ci.toLowerCase()}` : " ci-badge-none"}`}>
                  {repo.ci ? CI_ICON[repo.ci] : "·"}
                </span>
                <span className="gh-item-body">
                  <span className="feed-item-title">
                    <span className="gh-repo-owner">{repo.owner}</span>
                    <span className="gh-repo-sep">/</span>
                    <span className="gh-repo-name">{repo.name}</span>
                  </span>
                  <span className="feed-item-meta">{timeAgo(repo.pushedAt)}</span>
                </span>
              </a>
              {renderFixButton(repo.url, repo.ci, {
                repo: fullRepo,
                title: `CI failing on ${fullRepo}`,
                url: repo.url,
                kind: "repo",
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
