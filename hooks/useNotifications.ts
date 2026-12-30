"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import {
  NotificationPayload,
  NOTIFICATIONS_TIMEOUT_MS,
  appendVisibleToasts,
  collectNewNotifications,
  parseNotificationsResponse,
} from "@/lib/notifications";

const TOAST_DURATION_MS = 5000;
const POLL_INTERVAL_MS = 8_000;

export function useNotifications(enabled = false) {
  const [toasts, setToasts] = useState<NotificationPayload[]>([]);
  const toastsRef = useRef<NotificationPayload[]>([]);
  const lastSeenRef = useRef<number>(Date.now());
  const seenIdsRef = useRef<Set<string>>(new Set());
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const clearAllTimers = useCallback(() => {
    timersRef.current.forEach((timer) => clearTimeout(timer));
    timersRef.current.clear();
  }, []);

  const clearToasts = useCallback(() => {
    clearAllTimers();
    if (toastsRef.current.length > 0) {
      toastsRef.current = [];
      setToasts([]);
    }
  }, [clearAllTimers]);

  const dismiss = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    const next = toastsRef.current.filter((t) => t.id !== id);
    if (next.length !== toastsRef.current.length) {
      toastsRef.current = next;
      setToasts(next);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      clearToasts();
      seenIdsRef.current.clear();
      lastSeenRef.current = Date.now();
      return;
    }

    let cancelled = false;
    let paused = false;
    let inFlight = false;
    let seq = 0;
    let controller: AbortController | null = null;
    let intervalId: ReturnType<typeof setInterval> | null = null;

    const stopPolling = () => {
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
    };

    const scheduleAutoDismiss = (id: string) => {
      const existing = timersRef.current.get(id);
      if (existing !== undefined) clearTimeout(existing);
      const timer = setTimeout(() => {
        timersRef.current.delete(id);
        const next = toastsRef.current.filter((t) => t.id !== id);
        if (next.length !== toastsRef.current.length) {
          toastsRef.current = next;
          setToasts(next);
        }
      }, TOAST_DURATION_MS);
      timersRef.current.set(id, timer);
    };

    async function poll() {
      if (cancelled || paused || inFlight) return;
      if (typeof document !== "undefined" && document.hidden) return;

      const reqSeq = ++seq;
      inFlight = true;
      const reqController = new AbortController();
      controller = reqController;
      const timeoutId = setTimeout(() => reqController.abort(), NOTIFICATIONS_TIMEOUT_MS);

      try {
        const res = await fetch(
          `/api/notifications/recent?since=${lastSeenRef.current}`,
          { cache: "no-store", signal: reqController.signal }
        );
        if (cancelled || reqSeq !== seq) return;
        if (res.status === 401 || res.status === 423) {
          paused = true;
          stopPolling();
          clearToasts();
          seenIdsRef.current.clear();
          return;
        }
        if (!res.ok) return;

        let raw: unknown;
        try {
          raw = await res.json();
        } catch {
          return;
        }
        if (cancelled || reqSeq !== seq) return;

        const items = parseNotificationsResponse(raw);
        if (items.length === 0) return;

        const { fresh, nextLastSeenMs } = collectNewNotifications(
          items,
          seenIdsRef.current,
          lastSeenRef.current
        );
        lastSeenRef.current = nextLastSeenMs;
        if (fresh.length === 0) return;

        const { next, evictedIds } = appendVisibleToasts(toastsRef.current, fresh);
        for (const evictedId of evictedIds) {
          const timer = timersRef.current.get(evictedId);
          if (timer !== undefined) {
            clearTimeout(timer);
            timersRef.current.delete(evictedId);
          }
        }
        toastsRef.current = next;
        setToasts(next);

        const visibleIds = new Set(next.map((t) => t.id));
        for (const item of fresh) {
          if (visibleIds.has(item.id)) {
            scheduleAutoDismiss(item.id);
          }
        }
      } catch {
        // silently retry next interval
      } finally {
        clearTimeout(timeoutId);
        if (controller === reqController) controller = null;
        inFlight = false;
      }
    }

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        void poll();
      }
    };

    const onRefreshData = () => {
      void poll();
    };

    void poll();
    intervalId = setInterval(() => {
      void poll();
    }, POLL_INTERVAL_MS);

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("refreshData", onRefreshData);
    }

    return () => {
      cancelled = true;
      seq += 1;
      stopPolling();
      controller?.abort();
      clearAllTimers();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("refreshData", onRefreshData);
      }
    };
  }, [enabled, clearAllTimers, clearToasts]);

  return { toasts, dismiss };
}
