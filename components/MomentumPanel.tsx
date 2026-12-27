"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useAuth } from "@/context/AuthContext";
import {
  extractMomentumStats,
  extractRecentPursuits,
  formatSleepHours,
  getMomentumWarning,
  isLifeSnapshot,
  normalizeMomentumError,
  type LifeSnapshot,
} from "@/lib/momentum-panel";

export { formatSleepHours };

const REFRESH_MS = 15 * 60 * 1000;

export default function MomentumPanel({
  embedded = false,
  onConfiguredChange,
}: {
  embedded?: boolean;
  onConfiguredChange?: (configured: boolean) => void;
}) {
  const { authenticated } = useAuth();
  const [data, setData] = useState<LifeSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pursuitInput, setPursuitInput] = useState("");
  const [foodInput, setFoodInput] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);
  const configuredRef = useRef(false);
  const savingRef = useRef(false);

  const load = useCallback(async () => {
    if (!authenticated) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++loadSeqRef.current;

    try {
      const res = await fetch("/api/integrations/life", {
        cache: "no-store",
        signal: controller.signal,
      });

      if (seq !== loadSeqRef.current) return;

      if (!res.ok) {
        const errPayload = await res.json().catch(() => null);
        if (seq !== loadSeqRef.current) return;
        const msg = normalizeMomentumError(res.status, errPayload);
        if (res.status === 401 || res.status === 423) {
          configuredRef.current = false;
          setData(null);
          setFeedback(null);
          setLoadError(msg);
          onConfiguredChange?.(false);
        } else {
          setLoadError(msg);
          onConfiguredChange?.(configuredRef.current);
        }
        setLoading(false);
        return;
      }

      const payload: unknown = await res.json().catch(() => null);
      if (seq !== loadSeqRef.current) return;

      if (!isLifeSnapshot(payload)) {
        setLoadError("Couldn't load Momentum");
        onConfiguredChange?.(configuredRef.current);
        setLoading(false);
        return;
      }

      configuredRef.current = payload.configured;
      setData(payload);
      setLoadError(null);
      onConfiguredChange?.(payload.configured);
      setLoading(false);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq !== loadSeqRef.current) return;
      setLoadError("Couldn't load Momentum");
      onConfiguredChange?.(configuredRef.current);
      setLoading(false);
    }
  }, [authenticated, onConfiguredChange]);

  useEffect(() => {
    if (!authenticated) {
      loadSeqRef.current++;
      abortRef.current?.abort();
      configuredRef.current = false;
      setData(null);
      setLoadError(null);
      setFeedback(null);
      setLoading(false);
      onConfiguredChange?.(false);
      return;
    }
    setLoading(true);
    void load();
    const id = setInterval(() => { void load(); }, REFRESH_MS);
    const onRefresh = () => { void load(); };
    window.addEventListener("refreshData", onRefresh);
    window.addEventListener("refreshLife", onRefresh);
    return () => {
      loadSeqRef.current++;
      abortRef.current?.abort();
      clearInterval(id);
      window.removeEventListener("refreshData", onRefresh);
      window.removeEventListener("refreshLife", onRefresh);
    };
  }, [authenticated, load, onConfiguredChange]);

  const submitEntry = useCallback(
    async (tag: string, payload: Record<string, unknown>, successMsg: string) => {
      if (savingRef.current) return false;
      savingRef.current = true;
      setSaving(tag);
      setFeedback(null);
      try {
        const res = await fetch("/api/integrations/life", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const errPayload = await res.json().catch(() => null);
          const msg = normalizeMomentumError(res.status, errPayload, "Save failed");
          if (res.status === 401 || res.status === 423) {
            configuredRef.current = false;
            setData(null);
            setLoadError(msg);
            onConfiguredChange?.(false);
          }
          setFeedback({ kind: "err", text: msg });
          return false;
        }
        setFeedback({ kind: "ok", text: successMsg });
        void load();
        return true;
      } catch {
        setFeedback({ kind: "err", text: "Network error" });
        return false;
      } finally {
        savingRef.current = false;
        setSaving(null);
      }
    },
    [load, onConfiguredChange]
  );

  if (!authenticated) return null;
  if (loading) return null;
  if (!data?.configured) {
    if (embedded || !loadError) return null;
    return (
      <div className="feed-widget glass-sm momentum-widget">
        <div className="feed-widget-header">
          <span>Momentum</span>
        </div>
        <div className="momentum-status-row">
          <span className="momentum-status-warn">{loadError}</span>
          <button type="button" className="momentum-retry-btn" onClick={() => { void load(); }}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  const stats = extractMomentumStats(data);
  const recentPursuits = extractRecentPursuits(data.pursuits, 3);
  const warning = loadError ?? getMomentumWarning(data);

  const handleWater = () => submitEntry("water", { kind: "water", water_ml: 250 }, "+250ml logged");

  const handlePursuit = async () => {
    const name = pursuitInput.trim();
    if (!name || savingRef.current) return;
    const ok = await submitEntry(
      "pursuit",
      { kind: "pursuit", pursuit: name, duration_min: 20 },
      `Logged ${name} (20m)`
    );
    if (ok) setPursuitInput("");
  };

  const handleFood = async () => {
    const desc = foodInput.trim();
    if (!desc || savingRef.current) return;
    const ok = await submitEntry("food", { kind: "food", description: desc }, `Logged ${desc}`);
    if (ok) setFoodInput("");
  };

  const content = (
    <div className="feed-scroll momentum-body">
      {warning && (
        <div className="momentum-status-row" role="status">
          <span className="momentum-status-warn">{warning}</span>
          {loadError && (
            <button type="button" className="momentum-retry-btn" onClick={() => { void load(); }}>
              Retry
            </button>
          )}
        </div>
      )}

      <div className="momentum-stats">
        <div className="momentum-stat">
          <span className="momentum-stat-val">
            {stats.sleepHours !== null ? formatSleepHours(stats.sleepHours) : "—"}
          </span>
          <span className="momentum-stat-lbl">sleep</span>
        </div>
        <div className="momentum-stat">
          <span className="momentum-stat-val">
            {stats.steps !== null ? Math.round(stats.steps).toLocaleString("en-GB") : "—"}
          </span>
          <span className="momentum-stat-lbl">steps</span>
        </div>
        <div className="momentum-stat">
          <span className="momentum-stat-val">
            {stats.calories !== null ? Math.round(stats.calories) : "—"}
          </span>
          <span className="momentum-stat-lbl">kcal</span>
        </div>
        <div className="momentum-stat">
          <span className="momentum-stat-val">
            {stats.proteinG !== null ? `${Math.round(stats.proteinG)}g` : "—"}
          </span>
          <span className="momentum-stat-lbl">protein</span>
        </div>
        <div className="momentum-stat">
          <span className="momentum-stat-val">
            {stats.waterMl !== null ? `${Math.round(stats.waterMl)}ml` : "—"}
          </span>
          <span className="momentum-stat-lbl">water</span>
        </div>
        <div className="momentum-stat">
          <span className="momentum-stat-val">
            {stats.pursuitsToday !== null ? stats.pursuitsToday : "—"}/
            {stats.pursuitsWeek !== null ? stats.pursuitsWeek : "—"}
          </span>
          <span className="momentum-stat-lbl">today/wk</span>
        </div>
      </div>

      {recentPursuits.length > 0 && (
        <div className="momentum-recent">
          {recentPursuits.map((p) => (
            <div key={p.key} className="momentum-recent-row">
              <span className="momentum-recent-name" title={p.label}>
                {p.label}
              </span>
              {p.duration && <span className="momentum-recent-dur">{p.duration}</span>}
            </div>
          ))}
        </div>
      )}

      <div className="momentum-forms">
        <div className="momentum-form-row">
          <input
            type="text"
            className="momentum-input"
            placeholder="Log pursuit (20m)…"
            aria-label="Log 20 minute pursuit"
            value={pursuitInput}
            onChange={(e) => setPursuitInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handlePursuit();
            }}
          />
          <button
            type="button"
            className="task-add-btn"
            disabled={saving !== null || !pursuitInput.trim()}
            onClick={() => { void handlePursuit(); }}
            title="Log 20m pursuit"
            aria-label="Log 20 minute pursuit"
          >
            +
          </button>
        </div>
        <div className="momentum-form-row">
          <input
            type="text"
            className="momentum-input"
            placeholder="Quick food log…"
            aria-label="Quick food log"
            value={foodInput}
            onChange={(e) => setFoodInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleFood();
            }}
          />
          <button
            type="button"
            className="momentum-pill-btn momentum-inline-water"
            disabled={saving !== null}
            onClick={() => { void handleWater(); }}
            title="Log 250ml water"
            aria-label="Log 250ml water"
          >
            {saving === "water" ? "…" : "+250ml"}
          </button>
          <button
            type="button"
            className="task-add-btn"
            disabled={saving !== null || !foodInput.trim()}
            onClick={() => { void handleFood(); }}
            title="Log food"
            aria-label="Log food"
          >
            +
          </button>
        </div>
      </div>

      {feedback && (
        <div className={feedback.kind === "err" ? "feed-error" : "momentum-feedback-ok"} role="status">
          {feedback.text}
        </div>
      )}
    </div>
  );

  if (embedded) return content;

  return (
    <div className="feed-widget glass-sm momentum-widget">
      <div className="feed-widget-header">
        <span>Momentum</span>
        <button
          type="button"
          className="momentum-pill-btn"
          disabled={saving !== null}
          onClick={() => { void handleWater(); }}
          title="Log 250ml water"
          aria-label="Log 250ml water"
        >
          {saving === "water" ? "…" : "+250ml"}
        </button>
      </div>
      {content}
    </div>
  );
}
