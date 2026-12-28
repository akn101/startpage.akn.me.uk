"use client";

import {
  createContext, useCallback, useContext,
  useEffect, useRef, useState, ReactNode,
} from "react";
import { useAuth } from "@/context/AuthContext";
import {
  MAX_VISIBLE_SESSIONS,
  formatDuration,
  normalizeSessionError,
  parseTrackerSession,
  parseTrackerSessions,
  validateSessionLabel,
  type TrackerSession,
} from "@/lib/time-tracker";

export type { TrackerSession };

export interface ActiveTimer {
  id: string;
  label: string;
  startedAt: Date;
  elapsed: number;
}

interface PendingSessionSave {
  timerId: string;
  label: string;
  started_at: string;
  ended_at: string;
  duration_s: number;
}

interface TimeTrackerCtx {
  timers: ActiveTimer[];
  sessions: TrackerSession[];
  error: string | null;
  failedCount: number;
  saving: boolean;
  start: (label: string) => void;
  stop: (id: string) => Promise<void>;
  stopAll: () => Promise<void>;
  reload: () => Promise<void>;
  retryFailed: () => Promise<void>;
  running: boolean;
  label: string;
  elapsed: number;
}

const Ctx = createContext<TimeTrackerCtx | null>(null);

export function useTimeTracker() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useTimeTracker outside provider");
  return ctx;
}

export const fmtDuration = formatDuration;

