"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { useAuth } from "@/context/AuthContext";
import {
  MAX_ALARM_LABEL,
  alarmFiredKey,
  formatAlarmCountdown,
  getNextAlarm,
  normalizeAlarmError,
  normalizeAlarmTime,
  parseAlarmEntries,
  parseAlarmEntry,
  pruneFiredKeys,
  upsertAlarm,
  validateAlarmLabel,
  type AlarmEntry,
} from "@/lib/alarms";

// Shared AudioContext — created on first user gesture so browsers allow it
let _ctx: AudioContext | null = null;
function getAudioCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!_ctx) {
    try {
      _ctx = new (window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    } catch { return null; }
  }
  return _ctx;
}

function playBell(ctx: AudioContext, freq: number, startTime: number, vol = 0.28) {
  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  const gain = ctx.createGain();
  const gain2 = ctx.createGain();

  osc1.type = "sine";
  osc1.frequency.value = freq;
  osc2.type = "triangle";
  osc2.frequency.value = freq * 2;

  gain2.gain.value = 0.12;
  osc1.connect(gain);
  osc2.connect(gain2);
  gain2.connect(gain);
  gain.connect(ctx.destination);

  gain.gain.setValueAtTime(0, startTime);
  gain.gain.linearRampToValueAtTime(vol, startTime + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.001, startTime + 1.6);

  osc1.start(startTime);
  osc2.start(startTime);
  osc1.stop(startTime + 1.7);
  osc2.stop(startTime + 1.7);
}

function playAlarmSound() {
  const ctx = getAudioCtx();
  if (!ctx) return;
  if (ctx.state === "suspended") ctx.resume().catch(() => {});

  const seq = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5];
  const gaps = [0, 0.35, 0.70, 1.05, 1.55, 1.90];
  seq.forEach((freq, i) => playBell(ctx, freq, ctx.currentTime + gaps[i]));
}

