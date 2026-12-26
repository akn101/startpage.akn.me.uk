"use client";

import { useState } from "react";
import { useTimeTracker, fmtDuration } from "@/context/TimeTrackerContext";

export default function TimeTracker() {
  const { timers, sessions, start, stop, stopAll } = useTimeTracker();
  const [inputLabel, setInputLabel] = useState("");
  const [showAll, setShowAll] = useState(false);
  const visibleSessions = showAll ? sessions : sessions.slice(0, 5);

  return (
    <div className="tracker-widget glass-sm">
      <div className="tracker-header">
        <span>Timer</span>
        {timers.length > 1 && (
          <button type="button" className="tracker-stop-all" onClick={stopAll}>stop all</button>
        )}
      </div>

      {/* Active timers list */}
      {timers.length > 0 && (
        <div className="tracker-active-list">
          {timers.map((t) => (
            <div key={t.id} className="tracker-active-item">
              <span className="tracker-active-label">{t.label}</span>
              <span className="tracker-elapsed">{fmtDuration(t.elapsed)}</span>
              <button type="button" className="tracker-btn running" onClick={() => stop(t.id)}>stop</button>
            </div>
          ))}
        </div>
      )}

      {/* Start new timer */}
      <div className="tracker-row">
        <input
          className="tracker-label-input"
          placeholder={timers.length > 0 ? "+ another task…" : "what are you working on?"}
          value={inputLabel}
          onChange={(e) => setInputLabel(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && inputLabel.trim()) {
              start(inputLabel.trim());
              setInputLabel("");
            }
          }}
        />
        <button
          type="button"
          className="tracker-btn"
          disabled={!inputLabel.trim()}
          onClick={() => { if (inputLabel.trim()) { start(inputLabel.trim()); setInputLabel(""); } }}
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
                <span className="tracker-session-label" title={s.label}>{s.label}</span>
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
