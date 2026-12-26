"use client";

import { useEffect, useState, useCallback } from "react";
import { useAuth } from "@/context/AuthContext";

interface LifeSnapshot {
  configured: boolean;
  brief?: Record<string, unknown> | null;
  pursuits?: unknown;
  food?: unknown;
  activities?: unknown;
  fetchedAt?: string;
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

export function formatSleepHours(hours: number): string {
  const rounded = Math.round(hours * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}h`;
}

function numFrom(obj: Record<string, unknown> | null, ...paths: string[]): number | null {
  if (!obj) return null;
  for (const p of paths) {
    const parts = p.split(".");
    let cur: unknown = obj;
    for (const part of parts) {
      cur = asRecord(cur)?.[part];
      if (cur === undefined || cur === null) break;
    }
    if (typeof cur === "number" && Number.isFinite(cur)) return cur;
  }
  return null;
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
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  return diff >= -86_400_000 && diff <= 7 * 86_400_000;
}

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
  const [pursuitInput, setPursuitInput] = useState("");
  const [foodInput, setFoodInput] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(() => {
    if (!authenticated) return;
    fetch("/api/integrations/life", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: LifeSnapshot | null) => {
        setData(d);
        onConfiguredChange?.(Boolean(d?.configured));
        setLoading(false);
      })
      .catch(() => {
        onConfiguredChange?.(false);
        setLoading(false);
      });
  }, [authenticated, onConfiguredChange]);

  useEffect(() => {
    if (!authenticated) {
      setData(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    load();
    const id = setInterval(load, REFRESH_MS);
    window.addEventListener("refreshData", load);
    window.addEventListener("refreshLife", load);
    return () => {
      clearInterval(id);
      window.removeEventListener("refreshData", load);
      window.removeEventListener("refreshLife", load);
    };
  }, [authenticated, load]);

  const submitEntry = useCallback(
    async (tag: string, payload: Record<string, unknown>, successMsg: string) => {
      setSaving(tag);
      setFeedback(null);
      try {
        const res = await fetch("/api/integrations/life", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: "Save failed" }));
          setFeedback({ kind: "err", text: err.error ?? "Save failed" });
          return false;
        }
        setFeedback({ kind: "ok", text: successMsg });
        load();
        return true;
      } catch {
        setFeedback({ kind: "err", text: "Network error" });
        return false;
      } finally {
        setSaving(null);
      }
    },
    [load]
  );

  if (!authenticated) return null;
  if (loading) return null;
  if (!data?.configured) return null;

  const brief = asRecord(data.brief);
  const foodEntries = asArray(data.food, "entries", "items", "food", "logs");
  const pursuitEntries = asArray(data.pursuits, "entries", "items", "pursuits", "sessions", "logs");
  const foodRec = asRecord(data.food);
  const pursuitsRec = asRecord(data.pursuits);

  const sleepHours =
    numFrom(brief, "health.sleep_hours", "sleep.hours", "sleep_hours") ??
    (() => {
      const mins = numFrom(brief, "health.sleep_minutes", "sleep.minutes", "sleep_minutes");
      return mins !== null ? Math.round((mins / 60) * 10) / 10 : null;
    })();

  const steps = numFrom(brief, "health.steps", "steps", "activity.steps");

  const todayFood = foodEntries.filter((f) => isTodayUtcOrLocal(f.date ?? f.logged_at ?? f.created_at ?? f.timestamp));
  const foodSource = todayFood.length > 0 ? todayFood : [];

  const sumField = (items: Record<string, unknown>[], field: string) =>
    items.reduce((acc, it) => acc + (typeof it[field] === "number" ? (it[field] as number) : 0), 0);

  const calories =
    numFrom(foodRec, "today.calories", "totals.calories", "calories_today") ??
    (foodSource.length > 0 ? Math.round(sumField(foodSource, "calories")) : null);
  const proteinG =
    numFrom(foodRec, "today.protein_g", "totals.protein_g", "protein_today_g") ??
    (foodSource.length > 0 ? Math.round(sumField(foodSource, "protein_g")) : null);
  const waterMl =
    numFrom(foodRec, "today.water_ml", "totals.water_ml", "water_today_ml") ??
    (foodSource.length > 0 ? Math.round(sumField(foodSource, "water_ml")) : null);

  const pursuitsToday =
    numFrom(pursuitsRec, "today_count", "summary.today_count") ??
    pursuitEntries.filter((p) => isTodayUtcOrLocal(p.date ?? p.logged_at ?? p.created_at ?? p.started_at)).length;
  const pursuitsWeek =
    numFrom(pursuitsRec, "week_count", "summary.week_count") ??
    pursuitEntries.filter((p) => isThisWeek(p.date ?? p.logged_at ?? p.created_at ?? p.started_at)).length;

  const recentPursuits = pursuitEntries.slice(0, 3);

  const handleWater = () => submitEntry("water", { kind: "water", water_ml: 250 }, "+250ml logged");

  const handlePursuit = async () => {
    const name = pursuitInput.trim();
    if (!name) return;
    const ok = await submitEntry("pursuit", { kind: "pursuit", pursuit: name, duration_min: 20 }, `Logged ${name} (20m)`);
    if (ok) setPursuitInput("");
  };

  const handleFood = async () => {
    const desc = foodInput.trim();
    if (!desc) return;
    const ok = await submitEntry("food", { kind: "food", description: desc }, `Logged ${desc}`);
    if (ok) setFoodInput("");
  };

  const content = (
    <div className="feed-scroll momentum-body">
      <div className="momentum-stats">
        <div className="momentum-stat">
          <span className="momentum-stat-val">{sleepHours !== null ? formatSleepHours(sleepHours) : "—"}</span>
          <span className="momentum-stat-lbl">sleep</span>
        </div>
        <div className="momentum-stat">
          <span className="momentum-stat-val">{steps !== null ? Math.round(steps).toLocaleString("en-GB") : "—"}</span>
          <span className="momentum-stat-lbl">steps</span>
        </div>
        <div className="momentum-stat">
          <span className="momentum-stat-val">{calories !== null ? Math.round(calories) : "—"}</span>
          <span className="momentum-stat-lbl">kcal</span>
        </div>
        <div className="momentum-stat">
          <span className="momentum-stat-val">{proteinG !== null ? `${Math.round(proteinG)}g` : "—"}</span>
          <span className="momentum-stat-lbl">protein</span>
        </div>
        <div className="momentum-stat">
          <span className="momentum-stat-val">{waterMl !== null ? `${Math.round(waterMl)}ml` : "—"}</span>
          <span className="momentum-stat-lbl">water</span>
        </div>
        <div className="momentum-stat">
          <span className="momentum-stat-val">
            {pursuitsToday}/{pursuitsWeek}
          </span>
          <span className="momentum-stat-lbl">today/wk</span>
        </div>
      </div>

      {recentPursuits.length > 0 && (
        <div className="momentum-recent">
          {recentPursuits.map((p, idx) => {
            const label = String(p.pursuit ?? p.name ?? p.title ?? "Pursuit");
            const dur = typeof p.duration_min === "number" ? `${p.duration_min}m` : "";
            return (
              <div key={String(p.id ?? `${label}-${idx}`)} className="momentum-recent-row">
                <span className="momentum-recent-name">{label}</span>
                {dur && <span className="momentum-recent-dur">{dur}</span>}
              </div>
            );
          })}
        </div>
      )}

      <div className="momentum-forms">
        <div className="momentum-form-row">
          <input
            className="momentum-input"
            placeholder="Log pursuit (20m)…"
            value={pursuitInput}
            onChange={(e) => setPursuitInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handlePursuit();
            }}
          />
          <button
            type="button"
            className="task-add-btn"
            disabled={saving === "pursuit" || !pursuitInput.trim()}
            onClick={handlePursuit}
            title="Log 20m pursuit"
            aria-label="Log 20 minute pursuit"
          >
            +
          </button>
        </div>
        <div className="momentum-form-row">
          <input
            className="momentum-input"
            placeholder="Quick food log…"
            value={foodInput}
            onChange={(e) => setFoodInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleFood();
            }}
          />
          <button
            type="button"
            className="momentum-pill-btn momentum-inline-water"
            disabled={saving === "water"}
            onClick={handleWater}
            title="Log 250ml water"
          >
            {saving === "water" ? "…" : "+250ml"}
          </button>
          <button
            type="button"
            className="task-add-btn"
            disabled={saving === "food" || !foodInput.trim()}
            onClick={handleFood}
            title="Log food"
            aria-label="Log food"
          >
            +
          </button>
        </div>
      </div>

      {feedback && (
        <div className={feedback.kind === "err" ? "feed-error" : "momentum-feedback-ok"}>{feedback.text}</div>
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
          disabled={saving === "water"}
          onClick={handleWater}
          title="Log 250ml water"
        >
          {saving === "water" ? "…" : "+250ml"}
        </button>
      </div>
      {content}
    </div>
  );
}
