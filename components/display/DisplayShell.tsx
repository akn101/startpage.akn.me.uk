"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import GlancePanel from "./panels/GlancePanel";
import BriefHealthPanel from "./panels/BriefHealthPanel";
import SchedulePanel from "./panels/SchedulePanel";
import DevPanel from "./panels/DevPanel";
import HackerNewsPanel from "./panels/HackerNewsPanel";
import FocusPanel from "./panels/FocusPanel";
import "./display.css";

type PaperMode = "paper" | "pure";

interface PanelConfig {
  id: string;
  label: string;
  defaultMs: number;
  render: (props: { showSeconds: boolean }) => React.ReactNode;
}

const PANELS: PanelConfig[] = [
  {
    id: "glance",
    label: "Glance",
    defaultMs: 30_000,
    render: ({ showSeconds }) => <GlancePanel showSeconds={showSeconds} />,
  },
  {
    id: "brief",
    label: "Brief",
    defaultMs: 32_000,
    render: () => <BriefHealthPanel />,
  },
  {
    id: "schedule",
    label: "Schedule",
    defaultMs: 28_000,
    render: () => <SchedulePanel />,
  },
  {
    id: "dev",
    label: "Dev",
    defaultMs: 28_000,
    render: () => <DevPanel />,
  },
  {
    id: "hn",
    label: "HN",
    defaultMs: 28_000,
    render: () => <HackerNewsPanel />,
  },
  {
    id: "focus",
    label: "Focus",
    defaultMs: 45_000,
    render: () => <FocusPanel />,
  },
];

interface Props {
  inline?: boolean;
}

export default function DisplayShell({ inline = false }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [current, setCurrent] = useState(0);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(!inline);
  const [visited, setVisited] = useState<Set<number>>(() => new Set([0]));
  const [paper, setPaper] = useState<PaperMode>("paper");
  const [showSeconds, setShowSeconds] = useState(false);
  const [globalOverride, setGlobalOverride] = useState(0);

  useEffect(() => {
    if (!inline) {
      setVisible(true);
      return;
    }
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        const isVis = entries.some((entry) => entry.isIntersecting);
        setVisible(isVis);
      },
      { threshold: 0.05 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [inline]);

  useEffect(() => {
    setVisited((prev) => (prev.has(current) ? prev : new Set(prev).add(current)));
  }, [current]);

  useEffect(() => {
    try {
      const savedPaper = localStorage.getItem("sp_display_paper");
      if (savedPaper === "pure" || savedPaper === "paper") setPaper(savedPaper);
      if (localStorage.getItem("sp_display_seconds") === "1") setShowSeconds(true);
      const savedInterval = Number(localStorage.getItem("sp_display_interval") || 0);
      if (Number.isFinite(savedInterval) && savedInterval > 0) setGlobalOverride(savedInterval);
    } catch {
      // Ignore storage access errors
    }
  }, []);

  const togglePaper = useCallback(() => {
    setPaper((prev) => {
      const next: PaperMode = prev === "paper" ? "pure" : "paper";
      try { localStorage.setItem("sp_display_paper", next); } catch {}
      return next;
    });
  }, []);

  const toggleSeconds = useCallback(() => {
    setShowSeconds((prev) => {
      const next = !prev;
      try { localStorage.setItem("sp_display_seconds", next ? "1" : "0"); } catch {}
      return next;
    });
  }, []);

  const durationForPanel = useCallback(
    (idx: number) => (globalOverride > 0 ? globalOverride : PANELS[idx].defaultMs),
    [globalOverride]
  );

  const advance = useCallback(() => {
    setCurrent((c) => (c + 1) % PANELS.length);
  }, []);

  useEffect(() => {
    if (!visible || paused) return;
    const id = setTimeout(advance, durationForPanel(current));
    return () => clearTimeout(id);
  }, [current, visible, paused, advance, durationForPanel]);

  useEffect(() => {
    if (inline) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowRight") {
        setCurrent((c) => (c + 1) % PANELS.length);
      } else if (e.key === "ArrowLeft") {
        setCurrent((c) => (c - 1 + PANELS.length) % PANELS.length);
      } else if (e.code === "Space") {
        e.preventDefault();
        setPaused((p) => !p);
      } else if (/^[1-6]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        if (idx >= 0 && idx < PANELS.length) setCurrent(idx);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inline]);

  const selectTabWithFocus = useCallback((idx: number) => {
    setCurrent(idx);
    tabRefs.current[idx]?.focus();
  }, []);

  const handleTabKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        selectTabWithFocus((idx + 1) % PANELS.length);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        selectTabWithFocus((idx - 1 + PANELS.length) % PANELS.length);
      } else if (e.key === "Home") {
        e.preventDefault();
        selectTabWithFocus(0);
      } else if (e.key === "End") {
        e.preventDefault();
        selectTabWithFocus(PANELS.length - 1);
      }
    },
    [selectTabWithFocus]
  );

  return (
    <div
      ref={rootRef}
      className={inline ? "display-root-inline" : "display-root"}
      data-paper={paper}
    >
      <div className="display-panel">
        {PANELS.map((p, i) => (
          <div
            key={p.id}
            id={`eink-panel-${p.id}`}
            role="tabpanel"
            aria-labelledby={`eink-tab-${p.id}`}
            hidden={i !== current}
            className="display-panel-slot"
            style={{ display: i === current ? "flex" : "none" }}
          >
            {visible && visited.has(i) ? p.render({ showSeconds }) : null}
          </div>
        ))}
      </div>

      <footer className="eink-footer" aria-label="Display controls">
        <div className="eink-tabs" role="tablist" aria-label="Display panels">
          {PANELS.map((p, i) => (
            <button
              key={p.id}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              id={`eink-tab-${p.id}`}
              type="button"
              role="tab"
              aria-selected={i === current}
              aria-controls={`eink-panel-${p.id}`}
              tabIndex={i === current ? 0 : -1}
              className={`eink-tab${i === current ? " eink-tab--active" : ""}`}
              onClick={() => setCurrent(i)}
              onKeyDown={(e) => handleTabKeyDown(e, i)}
            >
              {i + 1} {p.label}
            </button>
          ))}
        </div>

        <div className="eink-controls">
          <button
            type="button"
            className={`eink-ctrl${paused ? " eink-ctrl--active" : ""}`}
            onClick={() => setPaused((p) => !p)}
            title="Pause or resume rotation (Space)"
          >
            {paused ? "Paused" : "Auto"}
          </button>
          <button
            type="button"
            className="eink-ctrl"
            onClick={togglePaper}
            title="Switch matte paper or pure white e-ink contrast"
          >
            {paper === "paper" ? "Paper" : "Pure"}
          </button>
          <button
            type="button"
            className={`eink-ctrl${showSeconds ? " eink-ctrl--active" : ""}`}
            onClick={toggleSeconds}
            title="Toggle 1Hz seconds (off by default to reduce e-ink ghosting)"
          >
            1s
          </button>
          {!inline && (
            <>
              <Link href="/" className="eink-ctrl">
                Home
              </Link>
              <Link href="/tv" className="eink-ctrl">
                TV
              </Link>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}
