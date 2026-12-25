"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useAuth } from "@/context/AuthContext";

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
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [status, setStatus] = useState<Status>("ok");
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [newSummary, setNewSummary] = useState("");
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
        body: JSON.stringify({ summary }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Could not add reminder" }));
        setErrorMsg(err.error ?? "Could not add reminder");
        return;
      }
      const { reminder } = (await res.json()) as { reminder?: Reminder };
      if (reminder) setReminders((prev) => [reminder, ...prev]);
      setNewSummary("");
      setAdding(false);
    } catch {
      setErrorMsg("Network error");
    } finally {
      setSaving(false);
    }
  }, [newSummary]);

  if (!authenticated) return null;
  if (!loading && status === "unconfigured") return null;

  return (
    <div className="feed-widget glass-sm reminders-widget">
      <div className="feed-widget-header">
        <span>Reminders</span>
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
        <div className="todo-add-row">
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
        </div>
      )}

      {errorMsg && <div className="feed-error">{errorMsg}</div>}
      {loading && <div className="feed-empty">Loading…</div>}
      {!loading && status === "error" && !errorMsg && <div className="feed-error">Couldn&apos;t load reminders</div>}
      {!loading && status === "ok" && reminders.length === 0 && !adding && (
        <div className="feed-empty">No open reminders</div>
      )}

      <div className="reminders-list">
        {reminders.map((r) => (
          <div
            key={r.href || r.uid}
            className={`todo-item reminder-item${r.completed ? " done" : ""}`}
            onClick={() => toggle(r)}
            role="checkbox"
            aria-checked={r.completed}
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                toggle(r);
              }
            }}
          >
            <div className="todo-check">{r.completed ? "✓" : ""}</div>
            <span className="reminder-summary">{r.summary}</span>
            {r.due && (
              <span className={`task-deadline${isOverdue(r.due) ? " overdue" : ""}`}>{formatDue(r.due)}</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
