"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useAuth } from "@/context/AuthContext";
import { eventKey, type CalEvent } from "@/lib/calendar-widget";
import {
  fetchPanelJson,
  filterOpenReminders,
  filterOpenTodos,
  formatDisplayEventWhen,
  formatUpdatedAt,
  isDisplayAbortError,
  parseDisplayEvents,
  type DisplayTodo,
} from "@/lib/display-panels";
import {
  formatReminderDue,
  isReminderOverdue,
  reminderKey,
  type Reminder,
} from "@/lib/reminders-widget";

export default function SchedulePanel() {
  const { authenticated } = useAuth();
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [calState, setCalState] = useState<"loading" | "ok" | "auth" | "err">("auth");
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [todos, setTodos] = useState<DisplayTodo[]>([]);
  const [remState, setRemState] = useState<"loading" | "ok" | "auth" | "err">("auth");
  const [todoErr, setTodoErr] = useState(false);
  const [updated, setUpdated] = useState<Date | null>(null);

  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    if (!authenticated) {
      setCalState("auth");
      setEvents([]);
      setRemState("auth");
      setReminders([]);
    } else {
      setCalState((prev) => (prev === "auth" ? "loading" : prev));
      setRemState((prev) => (prev === "auth" ? "loading" : prev));
    }

    const [cRes, rRes, tRes] = await Promise.allSettled([
      authenticated
        ? fetchPanelJson("/api/integrations/calendar", { signal: controller.signal })
        : Promise.resolve(null),
      authenticated
        ? fetchPanelJson("/api/integrations/reminders", { signal: controller.signal })
        : Promise.resolve(null),
      fetchPanelJson("/api/data/todos", { signal: controller.signal }),
    ]);

    if (!mountedRef.current || seq !== seqRef.current || controller.signal.aborted) return;

    if (authenticated) {
      if (cRes.status === "fulfilled" && cRes.value) {
        if (cRes.value.kind === "auth") {
          setCalState("auth");
          setEvents([]);
        } else if (cRes.value.kind === "error") {
          setCalState("err");
        } else {
          setEvents(parseDisplayEvents(cRes.value.data, 8));
          setCalState("ok");
        }
      } else if (cRes.status === "rejected" && !isDisplayAbortError(cRes.reason)) {
        setCalState("err");
      }

      if (rRes.status === "fulfilled" && rRes.value) {
        if (rRes.value.kind === "auth") {
          setRemState("auth");
          setReminders([]);
        } else if (rRes.value.kind === "error") {
          setRemState("err");
        } else {
          setReminders(filterOpenReminders(rRes.value.data, 6));
          setRemState("ok");
        }
      } else if (rRes.status === "rejected" && !isDisplayAbortError(rRes.reason)) {
        setRemState("err");
      }
    }

    if (tRes.status === "fulfilled") {
      if (tRes.value.kind === "ok") {
        setTodos(filterOpenTodos(tRes.value.data, 6));
        setTodoErr(false);
      } else {
        setTodoErr(true);
      }
    } else if (!isDisplayAbortError(tRes.reason)) {
      setTodoErr(true);
    }

    setUpdated(new Date());
  }, [authenticated]);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    const id = setInterval(() => void load(), 5 * 60 * 1000);
    const onRefresh = () => void load();
    window.addEventListener("refreshData", onRefresh);
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      clearInterval(id);
      window.removeEventListener("refreshData", onRefresh);
    };
  }, [load]);

  const updStr = formatUpdatedAt(updated);
  const now = new Date();
  const hasItems = reminders.length > 0 || todos.length > 0;
  const remStale = remState === "err" && reminders.length > 0;

  return (
    <>
      <header className="eink-header">
        <span className="eink-header-title">Schedule &amp; Reminders</span>
        <span className="eink-header-meta">Updated {updStr}</span>
      </header>

      <div className="eink-split">
        <section className="eink-col">
          <div className="eink-section-head">
            <span>
              Agenda
              {calState === "err" && events.length > 0 ? <span className="eink-stale-note"> · Stale</span> : null}
            </span>
            {events.length > 0 && <span className="eink-section-count">{events.length}</span>}
          </div>

          {calState === "auth" ? (
            <div className="eink-state">Sign in at /access to load calendar.</div>
          ) : calState === "loading" && events.length === 0 ? (
            <div className="eink-state">Loading calendar…</div>
          ) : calState === "err" && events.length === 0 ? (
            <div className="eink-state-row">
              <span className="eink-state">Calendar unavailable.</span>
              <button type="button" className="eink-retry-btn" onClick={() => void load()}>
                Retry
              </button>
            </div>
          ) : events.length === 0 ? (
            <div className="eink-state">Clear schedule ahead.</div>
          ) : (
            <div className="eink-list">
              {events.map((ev) => {
                const when = formatDisplayEventWhen(ev, now);
                return (
                  <div key={eventKey(ev)} className="eink-row">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="eink-row-main">{ev.summary}</div>
                      {ev.location && <div className="eink-row-sub">{ev.location}</div>}
                    </div>
                    {when && <span className="eink-row-time">{when}</span>}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="eink-col">
          <div className="eink-section-head">
            <span>
              Reminders &amp; Todos
              {remStale || (todoErr && todos.length > 0) ? (
                <span className="eink-stale-note"> · Stale</span>
              ) : null}
            </span>
            <span className="eink-section-count">{reminders.length + todos.length}</span>
          </div>

          {remState === "auth" && !hasItems && !todoErr ? (
            <div className="eink-state">Sign in at /access to view reminders.</div>
          ) : remState === "loading" && !hasItems ? (
            <div className="eink-state">Loading reminders…</div>
          ) : remState === "err" && !hasItems ? (
            <div className="eink-state-row">
              <span className="eink-state">Reminders unavailable.</span>
              <button type="button" className="eink-retry-btn" onClick={() => void load()}>
                Retry
              </button>
            </div>
          ) : todoErr && !hasItems ? (
            <div className="eink-state-row">
              <span className="eink-state">Todos unavailable.</span>
              <button type="button" className="eink-retry-btn" onClick={() => void load()}>
                Retry
              </button>
            </div>
          ) : !hasItems ? (
            <div className="eink-state">All caught up.</div>
          ) : (
            <div className="eink-list">
              {reminders.map((r) => {
                const over = isReminderOverdue(r.due, now);
                const dueLabel = formatReminderDue(r.due, now);
                return (
                  <div key={reminderKey(r)} className="eink-row">
                    <span className="eink-row-main">□ {r.summary}</span>
                    {over ? (
                      <span className="eink-badge eink-badge--solid">Overdue</span>
                    ) : dueLabel ? (
                      <span className="eink-row-time">{dueLabel}</span>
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
