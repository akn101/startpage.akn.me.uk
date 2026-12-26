"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import {
  eventKey,
  formatEventTimeRange,
  groupCalendarEvents,
  safeJoinHref,
  type CalEvent,
} from "@/lib/calendar-widget";

const REFRESH_MS = 15 * 60 * 1000;

type Status = "ok" | "error" | "unconfigured" | "signed_out";

interface CalendarResponse {
  events?: CalEvent[];
  status?: "ok" | "error" | "unconfigured";
}

export default function CalendarWidget() {
  const { authenticated } = useAuth();
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<Status>("signed_out");
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const eventsCountRef = useRef(0);
  eventsCountRef.current = events.length;

  // Refetch on a timer and on the global refreshData event — this widget lives
  // on a screen that stays open for weeks, so a one-shot fetch goes stale.
  useEffect(() => {
    if (!authenticated) {
      abortRef.current?.abort();
      abortRef.current = null;
      loadSeqRef.current += 1;
      eventsCountRef.current = 0;
      setEvents([]);
      setStatus("signed_out");
      setRefreshError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    const load = async () => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++loadSeqRef.current;

      try {
        const res = await fetch("/api/integrations/calendar", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (cancelled || seq !== loadSeqRef.current) return;

        if (res.status === 401) {
          eventsCountRef.current = 0;
          setEvents([]);
          setStatus("signed_out");
          setRefreshError(null);
          setLoading(false);
          return;
        }

        if (!res.ok) {
          setRefreshError("Couldn't refresh calendar");
          if (eventsCountRef.current === 0) setStatus("error");
          setLoading(false);
          return;
        }

        const payload = (await res.json().catch(() => null)) as CalendarResponse | null;
        if (cancelled || seq !== loadSeqRef.current) return;

        if (!payload || typeof payload !== "object") {
          setRefreshError("Couldn't refresh calendar");
          if (eventsCountRef.current === 0) setStatus("error");
          setLoading(false);
          return;
        }

        if (payload.status === "error") {
          setRefreshError("Couldn't reach calendar");
          if (eventsCountRef.current === 0) setStatus("error");
          setLoading(false);
          return;
        }

        const nextEvents = Array.isArray(payload.events) ? payload.events : [];
        eventsCountRef.current = nextEvents.length;
        setEvents(nextEvents);
        setStatus(payload.status === "unconfigured" ? "unconfigured" : "ok");
        setRefreshError(null);
        setLoading(false);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (cancelled || seq !== loadSeqRef.current) return;
        setRefreshError("Couldn't reach calendar");
        if (eventsCountRef.current === 0) setStatus("error");
        setLoading(false);
      }
    };

    void load();
    const id = setInterval(() => {
      void load();
    }, REFRESH_MS);
    const onRefresh = () => {
      void load();
    };
    window.addEventListener("refreshData", onRefresh);
    return () => {
      cancelled = true;
      abortRef.current?.abort();
      abortRef.current = null;
      clearInterval(id);
      window.removeEventListener("refreshData", onRefresh);
    };
  }, [authenticated]);

  const grouped = groupCalendarEvents(events);

  return (
    <div className="feed-widget glass-sm cal-widget">
      <div className="feed-widget-header">
        <span>Calendar</span>
        {authenticated && events.length > 0 && (
          <span className="header-count-pill">{events.length}</span>
        )}
      </div>

      <div className="feed-scroll cal-list">
        {loading && <div className="feed-empty">Loading…</div>}
        {!loading && status === "signed_out" && (
          <div className="feed-empty">Sign in to view calendar</div>
        )}
        {!loading && status === "error" && events.length === 0 && (
          <div className="feed-error">{refreshError ?? "Couldn't load calendar"}</div>
        )}
        {!loading && refreshError && events.length > 0 && (
          <div className="feed-error">{refreshError}</div>
        )}

        {!loading && status !== "error" && status !== "signed_out" && events.length === 0 && (
          <div className="feed-empty">
            {status === "unconfigured"
              ? "Set CALDAV_URL, CALDAV_USERNAME and CALDAV_PASSWORD in Vercel"
              : "Nothing in the next 7 days"}
          </div>
        )}

        {grouped.map((g) => (
          <div key={g.key} className="cal-group">
            <div className="cal-day-label">{g.label}</div>
            {g.items.map((ev) => {
              const joinHref = safeJoinHref(ev.joinUrl);
              const timeLabel = formatEventTimeRange(ev);
              return (
                <div key={eventKey(ev)} className="cal-event">
                  {timeLabel && <div className="cal-event-time">{timeLabel}</div>}
                  <div className="cal-event-title-row">
                    <span className="cal-event-title">{ev.summary}</span>
                    {joinHref && (
                      <a
                        href={joinHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="cal-join-btn"
                      >
                        Join
                      </a>
                    )}
                  </div>
                  {ev.location && <div className="cal-event-location">{ev.location}</div>}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
