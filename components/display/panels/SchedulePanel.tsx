"use client";

import { useState, useEffect } from "react";

interface CalEvent {
  uid: string;
  summary: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
}

interface Reminder {
  uid?: string;
  id?: string;
  summary: string;
  due?: string | null;
  completed?: boolean;
}

interface Todo {
  id: string;
  text: string;
  done: boolean;
}

function fmtDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const todayKey = now.toDateString();
  const tmrw = new Date(now);
  tmrw.setDate(tmrw.getDate() + 1);
  if (d.toDateString() === todayKey) return "Today";
  if (d.toDateString() === tmrw.toDateString()) return "Tmrw";
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric" });
}

function fmtClock(iso: string, allDay: boolean): string {
  if (allDay) return "All day";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

function isOverdue(iso?: string | null): boolean {
  if (!iso) return false;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && ms < Date.now();
}

export default function SchedulePanel() {
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [calState, setCalState] = useState<"ok" | "auth" | "err">("ok");
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [remState, setRemState] = useState<"ok" | "auth" | "err">("ok");
  const [updated, setUpdated] = useState(() => new Date());

  useEffect(() => {
    const load = async () => {
      const [cRes, rRes, tRes] = await Promise.allSettled([
        fetch("/api/integrations/calendar", { cache: "no-store" }),
        fetch("/api/integrations/reminders", { cache: "no-store" }),
        fetch("/api/data/todos", { cache: "no-store" }),
      ]);

      if (cRes.status === "fulfilled") {
        if (cRes.value.status === 401 || cRes.value.status === 423) {
          setCalState("auth");
          setEvents([]);
        } else if (!cRes.value.ok) {
          setCalState("err");
        } else {
          const data = await cRes.value.json().catch(() => null);
          setEvents(Array.isArray(data?.events) ? data.events.slice(0, 8) : []);
          setCalState("ok");
        }
      } else {
        setCalState("err");
      }

      if (rRes.status === "fulfilled") {
        if (rRes.value.status === 401 || rRes.value.status === 423) {
          setRemState("auth");
          setReminders([]);
        } else if (!rRes.value.ok) {
          setRemState("err");
        } else {
          const data = await rRes.value.json().catch(() => null);
          const list = Array.isArray(data?.reminders) ? (data.reminders as Reminder[]) : [];
          setReminders(list.filter((r) => !r.completed).slice(0, 6));
          setRemState("ok");
        }
      } else {
        setRemState("err");
      }

      if (tRes.status === "fulfilled" && tRes.value.ok) {
        const data = await tRes.value.json().catch(() => null);
        const list = Array.isArray(data) ? data : (data?.todos ?? []);
        setTodos((list as Todo[]).filter((t) => !t.done).slice(0, 6));
      }

      setUpdated(new Date());
    };

    load();
    const id = setInterval(load, 5 * 60 * 1000);
    return () => clearInterval(id);
  }, []);

  const updStr = updated.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

  return (
    <>
      <header className="eink-header">
        <span className="eink-header-title">Schedule &amp; Reminders</span>
        <span className="eink-header-meta">Updated {updStr}</span>
      </header>

      <div className="eink-split">
        <section className="eink-col">
          <div className="eink-section-head">
            <span>Agenda</span>
            {events.length > 0 && <span className="eink-section-count">{events.length}</span>}
          </div>

          {calState === "auth" ? (
            <div className="eink-state">Sign in at /access to load calendar.</div>
          ) : calState === "err" ? (
            <div className="eink-state">Calendar unavailable.</div>
          ) : events.length === 0 ? (
            <div className="eink-state">Clear schedule ahead.</div>
          ) : (
            <div className="eink-list">
              {events.map((ev) => (
                <div key={`${ev.uid}-${ev.start}`} className="eink-row">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="eink-row-main">{ev.summary}</div>
                    {ev.location && <div className="eink-row-sub">{ev.location}</div>}
                  </div>
                  <span className="eink-row-time">
                    {fmtDay(ev.start)} · {fmtClock(ev.start, ev.allDay)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="eink-col">
          <div className="eink-section-head">
            <span>Reminders &amp; Todos</span>
            <span className="eink-section-count">{reminders.length + todos.length}</span>
          </div>

          {remState === "auth" && todos.length === 0 ? (
            <div className="eink-state">Sign in at /access to view reminders.</div>
          ) : remState === "err" && todos.length === 0 ? (
            <div className="eink-state">Reminders unavailable.</div>
          ) : reminders.length === 0 && todos.length === 0 ? (
            <div className="eink-state">All caught up.</div>
          ) : (
            <div className="eink-list">
              {reminders.map((r, i) => {
                const over = isOverdue(r.due);
                return (
                  <div key={r.uid || r.id || `rem-${i}`} className="eink-row">
                    <span className="eink-row-main">□ {r.summary}</span>
                    {over ? (
                      <span className="eink-badge eink-badge--solid">Overdue</span>
                    ) : r.due ? (
                      <span className="eink-row-time">{fmtDay(r.due)}</span>
                    ) : null}
                  </div>
                );
              })}
              {todos.map((t) => (
                <div key={t.id} className="eink-row">
                  <span className="eink-row-main">· {t.text}</span>
                  <span className="eink-badge">Todo</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
