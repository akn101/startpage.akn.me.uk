"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useAuth } from "@/context/AuthContext";
import { useTimeTracker } from "@/context/TimeTrackerContext";

interface Reminder {
  uid: string;
  href: string;
  etag: string | null;
  calendarUrl: string;
  summary: string;
  due: string | null;
  priority: number;
  completed: boolean;
  notes: string | null;
}

type Status = "ok" | "unconfigured" | "error";
type PriorityChoice = "high" | "med" | "low";

const PRIORITY_VALUE: Record<PriorityChoice, number> = {
  high: 1,
  med: 5,
  low: 9,
};

function priorityBadge(p: number): { label: string; cls: string } | null {
  if (p >= 1 && p <= 3) return { label: "High", cls: "prio-high" };
  if (p >= 4 && p <= 6) return { label: "Med", cls: "prio-med" };
  if (p >= 7 && p <= 9) return { label: "Low", cls: "prio-low" };
  return null;
}

const REFRESH_MS = 5 * 60 * 1000;

function formatDue(due: string | null): string {
  if (!due) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(due)) {
    const d = new Date(`${due}T00:00:00Z`);
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  }
  const d = new Date(due);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function isOverdue(due: string | null): boolean {
  if (!due) return false;
  const target = /^\d{4}-\d{2}-\d{2}$/.test(due) ? new Date(`${due}T23:59:59Z`) : new Date(due);
  return target.getTime() < Date.now();
}

