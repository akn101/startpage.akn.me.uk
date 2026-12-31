"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useAuth } from "@/context/AuthContext";
import {
  fetchPanelJson,
  formatUpdatedAt,
  isDisplayAbortError,
  parseBriefPayload,
  type DisplayBrief,
} from "@/lib/display-panels";
import {
  extractMomentumStats,
  formatSleepHours,
  getMomentumWarning,
  isLifeSnapshot,
  type LifeSnapshot,
} from "@/lib/momentum-panel";

export default function BriefHealthPanel() {
  const { authenticated } = useAuth();
  const [brief, setBrief] = useState<DisplayBrief | null>(null);
  const [briefState, setBriefState] = useState<"loading" | "ok" | "auth" | "err">("auth");
  const [life, setLife] = useState<LifeSnapshot | null>(null);
  const [lifeState, setLifeState] = useState<"loading" | "ok" | "auth" | "err" | "unconfigured">("auth");
  const [updated, setUpdated] = useState<Date | null>(null);

  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    if (!authenticated) {
      setBrief(null);
      setBriefState("auth");
      setLife(null);
      setLifeState("auth");
      return;
    }

    setBriefState((prev) => (prev === "auth" ? "loading" : prev));
    setLifeState((prev) => (prev === "auth" ? "loading" : prev));
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    const [bRes, lRes] = await Promise.allSettled([
      fetchPanelJson("/api/brief", { signal: controller.signal }),
      fetchPanelJson("/api/integrations/life", { signal: controller.signal }),
    ]);

    if (!mountedRef.current || seq !== seqRef.current || controller.signal.aborted) return;

    if (bRes.status === "fulfilled") {
      if (bRes.value.kind === "auth") {
        setBriefState("auth");
        setBrief(null);
      } else if (bRes.value.kind === "error") {
        setBriefState("err");
      } else {
        setBrief(parseBriefPayload(bRes.value.data));
        setBriefState("ok");
      }
    } else if (!isDisplayAbortError(bRes.reason)) {
      setBriefState("err");
    }

    if (lRes.status === "fulfilled") {
      if (lRes.value.kind === "auth") {
        setLifeState("auth");
        setLife(null);
      } else if (lRes.value.kind === "error" || !isLifeSnapshot(lRes.value.data)) {
        setLifeState("err");
      } else {
        setLife(lRes.value.data);
        setLifeState(lRes.value.data.configured ? "ok" : "unconfigured");
      }
    } else if (!isDisplayAbortError(lRes.reason)) {
      setLifeState("err");
    }

    setUpdated(new Date());
  }, [authenticated]);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    const id = setInterval(() => void load(), 10 * 60 * 1000);
    const onRefresh = () => void load();
    window.addEventListener("refreshData", onRefresh);
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      clearInterval(id);
      window.removeEventListener("refreshData", onRefresh);
    };
  }, [load]);

  const stats = life ? extractMomentumStats(life) : null;
  const lifeWarning = life ? getMomentumWarning(life) : null;
  const updStr = formatUpdatedAt(updated);

  return (
    <>
      <header className="eink-header">
        <span className="eink-header-title">Brief &amp; Health</span>
        <span className="eink-header-meta">Updated {updStr}</span>
      </header>

      <div className="eink-split">
        <section className="eink-col">
          <div className="eink-section-head">
            <span>
              Daily Brief
              {briefState === "err" && brief ? <span className="eink-stale-note"> · Stale</span> : null}
            </span>
            {brief?.timeLabel && <span className="eink-section-count">{brief.timeLabel}</span>}
          </div>

          {briefState === "auth" ? (
            <div className="eink-state">Sign in at /access (unlock PIN on TV) to read your brief.</div>
          ) : briefState === "loading" && !brief ? (
            <div className="eink-state">Loading daily brief…</div>
          ) : briefState === "err" && !brief ? (
            <div className="eink-state-row">
              <span className="eink-state">Brief unavailable right now.</span>
              <button type="button" className="eink-retry-btn" onClick={() => void load()}>
                Retry
              </button>
            </div>
          ) : brief?.text ? (
            <>
              {brief.title && <div className="eink-brief-title">{brief.title}</div>}
              <div className="eink-brief-summary">{brief.text}</div>
            </>
          ) : brief?.title ? (
            <div className="eink-brief-title">{brief.title}</div>
          ) : (
            <div className="eink-state">No brief generated yet.</div>
          )}
        </section>

        <section className="eink-col">
          <div className="eink-section-head">
            <span>
              Momentum &amp; Health
              {lifeState === "err" && stats ? <span className="eink-stale-note"> · Stale</span> : null}
            </span>
            {lifeWarning && <span className="eink-section-count">{lifeWarning}</span>}
          </div>

          {lifeState === "auth" ? (
            <div className="eink-state">Sign in at /access to view health metrics.</div>
          ) : lifeState === "unconfigured" ? (
            <div className="eink-state">Life API not configured.</div>
          ) : lifeState === "err" && !stats ? (
            <div className="eink-state-row">
              <span className="eink-state">Health snapshot unavailable.</span>
              <button type="button" className="eink-retry-btn" onClick={() => void load()}>
                Retry
              </button>
            </div>
          ) : stats ? (
            <div className="eink-metrics-grid">
              <div className="eink-metric-cell">
                <div className="eink-metric-val">
                  {stats.sleepHours !== null ? formatSleepHours(stats.sleepHours) : "—"}
                </div>
                <div className="eink-metric-lbl">Sleep</div>
              </div>
              <div className="eink-metric-cell">
                <div className="eink-metric-val">
                  {stats.steps !== null ? Math.round(stats.steps).toLocaleString("en-GB") : "—"}
                </div>
                <div className="eink-metric-lbl">Steps</div>
              </div>
              <div className="eink-metric-cell">
                <div className="eink-metric-val">
                  {stats.waterMl !== null ? `${Math.round(stats.waterMl)}ml` : "—"}
                </div>
                <div className="eink-metric-lbl">Water</div>
              </div>
              <div className="eink-metric-cell">
                <div className="eink-metric-val">
                  {stats.calories !== null ? Math.round(stats.calories) : "—"}
                </div>
                <div className="eink-metric-lbl">Calories</div>
              </div>
              <div className="eink-metric-cell">
                <div className="eink-metric-val">
                  {stats.pursuitsToday !== null ? stats.pursuitsToday : "—"}
                </div>
                <div className="eink-metric-lbl">Pursuits today</div>
              </div>
              <div className="eink-metric-cell">
                <div className="eink-metric-val">
                  {stats.pursuitsWeek !== null ? stats.pursuitsWeek : "—"}
                </div>
                <div className="eink-metric-lbl">Pursuits 7d</div>
              </div>
            </div>
          ) : (
            <div className="eink-state">Loading health snapshot…</div>
          )}
        </section>
      </div>
    </>
  );
}
