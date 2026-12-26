"use client";

import { useEffect, useState } from "react";

interface CalEvent {
  uid: string;
  summary: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
  joinUrl?: string;
}

function formatEventTime(start: string, allDay: boolean): string {
  const d = new Date(start);
  if (allDay) {
    return d.toLocaleDateString("en-GB", { weekday: "short", month: "short", day: "numeric" });
  }
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);

  const isToday = d.toDateString() === today.toDateString();
  const isTomorrow = d.toDateString() === tomorrow.toDateString();

  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (isToday) return `Today ${time}`;
  if (isTomorrow) return `Tomorrow ${time}`;
  return d.toLocaleDateString("en-GB", { weekday: "short", month: "short", day: "numeric" }) + ` ${time}`;
}

function dayLabel(start: string): string {
  const d = new Date(start);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return "today";
  const diff = Math.round((d.getTime() - today.getTime()) / 86_400_000);
  if (diff === 1) return "tomorrow";
  return d.toLocaleDateString("en-GB", { weekday: "short" });
}

const REFRESH_MS = 15 * 60 * 1000;

type Status = "ok" | "error" | "unconfigured";

export default function CalendarWidget() {
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<Status>("ok");

  // Refetch on a timer and on the global refreshData event — this widget lives
  // on a screen that stays open for weeks, so a one-shot fetch goes stale.
  useEffect(() => {
    let cancelled = false;

    const load = () => {
      fetch("/api/integrations/calendar", { cache: "no-store" })
        .then((r) => r.json())
        .then(({ events: ev, status: s }) => {
          if (cancelled) return;
          setEvents(ev ?? []);
          setStatus((s as Status) ?? "ok");
          setLoading(false);
        })
        .catch(() => {
          if (cancelled) return;
          setStatus("error");
          setLoading(false);
        });
    };

    load();
    const id = setInterval(load, REFRESH_MS);
    window.addEventListener("refreshData", load);
    return () => {
      cancelled = true;
      clearInterval(id);
      window.removeEventListener("refreshData", load);
    };
  }, []);

  const error = status === "error";

  // Group by day label
  const grouped: { day: string; items: CalEvent[] }[] = [];
  for (const ev of events) {
    const day = dayLabel(ev.start);
    const last = grouped[grouped.length - 1];
    if (last?.day === day) {
      last.items.push(ev);
    } else {
      grouped.push({ day, items: [ev] });
    }
  }

  return (
    <div className="feed-widget glass-sm cal-widget">
      <div className="feed-widget-header">Calendar</div>

      <div className="feed-scroll cal-list">
        {loading && <div className="feed-empty">Loading…</div>}
        {error && <div className="feed-error">Couldn&apos;t load calendar</div>}

        {!loading && !error && events.length === 0 && (
          <div className="feed-empty">
            {status === "unconfigured"
              ? "Set CALDAV_URL, CALDAV_USERNAME and CALDAV_PASSWORD in Vercel"
              : "Nothing in the next 7 days"}
          </div>
        )}

        {grouped.map((g) => (
          <div key={g.day} className="cal-group">
            <div className="cal-day-label">{g.day}</div>
            {g.items.map((ev) => (
              <div key={ev.uid} className="cal-event">
                <div className="cal-event-time">{formatEventTime(ev.start, ev.allDay)}</div>
                <div className="cal-event-title-row">
                  <span className="cal-event-title">{ev.summary}</span>
                  {ev.joinUrl && (
                    <a href={ev.joinUrl} target="_blank" rel="noopener noreferrer" className="cal-join-btn">Join</a>
                  )}
                </div>
                {ev.location && <div className="cal-event-location">{ev.location}</div>}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