export default function RemindersWidget() {
  const { authenticated } = useAuth();
  const { start } = useTimeTracker();
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [status, setStatus] = useState<Status>("ok");
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [newSummary, setNewSummary] = useState("");
  const [newDue, setNewDue] = useState("");
  const [newPriority, setNewPriority] = useState<PriorityChoice>("med");
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    if (!authenticated) return;
    fetch("/api/integrations/reminders", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { reminders?: Reminder[]; status?: Status }) => {
        setReminders(d.reminders ?? []);
        setStatus(d.status ?? "ok");
        setLoading(false);
      })
      .catch(() => {
        setStatus("error");
        setLoading(false);
      });
  }, [authenticated]);

  useEffect(() => {
    if (!authenticated) {
      setReminders([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    load();
    const id = setInterval(load, REFRESH_MS);
    window.addEventListener("refreshData", load);
    window.addEventListener("refreshReminders", load);
    return () => {
      clearInterval(id);
      window.removeEventListener("refreshData", load);
      window.removeEventListener("refreshReminders", load);
    };
  }, [authenticated, load]);

  useEffect(() => {
    if (adding) inputRef.current?.focus();
  }, [adding]);

  const toggle = useCallback(async (item: Reminder) => {
    const nextCompleted = !item.completed;
    setErrorMsg(null);
    setReminders((prev) => prev.map((r) => (r.href === item.href ? { ...r, completed: nextCompleted } : r)));

    try {
      const res = await fetch("/api/integrations/reminders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ href: item.href, etag: item.etag, completed: nextCompleted }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Update failed" }));
        setErrorMsg(err.error ?? "Update failed");
        setReminders((prev) => prev.map((r) => (r.href === item.href ? item : r)));
        return;
      }
      const { reminder } = (await res.json()) as { reminder?: Reminder };
      if (reminder) {
        setReminders((prev) =>
          reminder.completed
            ? prev.filter((r) => r.href !== item.href)
            : prev.map((r) => (r.href === item.href ? reminder : r))
        );
      }
    } catch {
      setErrorMsg("Network error");
      setReminders((prev) => prev.map((r) => (r.href === item.href ? item : r)));
    }
  }, []);

  const addReminder = useCallback(async () => {
    const summary = newSummary.trim();
    if (!summary) {
      setAdding(false);
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/integrations/reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          summary,
          ...(newDue ? { due: newDue } : {}),
          priority: PRIORITY_VALUE[newPriority],
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Could not add reminder" }));
        setErrorMsg(err.error ?? "Could not add reminder");
        return;
      }
      const { reminder } = (await res.json()) as { reminder?: Reminder };
      if (reminder) setReminders((prev) => [reminder, ...prev]);
      setNewSummary("");
      setNewDue("");
      setNewPriority("med");
      setAdding(false);
    } catch {
      setErrorMsg("Network error");
    } finally {
      setSaving(false);
    }
  }, [newSummary, newDue, newPriority]);

  if (!authenticated) return null;

  return (
    <div className="feed-widget glass-sm reminders-widget">
      <div className="feed-widget-header">
        <span>Reminders</span>
        {reminders.length > 0 && <span className="header-count-pill">{reminders.length}</span>}
        <button
          type="button"
          className="feed-header-btn"
          onClick={() => setAdding((v) => !v)}
          title={adding ? "Cancel" : "Add reminder"}
          aria-label={adding ? "Cancel adding reminder" : "Add reminder"}
        >
          {adding ? "×" : "+"}
        </button>
      </div>

      {adding && (
        <div className="reminder-composer">
          <input
            ref={inputRef}
            className="todo-add-input"
            placeholder="New reminder…"
            disabled={saving}
            value={newSummary}
            onChange={(e) => setNewSummary(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") addReminder();
              if (e.key === "Escape") {
                setAdding(false);
                setNewSummary("");
              }
            }}
          />
          <div className="reminder-composer-meta">
            <input
              type="date"
              className="reminder-date-input"
              aria-label="Due date"
              disabled={saving}
              value={newDue}
              onChange={(e) => setNewDue(e.target.value)}
            />
            <div className="reminder-prio-group" role="group" aria-label="Priority">
              {(["high", "med", "low"] as PriorityChoice[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`reminder-prio-pill prio-${p}${newPriority === p ? " active" : ""}`}
                  onClick={() => setNewPriority(p)}
                >
                  {p === "high" ? "High" : p === "med" ? "Med" : "Low"}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="task-add-btn"
              disabled={saving || !newSummary.trim()}
              onClick={addReminder}
            >
              {saving ? "…" : "Add"}
            </button>
          </div>
        </div>
      )}

      <div className="feed-scroll reminders-list">
        {errorMsg && <div className="feed-error">{errorMsg}</div>}
        {loading && <div className="feed-empty">Loading…</div>}
        {!loading && status === "unconfigured" && (
          <div className="feed-empty">Set CALDAV_URL, CALDAV_USERNAME and CALDAV_PASSWORD in Vercel</div>
        )}
        {!loading && status === "error" && !errorMsg && <div className="feed-error">Couldn&apos;t load reminders</div>}
        {!loading && status === "ok" && reminders.length === 0 && !adding && (
          <div className="feed-empty">No open reminders</div>
        )}

        {reminders.map((r) => {
          const badge = priorityBadge(r.priority);
          const overdue = isOverdue(r.due);
          return (
            <div
              key={r.href || r.uid}
              className={`todo-item reminder-item${r.completed ? " done" : ""}${overdue ? " is-overdue" : ""}`}
            >
              <button
                type="button"
                className="todo-check reminder-check-btn"
                aria-label={r.completed ? `Mark "${r.summary}" incomplete` : `Complete "${r.summary}"`}
                aria-pressed={r.completed}
                onClick={() => toggle(r)}
              >
                {r.completed ? "✓" : ""}
              </button>
              <span className="reminder-summary" onClick={() => toggle(r)}>{r.summary}</span>
              {badge && badge.label !== "Med" && (
                <span className={`reminder-badge ${badge.cls}`}>{badge.label}</span>
              )}
              {r.due && (
                <span className={`task-deadline${overdue ? " overdue" : ""}`}>{formatDue(r.due)}</span>
              )}
              <button
                type="button"
                className="reminder-focus-btn"
                title={`Start focus timer for "${r.summary}"`}
                aria-label={`Focus on ${r.summary}`}
                onClick={(e) => { e.stopPropagation(); start(r.summary); }}
              >
                ▶
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
