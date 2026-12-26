"use client";

import { useState, useEffect } from "react";

interface ProjectItem { id?: string; name: string; status?: string; category?: string }
interface PRItem { title: string; repo?: string; url?: string; ci?: string | null; number?: number }
interface ContribDay { date: string; contributionCount: number }
interface ContribWeek { contributionDays: ContribDay[] }

function level(count: number): number {
  if (count <= 0) return 0;
  if (count <= 2) return 1;
  if (count <= 5) return 2;
  if (count <= 9) return 3;
  return 4;
}

function ciTag(ci?: string | null): { text: string; solid: boolean } {
  const s = (ci || "").toLowerCase();
  if (s === "success" || s === "pass" || s === "passed") return { text: "PASS", solid: false };
  if (s === "failure" || s === "failed" || s === "error") return { text: "FAIL", solid: true };
  if (s === "pending" || s === "in_progress") return { text: "RUN", solid: false };
  return { text: "OPEN", solid: false };
}

export default function DevPanel() {
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [projState, setProjState] = useState<"ok" | "auth" | "err">("ok");
  const [prs, setPrs] = useState<PRItem[]>([]);
  const [prState, setPrState] = useState<"ok" | "auth" | "err">("ok");
  const [weeks, setWeeks] = useState<ContribWeek[]>([]);
  const [total, setTotal] = useState(0);
  const [streak, setStreak] = useState(0);
  const [updated, setUpdated] = useState(() => new Date());

  useEffect(() => {
    const load = async () => {
      const [pRes, gRes, ghRes] = await Promise.allSettled([
        fetch("/api/integrations/projects", { cache: "no-store" }),
        fetch("/api/display/github-grid", { cache: "no-store" }),
        fetch("/api/integrations/github", { cache: "no-store" }),
      ]);

      if (pRes.status === "fulfilled") {
        if (pRes.value.status === 401 || pRes.value.status === 423) {
          setProjState("auth");
          setProjects([]);
        } else if (!pRes.value.ok) {
          setProjState("err");
        } else {
          const data = await pRes.value.json().catch(() => null);
          const list = Array.isArray(data?.projects) ? (data.projects as ProjectItem[]) : [];
          setProjects(
            list.filter((p) => !["archived", "complete", "done"].includes((p.status || "").toLowerCase())).slice(0, 5)
          );
          setProjState("ok");
        }
      } else {
        setProjState("err");
      }

      if (gRes.status === "fulfilled" && gRes.value.ok) {
        const g = await gRes.value.json().catch(() => null);
        setWeeks(Array.isArray(g?.weeks) ? g.weeks.slice(-20) : []);
        setTotal(typeof g?.totalContributions === "number" ? g.totalContributions : 0);
        setStreak(typeof g?.streak === "number" ? g.streak : 0);
      }

      if (ghRes.status === "fulfilled") {
        if (ghRes.value.status === 401 || ghRes.value.status === 423) {
          setPrState("auth");
          setPrs([]);
        } else if (!ghRes.value.ok) {
          setPrState("err");
        } else {
          const d = await ghRes.value.json().catch(() => null);
          setPrs(Array.isArray(d?.prs) ? d.prs.slice(0, 8) : []);
          setPrState("ok");
        }
      } else {
        setPrState("err");
      }

      setUpdated(new Date());
    };

    load();
    const id = setInterval(load, 5 * 60 * 1000);
    return () => clearInterval(id);
  }, []);

  const updStr = updated.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const days: (ContribDay | null)[] = [];
  for (const w of weeks) {
    for (let i = 0; i < 7; i++) {
      days.push(w.contributionDays?.[i] ?? null);
    }
  }

  return (
    <>
      <header className="eink-header">
        <span className="eink-header-title">Dev &amp; Projects</span>
        <span className="eink-header-meta">Updated {updStr}</span>
      </header>

      <div className="eink-split">
        <section className="eink-col">
          <div className="eink-section-head">
            <span>Active Projects</span>
            {projects.length > 0 && <span className="eink-section-count">{projects.length}</span>}
          </div>

          {projState === "auth" ? (
            <div className="eink-state">Sign in at /access to load projects.</div>
          ) : projState === "err" ? (
            <div className="eink-state">Projects unavailable.</div>
          ) : projects.length === 0 ? (
            <div className="eink-state">No active projects.</div>
          ) : (
            <div className="eink-list">
              {projects.map((p, i) => (
                <div key={p.id || p.name || i} className="eink-row">
                  <span className="eink-row-main">◆ {p.name}</span>
                  {p.category && <span className="eink-badge">{p.category}</span>}
                </div>
              ))}
            </div>
          )}

          {days.length > 0 && (
            <div className="eink-gh-wrap" style={{ marginTop: "auto" }}>
              <div className="eink-section-head">
                <span>GitHub Activity</span>
                <span className="eink-section-count">{total} total · {streak}d streak</span>
              </div>
              <div className="eink-gh-grid">
                {days.map((d, i) => (
                  <span
                    key={d?.date || `pad-${i}`}
                    className={`eink-gh-sq eink-gh-lvl-${d ? level(d.contributionCount) : 0}`}
                    title={d ? `${d.date}: ${d.contributionCount}` : ""}
                  />
                ))}
              </div>
            </div>
          )}
        </section>

        <section className="eink-col">
          <div className="eink-section-head">
            <span>Open Pull Requests</span>
            {prs.length > 0 && <span className="eink-section-count">{prs.length}</span>}
          </div>

          {prState === "auth" ? (
            <div className="eink-state">Sign in at /access to load GitHub PRs.</div>
          ) : prState === "err" ? (
            <div className="eink-state">GitHub PRs unavailable.</div>
          ) : prs.length === 0 ? (
            <div className="eink-state">No open PRs.</div>
          ) : (
            <div className="eink-list">
              {prs.map((pr, i) => {
                const tag = ciTag(pr.ci);
                return (
                  <div key={pr.url || `${pr.repo}-${pr.title}-${i}`} className="eink-row">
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