function currentHm(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export default function Alarm() {
  const [alarms, setAlarms] = useState<AlarmEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newTime, setNewTime] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());
  const [ringing, setRinging] = useState<string | null>(null);
  const [nowHm, setNowHm] = useState(() => currentHm(new Date()));

  const firedRef = useRef<Set<string>>(new Set());
  const loadSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const savingRef = useRef(false);
  const pendingRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const { authenticated } = useAuth();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const clearPrivateState = useCallback(() => {
    abortRef.current?.abort();
    loadSeqRef.current += 1;
    firedRef.current.clear();
    pendingRef.current.clear();
    setPendingIds(new Set());
    setAlarms([]);
    setRinging(null);
    setShowAdd(false);
    setNewTime("");
    setNewLabel("");
    setLoading(false);
  }, []);

  const load = useCallback(async () => {
    if (!authenticated) {
      clearPrivateState();
      setError(null);
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const res = await fetch("/api/data/alarms", {
        cache: "no-store",
        signal: controller.signal,
      });
      const body = await res.json().catch(() => null);
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      if (res.status === 401 || res.status === 423) {
        clearPrivateState();
        setError(normalizeAlarmError(res.status, body, "load"));
        return;
      }
      if (!res.ok) {
        setError(normalizeAlarmError(res.status, body, "load"));
        return;
      }
      if (!body || !Array.isArray((body as { alarms?: unknown }).alarms)) {
        setError("Invalid alarms response");
        return;
      }
      setAlarms(parseAlarmEntries((body as { alarms: unknown }).alarms));
      setError(null);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setError("Could not reach alarms API");
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) setLoading(false);
    }
  }, [authenticated, clearPrivateState]);

  useEffect(() => {
    load();
    const onRefresh = () => { load(); };
    window.addEventListener("refreshData", onRefresh);
    return () => {
      window.removeEventListener("refreshData", onRefresh);
      abortRef.current?.abort();
    };
  }, [load]);

  // Prime AudioContext on first user gesture
  useEffect(() => {
    const prime = () => {
      const ctx = getAudioCtx();
      if (ctx?.state === "suspended") ctx.resume().catch(() => {});
    };
    document.addEventListener("click", prime, { once: true });
    document.addEventListener("touchstart", prime, { once: true });
    return () => {
      document.removeEventListener("click", prime);
      document.removeEventListener("touchstart", prime);
    };
  }, []);

  const addAlarmDirect = useCallback(async (rawTime: string, rawLabel = ""): Promise<boolean> => {
    if (!authenticated || savingRef.current) return false;
    const time = normalizeAlarmTime(rawTime);
    if (!time) {
      setError("Use a valid HH:MM time (00:00–23:59)");
      return false;
    }
    const labelCheck = validateAlarmLabel(rawLabel);
    if (!labelCheck.ok) {
      setError(labelCheck.error);
      return false;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const res = await fetch("/api/data/alarms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ time, label: labelCheck.label }),
      });
      const body = await res.json().catch(() => null);
      if (!mountedRef.current) return false;
      if (res.status === 401 || res.status === 423) {
        clearPrivateState();
        setError(normalizeAlarmError(res.status, body, "save"));
        return false;
      }
      if (!res.ok) {
        setError(normalizeAlarmError(res.status, body, "save"));
        return false;
      }
      const created = parseAlarmEntry((body as { alarm?: unknown } | null)?.alarm);
      if (!created) {
        await load();
      } else {
        setAlarms((prev) => upsertAlarm(prev, created));
      }
      setError(null);
      try {
        if ("Notification" in window && Notification.permission === "default") {
          Notification.requestPermission().catch(() => {});
        }
      } catch { /* ignore notification permission errors */ }
      return true;
    } catch {
      if (mountedRef.current) setError("Could not save alarm");
      return false;
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  }, [authenticated, clearPrivateState, load]);

  // Listen for /alarm command from CommandPalette
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ time?: string; label?: string }>).detail;
      if (!detail || typeof detail.time !== "string") return;
      void addAlarmDirect(detail.time, typeof detail.label === "string" ? detail.label : "");
    };
    window.addEventListener("addAlarm", handler);
    return () => window.removeEventListener("addAlarm", handler);
  }, [addAlarmDirect]);

  // Check alarms every second and roll over the displayed minute for next-alarm countdown
  useEffect(() => {
    if (!authenticated) return;
    const tick = () => {
      const now = new Date();
      const hm = currentHm(now);
      const sec = now.getSeconds();
      setNowHm((prev) => (prev === hm ? prev : hm));

      alarms.forEach((a) => {
        if (!a.enabled) return;
        const key = alarmFiredKey(a.id, hm);
        if (a.time === hm && sec <= 2 && !firedRef.current.has(key)) {
          firedRef.current.add(key);
          playAlarmSound();
          setRinging(a.label || a.time);
          try {
            if ("Notification" in window && Notification.permission === "granted") {
              new Notification(`Alarm: ${a.label || a.time}`, { silent: true });
            }
          } catch { /* some browsers disallow Notification constructor */ }
        }
      });

      if (sec === 30) {
        pruneFiredKeys(firedRef.current, hm);
      }
    };
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [alarms, authenticated]);

  const setPending = (id: string, active: boolean) => {
    if (active) pendingRef.current.add(id);
    else pendingRef.current.delete(id);
    setPendingIds(new Set(pendingRef.current));
  };

  const addAlarm = async () => {
    if (!newTime || savingRef.current) return;
    const ok = await addAlarmDirect(newTime, newLabel);
    if (ok && mountedRef.current) {
      setNewTime("");
      setNewLabel("");
      setShowAdd(false);
    }
  };

  const toggle = async (id: string) => {
    if (!authenticated || pendingRef.current.has(id)) return;
    const alarm = alarms.find((a) => a.id === id);
    if (!alarm) return;
    const prevEnabled = alarm.enabled;
    const nextEnabled = !prevEnabled;
    setPending(id, true);
    setAlarms((prev) => prev.map((a) => (a.id === id ? { ...a, enabled: nextEnabled } : a)));
    try {
      const res = await fetch("/api/data/alarms", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, enabled: nextEnabled }),
      });
      const body = await res.json().catch(() => null);
      if (!mountedRef.current) return;
      if (res.status === 401 || res.status === 423) {
        clearPrivateState();
        setError(normalizeAlarmError(res.status, body, "update"));
        return;
      }
      if (res.status === 404) {
        setError(normalizeAlarmError(res.status, body, "update"));
        await load();
        return;
      }
      if (!res.ok) {
        setAlarms((prev) => prev.map((a) => (a.id === id ? { ...a, enabled: prevEnabled } : a)));
        setError(normalizeAlarmError(res.status, body, "update"));
        return;
      }
      setError(null);
    } catch {
      if (!mountedRef.current) return;
      setAlarms((prev) => prev.map((a) => (a.id === id ? { ...a, enabled: prevEnabled } : a)));
      setError("Could not update alarm");
    } finally {
      if (mountedRef.current) setPending(id, false);
    }
  };

  const remove = async (id: string) => {
    if (!authenticated || pendingRef.current.has(id)) return;
    const removed = alarms.find((a) => a.id === id);
    if (!removed) return;
    setPending(id, true);
    setAlarms((prev) => prev.filter((a) => a.id !== id));
    try {
      const res = await fetch("/api/data/alarms", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      const body = await res.json().catch(() => null);
      if (!mountedRef.current) return;
      if (res.status === 401 || res.status === 423) {
        clearPrivateState();
        setError(normalizeAlarmError(res.status, body, "delete"));
        return;
      }
      if (res.status === 404) {
        setError(normalizeAlarmError(res.status, body, "delete"));
        await load();
        return;
      }
      if (!res.ok) {
        setAlarms((prev) => upsertAlarm(prev, removed));
        setError(normalizeAlarmError(res.status, body, "delete"));
        return;
      }
      setError(null);
    } catch {
      if (!mountedRef.current) return;
      setAlarms((prev) => upsertAlarm(prev, removed));
      setError("Could not delete alarm");
    } finally {
      if (mountedRef.current) setPending(id, false);
    }
  };

  const nowDate = new Date();
  const [hmH, hmM] = nowHm.split(":").map(Number);
  if (Number.isFinite(hmH) && Number.isFinite(hmM)) nowDate.setHours(hmH, hmM, 0, 0);
  const nextInfo = getNextAlarm(alarms, nowDate);
  const countdown = nextInfo ? formatAlarmCountdown(nextInfo.minutesUntil, nextInfo.tomorrow) : "";

  if (!authenticated) {
    return (
      <div className="alarm-widget glass-sm">
        <div className="alarm-header"><span>Alarms</span></div>
        <div className="alarm-empty">Log in to manage alarms</div>
      </div>
    );
  }

  return (
    <div className="alarm-widget glass-sm">
      <div className="alarm-header">
        <span>Alarms</span>
        <button
          type="button"
          className="alarm-add-btn"
          onClick={() => {
            setShowAdd((v) => !v);
            setError(null);
          }}
          aria-label={showAdd ? "Close alarm form" : "Add alarm"}
          aria-expanded={showAdd}
          disabled={saving}
        >
          {showAdd ? "−" : "+"}
        </button>
      </div>

      {ringing && (
        <button
          type="button"
          role="alert"
          className="alarm-ringing"
          onClick={() => setRinging(null)}
          aria-label={`Dismiss ringing alarm ${ringing}`}
        >
          Alarm: {ringing} — tap to dismiss
        </button>
      )}

      {showAdd && (
        <div
          className="alarm-form"
          onKeyDown={(e) => {
            if (e.key === "Escape" && !saving) {
              setShowAdd(false);
              setError(null);
            }
          }}
        >
          <label className="sr-only" htmlFor="alarm-time-input">Alarm time</label>
          <input
            id="alarm-time-input"
            type="time"
            className="alarm-time-input"
            value={newTime}
            disabled={saving}
            onChange={(e) => setNewTime(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void addAlarm()}
          />
          <input
            type="text"
            className="alarm-label-input"
            aria-label="Alarm label"
            placeholder="Label (optional)"
            maxLength={MAX_ALARM_LABEL}
            value={newLabel}
            disabled={saving}
            onChange={(e) => setNewLabel(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void addAlarm()}
          />
          <div className="alarm-form-actions">
            <button
              type="button"
              className="tracker-btn"
              onClick={() => void addAlarm()}
              disabled={saving || !newTime}
            >
              {saving ? "Saving…" : "Set"}
            </button>
            <button
              type="button"
              className="alarm-cancel-btn"
              onClick={() => { setShowAdd(false); setError(null); }}
              disabled={saving}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="alarm-status-row" role="status">
          <span className="alarm-status-warn" title={error}>{error}</span>
          <button
            type="button"
            className="alarm-retry-btn"
            onClick={() => void load()}
            disabled={loading}
          >
            {loading ? "…" : "Retry"}
          </button>
        </div>
      )}

      {loading && alarms.length === 0 && !showAdd && !error ? (
        <div className="alarm-empty">Loading alarms…</div>
      ) : alarms.length === 0 && !showAdd ? (
        <div className="alarm-empty">No alarms — tap + or use /alarm HH:MM</div>
      ) : (
        <div className="alarm-list">
          {alarms.map((a) => {
            const isPending = pendingIds.has(a.id);
            const desc = a.label ? `${a.time} (${a.label})` : a.time;
            return (
              <div
                key={a.id}
                className={`alarm-item${a.enabled ? "" : " disabled"}${isPending ? " is-pending" : ""}`}
              >
                <button
                  type="button"
                  className="alarm-toggle"
                  onClick={() => void toggle(a.id)}
                  aria-label={`${a.enabled ? "Disable" : "Enable"} alarm ${desc}`}
                  aria-pressed={a.enabled}
                  disabled={isPending}
                >
                  <span className={`alarm-dot${a.enabled ? " on" : ""}`} />
                </button>
                <span className="alarm-time">{a.time}</span>
                {a.label && <span className="alarm-item-label" title={a.label}>{a.label}</span>}
                <button
                  type="button"
                  className="alarm-remove"
                  onClick={() => void remove(a.id)}
                  aria-label={`Remove alarm ${desc}`}
                  disabled={isPending}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}

      {nextInfo && !showAdd && alarms.length > 0 && (
        <div className="alarm-next">
          <span>
            next · {nextInfo.alarm.time}{nextInfo.alarm.label ? ` · ${nextInfo.alarm.label}` : ""}
          </span>
          {countdown && <span className="alarm-next-in">{countdown}</span>}
        </div>
      )}
    </div>
  );
}
