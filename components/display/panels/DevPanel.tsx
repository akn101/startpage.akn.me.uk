"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useAuth } from "@/context/AuthContext";
import {
  ciBadge,
  extractDevGrid,
  fetchPanelJson,
  filterActiveProjects,
  formatUpdatedAt,
  isDisplayAbortError,
  type DisplayGridSummary,
  type DisplayProject,
} from "@/lib/display-panels";
import { contribClass, parseGithubData, type GitHubItem } from "@/lib/github-widget";

function gridLevel(count: number): number {
  const cls = contribClass(count);
  return Number(cls.slice(-1)) || 0;
}

export default function DevPanel() {
  const { authenticated } = useAuth();
  const [projects, setProjects] = useState<DisplayProject[]>([]);
  const [projState, setProjState] = useState<"loading" | "ok" | "auth" | "err">("auth");
  const [prs, setPrs] = useState<GitHubItem[]>([]);
  const [prState, setPrState] = useState<"loading" | "ok" | "auth" | "err">("auth");
  const [grid, setGrid] = useState<DisplayGridSummary | null>(null);
  const [gridState, setGridState] = useState<"loading" | "ok" | "auth" | "err">("auth");
  const [updated, setUpdated] = useState<Date | null>(null);

  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    if (!authenticated) {
      setProjects([]);
      setProjState("auth");
      setPrs([]);
      setPrState("auth");
      setGrid(null);
      setGridState("auth");
      return;
    }

    setProjState((prev) => (prev === "auth" ? "loading" : prev));
    setPrState((prev) => (prev === "auth" ? "loading" : prev));
    setGridState((prev) => (prev === "auth" ? "loading" : prev));
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    const [pRes, gRes, ghRes] = await Promise.allSettled([
      fetchPanelJson("/api/integrations/projects", { signal: controller.signal }),
      fetchPanelJson("/api/display/github-grid", { signal: controller.signal }),
      fetchPanelJson("/api/integrations/github", { signal: controller.signal }),
    ]);

    if (!mountedRef.current || seq !== seqRef.current || controller.signal.aborted) return;

    if (pRes.status === "fulfilled") {
      if (pRes.value.kind === "auth") {
        setProjState("auth");
        setProjects([]);
      } else if (pRes.value.kind === "error") {
        setProjState("err");
      } else {
        setProjects(filterActiveProjects(pRes.value.data, 5));
        setProjState("ok");
      }
    } else if (!isDisplayAbortError(pRes.reason)) {
      setProjState("err");
    }

    if (gRes.status === "fulfilled") {
      if (gRes.value.kind === "auth") {
        setGridState("auth");
        setGrid(null);
      } else if (gRes.value.kind === "error") {
        setGridState("err");
      } else {
        const parsedGrid = extractDevGrid(gRes.value.data, 20);
        if (parsedGrid) {
          setGrid(parsedGrid);
          setGridState("ok");
        } else {
          setGridState("err");
        }
      }
    } else if (!isDisplayAbortError(gRes.reason)) {
      setGridState("err");
    }

    if (ghRes.status === "fulfilled") {
      if (ghRes.value.kind === "auth") {
        setPrState("auth");
        setPrs([]);
      } else if (ghRes.value.kind === "error") {
        setPrState("err");
      } else {
        const parsed = parseGithubData(ghRes.value.data);
        if (parsed) {
          setPrs(parsed.prs.slice(0, 8));
          setPrState("ok");
        } else {
          setPrState("err");
        }
      }
    } else if (!isDisplayAbortError(ghRes.reason)) {
      setPrState("err");
    }

    setUpdated(new Date());
  }, [authenticated]);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    const id = setInterval(() => void load(), 5 * 60 * 1000);
    const onRefresh = () => void load();
    window.addEventListener("refreshData", onRefresh);
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      clearInterval(id);
      window.removeEventListener("refreshData", onRefresh);
    };
  }, [load]);

  const updStr = formatUpdatedAt(updated);

  return (
    <>
      <header className="eink-header">
        <span className="eink-header-title">Dev &amp; Projects</span>
        <span className="eink-header-meta">Updated {updStr}</span>
      </header>

      <div className="eink-split">
        <section className="eink-col">
          <div className="eink-section-head">
            <span>
              Active Projects
              {projState === "err" && projects.length > 0 ? <span className="eink-stale-note"> · Stale</span> : null}
            </span>
            {projects.length > 0 && <span className="eink-section-count">{projects.length}</span>}
          </div>

          {projState === "auth" ? (
            <div className="eink-state">Sign in at /access to load projects.</div>
          ) : projState === "loading" && projects.length === 0 ? (
            <div className="eink-state">Loading projects…</div>
          ) : projState === "err" && projects.length === 0 ? (
            <div className="eink-state-row">
              <span className="eink-state">Projects unavailable.</span>
              <button type="button" className="eink-retry-btn" onClick={() => void load()}>
                Retry
              </button>
            </div>
          ) : projects.length === 0 ? (
            <div className="eink-state">No active projects.</div>
          ) : (
            <div className="eink-list">
              {projects.map((p) => (
                <div key={p.id} className="eink-row">
                  <span className="eink-row-main">◆ {p.name}</span>
                  {p.category && <span className="eink-badge">{p.category}</span>}
                </div>
              ))}
            </div>
          )}

          {grid && grid.days.length > 0 ? (
            <div className="eink-gh-wrap" style={{ marginTop: "auto" }}>
              <div className="eink-section-head">
                <span>
                  GitHub Activity
                  {gridState === "err" ? <span className="eink-stale-note"> · Stale</span> : null}
                </span>
                <span className="eink-section-count">
                  {grid.total} total · {grid.streak}d streak
                </span>
              </div>
              <div className="eink-gh-grid">
                {grid.days.map((d, i) => (
                  <span
                    key={d?.date || `pad-${i}`}
                    className={`eink-gh-sq eink-gh-lvl-${d ? gridLevel(d.contributionCount) : 0}`}
                    title={d ? `${d.date}: ${d.contributionCount}` : ""}
                  />
                ))}
              </div>
            </div>
          ) : gridState === "err" ? (
            <div className="eink-state-row" style={{ marginTop: "auto" }}>
              <span className="eink-state">Activity grid unavailable.</span>
              <button type="button" className="eink-retry-btn" onClick={() => void load()}>
                Retry
              </button>
            </div>
          ) : null}
        </section>

        <section className="eink-col">
          <div className="eink-section-head">
            <span>
              Open Pull Requests
              {prState === "err" && prs.length > 0 ? <span className="eink-stale-note"> · Stale</span> : null}
            </span>
            {prs.length > 0 && <span className="eink-section-count">{prs.length}</span>}
          </div>

          {prState === "auth" ? (
            <div className="eink-state">Sign in at /access to load GitHub PRs.</div>
          ) : prState === "loading" && prs.length === 0 ? (
            <div className="eink-state">Loading GitHub PRs…</div>
          ) : prState === "err" && prs.length === 0 ? (
            <div className="eink-state-row">
              <span className="eink-state">GitHub PRs unavailable.</span>
              <button type="button" className="eink-retry-btn" onClick={() => void load()}>
                Retry
              </button>
            </div>
          ) : prs.length === 0 ? (
            <div className="eink-state">No open PRs.</div>
          ) : (
            <div className="eink-list">
              {prs.map((pr) => {
                const tag = ciBadge(pr.ci);
                return (
                  <div key={pr.url} className="eink-row">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="eink-row-main">{pr.title}</div>
                      {pr.repo && <div className="eink-row-sub">{pr.repo}</div>}
                    </div>
                    <span className={`eink-badge${tag.solid ? " eink-badge--solid" : ""}`}>
                      {tag.text}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
