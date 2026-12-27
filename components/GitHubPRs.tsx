"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import {
  buildGridRows,
  contribCell,
  contribClass,
  EMPTY_GITHUB_DATA,
  extractRefNumber,
  formatRelativeAge,
  normalizeGithubError,
  parseGithubData,
  parseGithubGrid,
  safeGithubHref,
  type CIState,
  type FixState,
  type GitHubData,
  type GitHubGridData,
  type GitHubItem,
} from "@/lib/github-widget";

const CI_ICON: Record<string, string> = { SUCCESS: "✓", FAILURE: "✗", ERROR: "✗", PENDING: "●" };
const CI_CLASS: Record<string, string> = { SUCCESS: "ci-pass", FAILURE: "ci-fail", ERROR: "ci-fail", PENDING: "ci-pending" };
const DAY_SHORT = ["S", "M", "T", "W", "T", "F", "S"];

type Tab = "prs" | "reviews" | "issues" | "repos" | "grid";

export default function GitHubWidget() {
  const { authenticated } = useAuth();
  const [data, setData] = useState<GitHubData>(EMPTY_GITHUB_DATA);
  const [grid, setGrid] = useState<GitHubGridData | null>(null);
  const [tab, setTab] = useState<Tab>("repos");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [gridLoading, setGridLoading] = useState(false);
  const [gridError, setGridError] = useState<string | null>(null);
  const [fixStates, setFixStates] = useState<Record<string, FixState>>({});

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const gridSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const gridAbortRef = useRef<AbortController | null>(null);
  const hasLoadedRef = useRef(false);
  const gridAttemptedRef = useRef(false);
  const tabRef = useRef<Tab>(tab);
  const fixBusyRef = useRef<Set<string>>(new Set());

  hasLoadedRef.current = hasLoaded;
  tabRef.current = tab;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadAbortRef.current?.abort();
      gridAbortRef.current?.abort();
    };
  }, []);

  const loadMain = useCallback(async () => {
    if (!authenticated) return;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const seq = ++loadSeqRef.current;

    try {
      const res = await fetch("/api/integrations/github", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!mountedRef.current || seq !== loadSeqRef.current) return;

      const body = await res.json().catch(() => null);
      if (!mountedRef.current || seq !== loadSeqRef.current) return;

      if (res.status === 401 || res.status === 423) {
        hasLoadedRef.current = false;
        setHasLoaded(false);
        setData(EMPTY_GITHUB_DATA);
        setError(normalizeGithubError(res.status, body));
        setLoading(false);
        return;
      }

      if (!res.ok) {
        setError(
          hasLoadedRef.current
            ? "Could not refresh — showing last loaded data"
            : normalizeGithubError(res.status, body, "Could not load")
        );
        setLoading(false);
        return;
      }

      const parsed = parseGithubData(body);
      if (!parsed) {
        setError(
          hasLoadedRef.current
            ? "Could not refresh — showing last loaded data"
            : "Could not load"
        );
        setLoading(false);
        return;
      }

      hasLoadedRef.current = true;
      setHasLoaded(true);
      setData(parsed);
      setError(null);
      setLoading(false);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setError(
        hasLoadedRef.current
          ? "Could not refresh — showing last loaded data"
          : "Could not load"
      );
      setLoading(false);
    }
  }, [authenticated]);

  const loadGrid = useCallback(async () => {
    if (!authenticated) return;
    gridAttemptedRef.current = true;
    gridAbortRef.current?.abort();
    const controller = new AbortController();
    gridAbortRef.current = controller;
    const seq = ++gridSeqRef.current;
    setGridLoading(true);

    try {
      const res = await fetch("/api/display/github-grid", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!mountedRef.current || seq !== gridSeqRef.current) return;

      const body = await res.json().catch(() => null);
      if (!mountedRef.current || seq !== gridSeqRef.current) return;

      if (res.status === 401 || res.status === 423) {
        setGrid(null);
        setGridError(normalizeGithubError(res.status, body));
        setGridLoading(false);
        return;
      }

      if (!res.ok) {
        setGridError(normalizeGithubError(res.status, body, "Not available"));
        setGridLoading(false);
        return;
      }

      const parsed = parseGithubGrid(body);
      if (!parsed) {
        setGridError("Not available");
        setGridLoading(false);
        return;
      }

      setGrid(parsed);
      setGridError(null);
      setGridLoading(false);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      if (!mountedRef.current || seq !== gridSeqRef.current) return;
      setGridError("Not available");
      setGridLoading(false);
    }
  }, [authenticated]);

  useEffect(() => {
    if (!authenticated) {
      loadAbortRef.current?.abort();
      gridAbortRef.current?.abort();
      loadSeqRef.current += 1;
      gridSeqRef.current += 1;
      hasLoadedRef.current = false;
      gridAttemptedRef.current = false;
      fixBusyRef.current.clear();
      setHasLoaded(false);
      setData(EMPTY_GITHUB_DATA);
      setGrid(null);
      setError(null);
      setGridError(null);
      setGridLoading(false);
      setFixStates({});
      setLoading(false);
      return;
    }

    setLoading(true);
    void loadMain();

    const onRefresh = () => {
      void loadMain();
      if (gridAttemptedRef.current || tabRef.current === "grid") {
        void loadGrid();
      }
    };
    window.addEventListener("refreshData", onRefresh);
    return () => {
      window.removeEventListener("refreshData", onRefresh);
    };
  }, [authenticated, loadMain, loadGrid]);

  useEffect(() => {
    if (!authenticated || tab !== "grid" || gridAttemptedRef.current) return;
    void loadGrid();
  }, [authenticated, tab, loadGrid]);

  const dispatchFix = async (
    key: string,
    payload: { repo: string; title: string; url: string; pr?: number; issue?: number; kind: string }
  ) => {
    if (fixBusyRef.current.has(key)) return;
    fixBusyRef.current.add(key);
    setFixStates((prev) => ({ ...prev, [key]: { status: "sending" } }));

    try {
      const res = await fetch("/api/integrations/github-autofix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as { configured?: boolean; error?: string };
      if (!mountedRef.current) return;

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
      if (!mountedRef.current) return;
      setFixStates((prev) => ({ ...prev, [key]: { status: "error", tip: "Network error" } }));
    } finally {
      fixBusyRef.current.delete(key);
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
        aria-label={`${label === "Fix" ? "Fix failing CI" : label} for ${payload.repo}`}
        title={state?.tip ?? "Ask Aria to diagnose & fix failing CI"}
        onClick={() => void dispatchFix(key, payload)}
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

  const listItems: GitHubItem[] | null = tab === "repos" || tab === "grid" ? null : data[tab];
  const EMPTY: Record<Tab, string> = {
    prs: "no open PRs",
    reviews: "no reviews requested",
    issues: "no assigned issues",
    repos: "no recent activity",
    grid: "",
  };

  const gridRows = buildGridRows(grid);
  const showHardError = !loading && error !== null && !hasLoaded;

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
        {!authenticated && <div className="feed-empty">sign in to view GitHub</div>}

        {authenticated && loading && tab !== "grid" && <div className="feed-empty">loading…</div>}
        {authenticated && showHardError && tab !== "grid" && <div className="feed-error">{error}</div>}
        {authenticated && !loading && error && hasLoaded && tab !== "grid" && (
          <div className="feed-error">{error}</div>
        )}

        {authenticated && !loading && !showHardError && listItems && listItems.length === 0 && (
          <div className="feed-empty">{EMPTY[tab]}</div>
        )}

        {authenticated && !loading && !showHardError && listItems && listItems.map((item) => {
          const fullRepo = `${item.owner}/${item.repo}`;
          const safeUrl = safeGithubHref(item.url);
          const pr = extractRefNumber(item.url, "pull");
          const issue = extractRefNumber(item.url, "issues");
          const age = formatRelativeAge(item.createdAt);
          const meta = age ? `${fullRepo} · ${age}` : fullRepo;
          const bodyContent = (
            <>
              {item.ci != null && (
                <span className={`ci-dot ${CI_CLASS[item.ci] ?? ""}`} title={item.ci}>{CI_ICON[item.ci]}</span>
              )}
              <span className="gh-item-body">
                <span className="feed-item-title">{item.title}</span>
                <span className="feed-item-meta">{meta}</span>
              </span>
            </>
          );

          return (
            <div key={item.url} className="feed-item gh-item">
              {safeUrl ? (
                <a href={safeUrl} target="_blank" rel="noopener noreferrer" className="gh-item-link">
                  {bodyContent}
                </a>
              ) : (
                <div className="gh-item-link">{bodyContent}</div>
              )}
              {safeUrl && renderFixButton(item.url, item.ci, {
                repo: fullRepo,
                title: item.title,
                url: safeUrl,
                ...(pr !== undefined ? { pr } : {}),
                ...(issue !== undefined ? { issue } : {}),
                kind: tab,
              })}
            </div>
          );
        })}

        {authenticated && tab === "grid" && (
          <div className="gh-grid-wrap">
            {gridLoading && !grid && <div className="feed-empty">loading…</div>}
            {gridError && (
              <div className="feed-error">
                {gridError}{" "}
                <button
                  type="button"
                  className="gh-fix-btn"
                  disabled={gridLoading}
                  onClick={() => void loadGrid()}
                >
                  Retry
                </button>
              </div>
            )}
            {grid && (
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
                          <span
                            key={wi}
                            className={`gh-mini-cell ${contribClass(day.contributionCount)}`}
                            title={`${day.date}: ${day.contributionCount}`}
                          >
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
            {!gridLoading && !grid && !gridError && <div className="feed-empty">not available</div>}
          </div>
        )}

        {authenticated && !loading && !showHardError && tab === "repos" && data.repos.length === 0 && (
          <div className="feed-empty">{EMPTY.repos}</div>
        )}
        {authenticated && !loading && !showHardError && tab === "repos" && data.repos.map((repo) => {
          const fullRepo = `${repo.owner}/${repo.name}`;
          const safeUrl = safeGithubHref(repo.url);
          const age = formatRelativeAge(repo.pushedAt);
          const bodyContent = (
            <>
              <span className={`ci-badge${repo.ci ? ` ci-badge-${repo.ci.toLowerCase()}` : " ci-badge-none"}`}>
                {repo.ci ? CI_ICON[repo.ci] : "·"}
              </span>
              <span className="gh-item-body">
                <span className="feed-item-title">
                  <span className="gh-repo-owner">{repo.owner}</span>
                  <span className="gh-repo-sep">/</span>
                  <span className="gh-repo-name">{repo.name}</span>
                </span>
                {age && <span className="feed-item-meta">{age}</span>}
              </span>
            </>
          );

          return (
            <div key={repo.url} className="feed-item gh-item">
              {safeUrl ? (
                <a href={safeUrl} target="_blank" rel="noopener noreferrer" className="gh-item-link">
                  {bodyContent}
                </a>
              ) : (
                <div className="gh-item-link">{bodyContent}</div>
              )}
              {safeUrl && renderFixButton(repo.url, repo.ci, {
                repo: fullRepo,
                title: `CI failing on ${fullRepo}`,
                url: safeUrl,
                kind: "repo",
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
