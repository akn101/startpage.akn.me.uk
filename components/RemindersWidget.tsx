"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useAuth } from "@/context/AuthContext";
import { useTimeTracker } from "@/context/TimeTrackerContext";
import {
  PRIORITY_VALUE,
  formatReminderDue,
  isReminderOverdue,
  normalizeReminderError,
  priorityBadge,
  reminderKey,
  sortReminders,
  upsertReminder,
  type PriorityChoice,
  type Reminder,
  type RemindersStatus,
} from "@/lib/reminders-widget";

const REFRESH_MS = 5 * 60 * 1000;

export default function RemindersWidget() {
  const { authenticated } = useAuth();
  const { start } = useTimeTracker();
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [status, setStatus] = useState<RemindersStatus>("ok");
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [newSummary, setNewSummary] = useState("");
  const [newDue, setNewDue] = useState("");
  const [newPriority, setNewPriority] = useState<PriorityChoice>("med");
  const [saving, setSaving] = useState(false);
  const [pendingKeys, setPendingKeys] = useState<Set<string>>(() => new Set());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);
  const savingRef = useRef(false);
  const pendingRef = useRef<Set<string>>(new Set());

  const load = useCallback(async () => {
    if (!authenticated) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++loadSeqRef.current;

    try {
      const res = await fetch("/api/integrations/reminders", {
        cache: "no-store",
        signal: controller.signal,
      });

      if (seq !== loadSeqRef.current) return;

      if (!res.ok) {
        const errPayload = await res.json().catch(() => null);
        if (seq !== loadSeqRef.current) return;
        setStatus("error");
        setErrorMsg(normalizeReminderError(res.status, errPayload, "Couldn't load reminders"));
        setLoading(false);
        return;
      }

      const d = (await res.json()) as {
        reminders?: unknown;
        status?: RemindersStatus;
      };
      if (seq !== loadSeqRef.current) return;

      const nextStatus: RemindersStatus = d?.status ?? "ok";
      if (nextStatus === "error") {
        setStatus("error");
        setErrorMsg("Couldn't load reminders");
        setLoading(false);
        return;
      }

      if (nextStatus === "unconfigured") {
        setReminders([]);
        setStatus("unconfigured");
        setErrorMsg(null);
        setLoading(false);
        return;
      }

      const items = Array.isArray(d?.reminders) ? (d.reminders as Reminder[]) : [];
      setReminders(sortReminders(items));
      setStatus("ok");
      setErrorMsg(null);
      setLoading(false);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq !== loadSeqRef.current) return;
      setStatus("error");
      setErrorMsg("Couldn't load reminders");
      setLoading(false);
    }
  }, [authenticated]);

  useEffect(() => {
    if (!authenticated) {
      loadSeqRef.current++;
      abortRef.current?.abort();
      pendingRef.current = new Set();
      setPendingKeys(new Set());
      setReminders([]);
      setStatus("ok");
      setErrorMsg(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    void load();
    const id = setInterval(() => { void load(); }, REFRESH_MS);
    const onRefresh = () => { void load(); };
    window.addEventListener("refreshData", onRefresh);
    window.addEventListener("refreshReminders", onRefresh);
    return () => {
      loadSeqRef.current++;
      abortRef.current?.abort();
      clearInterval(id);
      window.removeEventListener("refreshData", onRefresh);
      window.removeEventListener("refreshReminders", onRefresh);
    };
  }, [authenticated, load]);

  useEffect(() => {
    if (adding) inputRef.current?.focus();
  }, [adding]);

  const setKeyPending = useCallback((key: string, pending: boolean) => {
    const next = new Set(pendingRef.current);
    if (pending) next.add(key);
    else next.delete(key);
    pendingRef.current = next;
    setPendingKeys(next);
  }, []);

  const toggle = useCallback(async (item: Reminder) => {
    const key = reminderKey(item);
    if (!item.href || pendingRef.current.has(key)) return;

    const nextCompleted = !item.completed;
    setKeyPending(key, true);
    setErrorMsg(null);
    setReminders((prev) =>
      prev.map((r) => (reminderKey(r) === key ? { ...r, completed: nextCompleted } : r))
    );

    try {
      const res = await fetch("/api/integrations/reminders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ href: item.href, etag: item.etag, completed: nextCompleted }),
      });
      if (!res.ok) {
        const errPayload = await res.json().catch(() => null);
        setErrorMsg(normalizeReminderError(res.status, errPayload, "Update failed"));
        setReminders((prev) => prev.map((r) => (reminderKey(r) === key ? item : r)));
        if (res.status === 409) void load();
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { reminder?: Reminder };
      if (data.reminder) {
        const updated = data.reminder;
        setReminders((prev) =>
          updated.completed
            ? prev.filter((r) => reminderKey(r) !== key)
            : upsertReminder(prev, updated)
        );
      } else {
        void load();
      }
    } catch {
      setErrorMsg("Network error");
      setReminders((prev) => prev.map((r) => (reminderKey(r) === key ? item : r)));
    } finally {
      setKeyPending(key, false);
    }
  }, [load, setKeyPending]);

  const addReminder = useCallback(async () => {
    if (savingRef.current) return;
    const summary = newSummary.trim();
    if (!summary) {
      setAdding(false);
      return;
    }
    savingRef.current = true;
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
        const errPayload = await res.json().catch(() => null);
        setErrorMsg(normalizeReminderError(res.status, errPayload, "Could not add reminder"));
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { reminder?: Reminder };
      if (data.reminder) {
        setReminders((prev) => upsertReminder(prev, data.reminder as Reminder));
      } else {
        void load();
      }
      setStatus("ok");
      setNewSummary("");
      setNewDue("");
      setNewPriority("med");
      setAdding(false);
    } catch {
      setErrorMsg("Network error");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [load, newSummary, newDue, newPriority]);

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
            maxLength={500}
            disabled={saving}
            value={newSummary}
            onChange={(e) => setNewSummary(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void addReminder();
              if (e.key === "Escape" && !saving) setAdding(false);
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
                  disabled={saving}
                  aria-pressed={newPriority === p}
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
              onClick={() => void addReminder()}
            >
              {saving ? "…" : "Add"}
            </button>
          </div>
        </div>
      )}

      <div className="feed-scroll reminders-list">
        {(errorMsg || (!loading && status === "error")) && (
          <div className="project-status-row" role="status">
            <div className="feed-error">{errorMsg ?? "Couldn't load reminders"}</div>
            <button type="button" className="project-retry-btn" onClick={() => void load()}>
              Retry
            </button>
          </div>
        )}
        {loading && <div className="feed-empty">Loading…</div>}
        {!loading && status === "unconfigured" && (
          <div className="feed-empty">Set CALDAV_URL, CALDAV_USERNAME and CALDAV_PASSWORD in Vercel</div>
        )}
        {!loading && status === "ok" && reminders.length === 0 && !adding && (
          <div className="feed-empty">No open reminders</div>
        )}

        {reminders.map((r) => {
          const key = reminderKey(r);
          const pending = pendingKeys.has(key);
          const badge = priorityBadge(r.priority);
          const overdue = isReminderOverdue(r.due);
          const dueLabel = formatReminderDue(r.due);
          const tooltip = r.notes ? `${r.summary}\n\n${r.notes}` : r.summary;
          return (
            <div
              key={key}
              className={`todo-item reminder-item${r.completed ? " done" : ""}${overdue ? " is-overdue" : ""}${pending ? " is-pending" : ""}`}
            >
              <button
                type="button"
                className="todo-check reminder-check-btn"
                disabled={pending || !r.href}
                aria-label={r.completed ? `Mark "${r.summary}" incomplete` : `Complete "${r.summary}"`}
                aria-pressed={r.completed}
                onClick={() => void toggle(r)}
              >
                {r.completed ? "✓" : ""}
              </button>
              <span
                className="reminder-summary"
                title={tooltip}
                onClick={() => {
                  if (!pending && r.href) void toggle(r);
                }}
              >
                {r.summary}
              </span>
              {r.notes && (
                <span className="reminder-note-dot" title={r.notes} aria-label="Has notes" />
              )}
              {badge && badge.label !== "Med" && (
                <span className={`reminder-badge ${badge.cls}`}>{badge.label}</span>
              )}
              {dueLabel && (
                <span className={`task-deadline${overdue ? " overdue" : ""}`}>{dueLabel}</span>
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
