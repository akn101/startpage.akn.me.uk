"use client";

import { useState, useEffect } from "react";

const QUOTES: { text: string; attr: string }[] = [
  { text: "Do the hard thing first.", attr: "" },
  { text: "Ship it, then improve it.", attr: "" },
  { text: "Simplicity is the ultimate sophistication.", attr: "— Leonardo da Vinci" },
  { text: "First, solve the problem. Then, write the code.", attr: "— John Johnson" },
  { text: "Focus is saying no to 1,000 things.", attr: "— Steve Jobs" },
  { text: "Consistency beats intensity.", attr: "" },
  { text: "Work expands to fill the time allotted.", attr: "— Parkinson's Law" },
  { text: "The man who moves a mountain begins by carrying small stones.", attr: "— Confucius" },
];

function todaysSeed(): number {
  const d = new Date();
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

export default function FocusPanel() {
  const [durationMin, setDurationMin] = useState(25);
  const [remainingSec, setRemainingSec] = useState(25 * 60);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      setRemainingSec((prev) => {
        if (prev <= 1) {
          setRunning(false);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [running]);

  const setPreset = (mins: number) => {
    setRunning(false);
    setDurationMin(mins);
    setRemainingSec(mins * 60);
  };

  const totalSec = durationMin * 60;
  const pct = totalSec > 0 ? Math.min(100, Math.round(((totalSec - remainingSec) / totalSec) * 100)) : 0;
  const mm = String(Math.floor(remainingSec / 60)).padStart(2, "0");
  const ss = String(remainingSec % 60).padStart(2, "0");
  const quote = QUOTES[todaysSeed() % QUOTES.length];

  return (
    <>
      <header className="eink-header">
        <span className="eink-header-title">Focus</span>
        <span className="eink-header-meta">{running ? "Active" : "Standby"} · {durationMin}m block</span>
      </header>

      <div className="eink-focus">
        <div className="eink-focus-clock">{mm}:{ss}</div>

        <div className="eink-progress-track" aria-hidden="true">
          <div className="eink-progress-fill" style={{ width: `${pct}%` }} />
        </div>

        <div className="eink-btn-row">
          <button
            type="button"
            className="eink-btn eink-btn--solid"
            onClick={() => {
              if (remainingSec === 0) setRemainingSec(durationMin * 60);
              setRunning((r) => !r);
            }}
          >
            {running ? "Pause" : remainingSec === 0 ? "Restart" : "Start"}
          </button>
          <button type="button" className="eink-btn" onClick={() => setPreset(durationMin)}>
            Reset
          </button>
          <button
            type="button"
            className={`eink-btn${durationMin === 25 ? " eink-btn--solid" : ""}`}
            onClick={() => setPreset(25)}
          >
            25m
          </button>
          <button
            type="button"
            className={`eink-btn${durationMin === 50 ? " eink-btn--solid" : ""}`}
            onClick={() => setPreset(50)}
          >
            50m
          </button>
        </div>

        <blockquote className="eink-focus-quote">
          &ldquo;{quote.text}&rdquo;
          {quote.attr ? ` ${quote.attr}` : ""}
        </blockquote>
      </div>
    </>
  );
}
