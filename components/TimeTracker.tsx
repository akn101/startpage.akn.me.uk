"use client";

import { useState } from "react";
import { useTimeTracker, fmtDuration } from "@/context/TimeTrackerContext";
import { MAX_SESSION_LABEL } from "@/lib/time-tracker";

export default function TimeTracker() {
  const {
    timers,
    sessions,
    error,
    failedCount,
    saving,
    start,
    stop,
    stopAll,
    reload,
    retryFailed,
  } = useTimeTracker();
  const [inputLabel, setInputLabel] = useState("");
  const [showAll, setShowAll] = useState(false);
  const visibleSessions = showAll ? sessions : sessions.slice(0, 5);
  const trimmedInput = inputLabel.trim();

  const submitStart = () => {
    if (!trimmedInput) return;
    start(trimmedInput);
    setInputLabel("");
  };

  return (
    <div className="tracker-widget glass-sm" aria-busy={saving}>
      <div className="tracker-header">
        <span className="tracker-header-title">
          Timer
          {saving && <span className="tracker-saving-hint">Saving…</span>}
        </span>
        {timers.length > 1 && (
          <button
            type="button"
            className="tracker-stop-all"
            aria-label={`Stop all ${timers.length} timers`}
            onClick={() => { void stopAll(); }}
          >
            stop all
          </button>
        )}
      </div>

      {error && (
        <div className="tracker-status-row" role="status">
          <span className="tracker-status-warn" title={error}>{error}</span>
          <button
            type="button"
            className="tracker-retry-btn"
            disabled={saving}
            onClick={() => { void (failedCount > 0 ? retryFailed() : reload()); }}
          >
            {failedCount > 1 ? `Retry (${failedCount})` : "Retry"}
          </button>
        </div>
      )}

      {/* Active timers list */}
      {timers.length > 0 && (
        <div className="tracker-active-list">
          {timers.map((t) => (
            <div key={t.id} className="tracker-active-item">
              <span className="tracker-active-label" title={t.label}>{t.label}</span>
              <span className="tracker-elapsed">{fmtDuration(t.elapsed)}</span>
              <button
                type="button"
                className="tracker-btn running"
                aria-label={`Stop timer ${t.label}`}
                onClick={() => { void stop(t.id); }}
              >
                stop
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Start new timer */}
      <div className="tracker-row">
        <input
          className="tracker-label-input"
          aria-label="Timer task label"
          maxLength={MAX_SESSION_LABEL}
          placeholder={timers.length > 0 ? "+ another task…" : "what are you working on?"}
          value={inputLabel}
          onChange={(e) => setInputLabel(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && trimmedInput) {
              submitStart();
            } else if (e.key === "Escape") {
              setInputLabel("");
            }
          }}
        />
        <button
          type="button"
          className="tracker-btn"
          aria-label="Start timer"
          disabled={!trimmedInput}
          onClick={submitStart}
        >
          start
        </button>
      </div>

      {/* Recent sessions (capped at 5 by default so the widget never blows up) */}
      {sessions.length > 0 && (
        <div className="tracker-sessions-wrap">
          <div className="tracker-sessions">
            {visibleSessions.map((s) => (
              <div key={s.id} className="tracker-session">
                <span
                  className="tracker-session-label"
                  title={s.project ? `${s.label} — ${s.project}` : s.label}
                >
                  {s.label}
                </span>
                {s.project && (
                  <span className="tracker-session-project" title={s.project}>
                    {s.project}
                  </span>
                )}
                <span className="tracker-session-dur">{fmtDuration(s.duration_s)}</span>
              </div>
            ))}
          </div>
          {sessions.length > 5 && (
            <button
              type="button"
              className="tracker-toggle-more"
              onClick={() => setShowAll((v) => !v)}
            >
              {showAll ? "Show less" : `Show all (${sessions.length})`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
