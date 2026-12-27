"use client";

import { useState, useEffect } from "react";

interface BriefResponse {
  text?: string;
  brief?: string;
  summary?: string;
  title?: string;
  highlights?: string[];
  at?: string;
  generatedAt?: string;
}

interface LifeSnapshot {
  configured?: boolean;
  brief?: Record<string, unknown> | null;
  food?: unknown;
  pursuits?: unknown;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asArray(v: unknown, ...keys: string[]): Record<string, unknown>[] {
  if (Array.isArray(v)) return v.filter((x): x is Record<string, unknown> => !!asRecord(x));
  const rec = asRecord(v);
  if (!rec) return [];
  for (const k of keys) {
    const candidate = rec[k];
    if (Array.isArray(candidate)) {
      return candidate.filter((x): x is Record<string, unknown> => !!asRecord(x));
    }
  }
  return [];
}

function isTodayUtcOrLocal(ts: unknown): boolean {
  if (typeof ts !== "string") return false;
  const today = new Date().toISOString().slice(0, 10);
  const localToday = new Date().toLocaleDateString("en-CA");
  return ts.startsWith(today) || ts.startsWith(localToday);
}

function isThisWeek(ts: unknown): boolean {
  if (typeof ts !== "string") return false;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return false;
  const diff = Date.now() - d.getTime();
  return diff >= -86_400_000 && diff <= 7 * 86_400_000;
}

function sumField(items: Record<string, unknown>[], field: string): number {
  return items.reduce((acc, it) => acc + (typeof it[field] === "number" ? (it[field] as number) : 0), 0);
}

function numFrom(obj: Record<string, unknown> | null, ...paths: string[]): number | null {
  if (!obj) return null;
  for (const p of paths) {
    let cur: unknown = obj;
    for (const part of p.split(".")) {
      cur = asRecord(cur)?.[part];
      if (cur === undefined || cur === null) break;
    }
    if (typeof cur === "number" && Number.isFinite(cur)) return cur;
  }
  return null;
}

function fmtSleep(hours: number): string {
  const r = Math.round(hours * 10) / 10;
  return `${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)}h`;
}

export default function BriefHealthPanel() {
  const [brief, setBrief] = useState<BriefResponse | null>(null);
  const [briefState, setBriefState] = useState<"ok" | "auth" | "err">("ok");
  const [life, setLife] = useState<LifeSnapshot | null>(null);
  const [lifeState, setLifeState] = useState<"ok" | "auth" | "err" | "unconfigured">("ok");
  const [updated, setUpdated] = useState(() => new Date());

  useEffect(() => {
    const load = async () => {
      const [bRes, lRes] = await Promise.allSettled([
        fetch("/api/brief", { cache: "no-store" }),
        fetch("/api/integrations/life", { cache: "no-store" }),
      ]);

      if (bRes.status === "fulfilled") {
        if (bRes.value.status === 401 || bRes.value.status === 423) {
          setBriefState("auth");
          setBrief(null);
        } else if (!bRes.value.ok) {
          setBriefState("err");
        } else {
          const data = (await bRes.value.json().catch(() => null)) as BriefResponse | null;
          setBrief(data);
          setBriefState("ok");
        }
      } else {
        setBriefState("err");
      }

      if (lRes.status === "fulfilled") {
        if (lRes.value.status === 401 || lRes.value.status === 423) {
          setLifeState("auth");
          setLife(null);
        } else if (!lRes.value.ok) {
          setLifeState("err");
        } else {
          const data = (await lRes.value.json().catch(() => null)) as LifeSnapshot | null;
          setLife(data);
          setLifeState(data?.configured === false ? "unconfigured" : "ok");
        }
      } else {
        setLifeState("err");
      }

      setUpdated(new Date());
    };

    load();
    const id = setInterval(load, 10 * 60 * 1000);
    return () => clearInterval(id);
  }, []);

  const briefText = brief?.text || brief?.brief || brief?.summary || "";
  const briefTime = brief?.at || brief?.generatedAt;
  const lifeBrief = asRecord(life?.brief);
  const foodRec = asRecord(life?.food);
  const pursuitsRec = asRecord(life?.pursuits);
  const foodEntries = asArray(life?.food, "entries", "items", "food", "logs");
  const pursuitEntries = asArray(life?.pursuits, "entries", "items", "pursuits", "sessions", "logs");
  const todayFood = foodEntries.filter((f) => isTodayUtcOrLocal(f.date ?? f.logged_at ?? f.created_at ?? f.timestamp));

  const sleepHours =
    numFrom(lifeBrief, "health.sleep_hours", "sleep.hours", "sleep_hours") ??
    (() => {
      const mins = numFrom(lifeBrief, "health.sleep_minutes", "sleep.minutes", "sleep_minutes");
      return mins !== null ? Math.round((mins / 60) * 10) / 10 : null;
    })();
  const steps = numFrom(lifeBrief, "health.steps", "steps", "activity.steps");
  const waterMl =
    numFrom(foodRec, "today.water_ml", "totals.water_ml", "water_today_ml") ??
    (todayFood.length > 0 ? Math.round(sumField(todayFood, "water_ml")) : null);
  const kcal =
    numFrom(foodRec, "today.calories", "totals.calories", "calories_today") ??
    (todayFood.length > 0 ? Math.round(sumField(todayFood, "calories")) : null);
  const pursuitsToday =
    numFrom(pursuitsRec, "today_count", "summary.today_count") ??
    (pursuitEntries.length > 0
      ? pursuitEntries.filter((p) => isTodayUtcOrLocal(p.date ?? p.logged_at ?? p.created_at ?? p.started_at)).length
      : null);
  const pursuitsWeek =
    numFrom(pursuitsRec, "week_count", "summary.week_count") ??
    (pursuitEntries.length > 0
      ? pursuitEntries.filter((p) => isThisWeek(p.date ?? p.logged_at ?? p.created_at ?? p.started_at)).length
      : null);

  const updStr = updated.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

  return (
    <>
      <header className="eink-header">
        <span className="eink-header-title">Brief &amp; Health</span>
        <span className="eink-header-meta">Updated {updStr}</span>
      </header>

      <div className="eink-split">
        <section className="eink-col">
          <div className="eink-section-head">
            <span>Daily Brief</span>
            {briefTime && (
              <span className="eink-section-count">
                {new Date(briefTime).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
              </span>
            )}
          </div>

          {briefState === "auth" ? (
            <div className="eink-state">Sign in at /access (unlock PIN on TV) to read your brief.</div>
          ) : briefState === "err" ? (
            <div className="eink-state">Brief unavailable right now.</div>
          ) : briefText ? (
            <>
              {brief?.title && <div className="eink-brief-title">{brief.title}</div>}
              <div className="eink-brief-summary">{briefText}</div>
            </>
          ) : (
            <div className="eink-state">No brief generated yet.</div>
          )}
        </section>

        <section className="eink-col">
          <div className="eink-section-head">
            <span>Momentum &amp; Health</span>
          </div>

          {lifeState === "auth" ? (
            <div className="eink-state">Sign in at /access to view health metrics.</div>
          ) : lifeState === "unconfigured" ? (
            <div className="eink-state">Life API not configured.</div>
          ) : lifeState === "err" ? (
            <div className="eink-state">Health snapshot unavailable.</div>
          ) : (
            <div className="eink-metrics-grid">
              <div className="eink-metric-cell">
                <div className="eink-metric-val">{sleepHours !== null ? fmtSleep(sleepHours) : "—"}</div>
                <div className="eink-metric-lbl">Sleep</div>
              </div>
              <div className="eink-metric-cell">
                <div className="eink-metric-val">{steps !== null ? Math.round(steps).toLocaleString("en-GB") : "—"}</div>
                <div className="eink-metric-lbl">Steps</div>
              </div>
              <div className="eink-metric-cell">
                <div className="eink-metric-val">{waterMl !== null ? `${Math.round(waterMl)}ml` : "—"}</div>
                <div className="eink-metric-lbl">Water</div>
              </div>
              <div className="eink-metric-cell">
                <div className="eink-metric-val">{kcal !== null ? Math.round(kcal) : "—"}</div>
                <div className="eink-metric-lbl">Calories</div>
              </div>
              <div className="eink-metric-cell">
                <div className="eink-metric-val">{pursuitsToday !== null ? pursuitsToday : "—"}</div>
                <div className="eink-metric-lbl">Pursuits today</div>
              </div>
              <div className="eink-metric-cell">
                <div className="eink-metric-val">{pursuitsWeek !== null ? pursuitsWeek : "—"}</div>
                <div className="eink-metric-lbl">Pursuits 7d</div>
              </div>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