export function TimeTrackerProvider({ children }: { children: ReactNode }) {
  const { authenticated } = useAuth();
  const [timers, setTimers] = useState<ActiveTimer[]>([]);
  const [sessions, setSessions] = useState<TrackerSession[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [failedSaves, setFailedSaves] = useState<PendingSessionSave[]>([]);
  const [savingCount, setSavingCount] = useState(0);

  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const timersRef = useRef<ActiveTimer[]>([]);
  const failedSavesRef = useRef<PendingSessionSave[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const prevAuthRef = useRef(authenticated);
  const retryingRef = useRef(false);

  useEffect(() => {
    timersRef.current = timers;
  }, [timers]);

  useEffect(() => {
    failedSavesRef.current = failedSaves;
  }, [failedSaves]);

  const reload = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++loadSeqRef.current;

    try {
      const res = await fetch("/api/data/sessions", {
        cache: "no-store",
        signal: controller.signal,
      });
      const body = await res.json().catch(() => null);
      if (!mountedRef.current || seq !== loadSeqRef.current) return;

      if (!res.ok) {
        if (res.status === 401 || res.status === 423) {
          setSessions([]);
        }
        setError(normalizeSessionError(res.status, body, "load"));
        return;
      }

      if (!body || typeof body !== "object" || !Array.isArray((body as { sessions?: unknown }).sessions)) {
        setError("Could not read timer sessions");
        return;
      }

      const parsed = parseTrackerSessions((body as { sessions: unknown }).sessions);
      setSessions(parsed.slice(0, MAX_VISIBLE_SESSIONS));
      if (failedSavesRef.current.length === 0) setError(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setError("Could not load timer sessions");
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, []);

  useEffect(() => {
    if (prevAuthRef.current && !authenticated) {
      setSessions([]);
      setFailedSaves([]);
      failedSavesRef.current = [];
      setError(null);
    }
    prevAuthRef.current = authenticated;
    void reload();
  }, [authenticated, reload]);

  useEffect(() => {
    if (timers.length === 0) {
      if (intervalRef.current) { clearInterval(intervalRef.current); intervalRef.current = null; }
      return;
    }
    if (!intervalRef.current) {
      intervalRef.current = setInterval(() => {
        const now = Date.now();
        setTimers((prev) =>
          prev.map((t) => ({ ...t, elapsed: Math.max(0, Math.floor((now - t.startedAt.getTime()) / 1000)) }))
        );
      }, 1000);
    }
  }, [timers.length]);

  const queueFailedSave = useCallback((entry: PendingSessionSave) => {
    setFailedSaves((prev) => {
      if (prev.some((p) => p.timerId === entry.timerId)) return prev;
      const next = [...prev, entry];
      failedSavesRef.current = next;
      return next;
    });
  }, []);

  const saveSession = useCallback(async (entry: PendingSessionSave) => {
    if (mountedRef.current) setSavingCount((n) => n + 1);
    try {
      const res = await fetch("/api/data/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: entry.label,
          started_at: entry.started_at,
          ended_at: entry.ended_at,
          duration_s: entry.duration_s,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!mountedRef.current) return;

      if (!res.ok) {
        if (res.status === 401 || res.status === 423) {
          setSessions([]);
        }
        queueFailedSave(entry);
        setError(normalizeSessionError(res.status, body, "save"));
        return;
      }

      const saved = parseTrackerSession((body as { session?: unknown } | null)?.session);
      if (saved) {
        setSessions((prev) => [saved, ...prev.filter((s) => s.id !== saved.id)].slice(0, MAX_VISIBLE_SESSIONS));
      } else {
        void reload();
      }
      if (failedSavesRef.current.length === 0) setError(null);
    } catch {
      if (!mountedRef.current) return;
      queueFailedSave(entry);
      setError("Could not save timer — retry when online");
    } finally {
      if (mountedRef.current) setSavingCount((n) => Math.max(0, n - 1));
    }
  }, [queueFailedSave, reload]);

  const toPendingSave = (timer: ActiveTimer, endedAt: Date): PendingSessionSave => ({
    timerId: timer.id,
    label: timer.label,
    started_at: timer.startedAt.toISOString(),
    ended_at: endedAt.toISOString(),
    duration_s: Math.max(0, Math.floor((endedAt.getTime() - timer.startedAt.getTime()) / 1000)),
  });

  const start = useCallback((rawLabel: string) => {
    const validated = validateSessionLabel(rawLabel);
    if (!validated.ok) return;
    const nextTimer: ActiveTimer = {
      id: crypto.randomUUID(),
      label: validated.label,
      startedAt: new Date(),
      elapsed: 0,
    };
    timersRef.current = [...timersRef.current, nextTimer];
    setTimers(timersRef.current);
  }, []);

  const stop = useCallback(async (id: string) => {
    const timer = timersRef.current.find((t) => t.id === id);
    if (!timer) return;
    const endedAt = new Date();
    timersRef.current = timersRef.current.filter((t) => t.id !== id);
    setTimers(timersRef.current);
    await saveSession(toPendingSave(timer, endedAt));
  }, [saveSession]);

  const stopAll = useCallback(async () => {
    const snapshot = timersRef.current;
    if (snapshot.length === 0) return;
    const endedAt = new Date();
    timersRef.current = [];
    setTimers([]);
    await Promise.all(snapshot.map((t) => saveSession(toPendingSave(t, endedAt))));
  }, [saveSession]);

  const retryFailed = useCallback(async () => {
    if (retryingRef.current) return;
    const snapshot = failedSavesRef.current;
    if (snapshot.length === 0) {
      await reload();
      return;
    }
    retryingRef.current = true;
    failedSavesRef.current = [];
    setFailedSaves([]);
    setError(null);
    try {
      await Promise.all(snapshot.map((entry) => saveSession(entry)));
    } finally {
      retryingRef.current = false;
    }
  }, [reload, saveSession]);

  const running = timers.length > 0;
  const label = timers.map((t) => t.label).join(", ");
  const elapsed = timers.length > 0 ? Math.max(...timers.map((t) => t.elapsed)) : 0;

  return (
    <Ctx.Provider
      value={{
        timers,
        sessions,
        error,
        failedCount: failedSaves.length,
        saving: savingCount > 0,
        start,
        stop,
        stopAll,
        reload,
        retryFailed,
        running,
        label,
        elapsed,
      }}
    >
      {children}
    </Ctx.Provider>
  );
}
