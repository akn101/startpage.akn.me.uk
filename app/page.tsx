"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import dynamic from "next/dynamic";
import { useNotifications } from "@/hooks/useNotifications";
import NotificationToast from "@/components/NotificationToast";
import { TimeTrackerProvider } from "@/context/TimeTrackerContext";
import { useAuth } from "@/context/AuthContext";
import { modules } from "@/lib/config";
import {
  DEFAULT_BG_BRIGHTNESS,
  extractVersionId,
  parseBgBrightness,
  parseDimLevel,
  parseDisplayIdleMs,
  safeReadStorage,
  safeWriteStorage,
  shouldOpenPaletteOnKey,
  shouldReloadForVersion,
  type DimLevel,
} from "@/lib/startpage-shell";

const Screensaver    = dynamic(() => import("@/components/Screensaver"),    { ssr: false });
const Clock          = dynamic(() => import("@/components/Clock"),          { ssr: false });
const Weather        = dynamic(() => import("@/components/Weather"),        { ssr: false });
const QuickLinks     = dynamic(() => import("@/components/QuickLinks"),     { ssr: false });
const Todos          = dynamic(() => import("@/components/Todos"),          { ssr: false });
const TimeTracker    = dynamic(() => import("@/components/TimeTracker"),    { ssr: false });
const SearchBar      = dynamic(() => import("@/components/SearchBar"),      { ssr: false });
const GitHubPRs      = dynamic(() => import("@/components/GitHubPRs"),     { ssr: false });
const NotionTasks    = dynamic(() => import("@/components/NotionTasks"),    { ssr: false });
const CommandPalette = dynamic(() => import("@/components/CommandPalette"), { ssr: false });
const Alarm          = dynamic(() => import("@/components/Alarm"),          { ssr: false });
const PhotoSlideshow = dynamic(() => import("@/components/PhotoSlideshow"), { ssr: false });
const CalendarWidget   = dynamic(() => import("@/components/CalendarWidget"),   { ssr: false });
const ProjectTracker   = dynamic(() => import("@/components/ProjectTracker"),   { ssr: false });
const CameraMonitor    = dynamic(() => import("@/components/CameraMonitor"),    { ssr: false });
const RecentVisitors   = dynamic(() => import("@/components/RecentVisitors"),   { ssr: false });
const MiniClock        = dynamic(() => import("@/components/MiniClock"),         { ssr: false });
const Assignments      = dynamic(() => import("@/components/Assignments"),       { ssr: false });
const HackerNews       = dynamic(() => import("@/components/HackerNews"),        { ssr: false });
const ThoughtsFeed     = dynamic(() => import("@/components/ThoughtsFeed"),      { ssr: false });
const Mind             = dynamic(() => import("@/components/Mind"),              { ssr: false });
const DisplayShell     = dynamic(() => import("@/components/display/DisplayShell"), { ssr: false });
const ExamCountdown      = dynamic(() => import("@/components/ExamCountdown"),        { ssr: false });
const RemindersWidget    = dynamic(() => import("@/components/RemindersWidget"),      { ssr: false });
const MomentumPeopleCard = dynamic(() => import("@/components/MomentumPeopleCard"),   { ssr: false });
const UnifiedBriefStrip  = dynamic(() => import("@/components/UnifiedBriefStrip"),    { ssr: false });

function useDim() {
  const [autoDim, setAutoDim] = useState(false);
  const [manualDim, setManualDim] = useState<DimLevel | null>(null);

  useEffect(() => {
    const saved = parseDimLevel(safeReadStorage("sp_dim"));
    if (saved !== null) setManualDim(saved);
  }, []);

  useEffect(() => {
    const check = () => { const h = new Date().getHours(); setAutoDim(h >= 22 || h < 6); };
    check();
    const id = setInterval(check, 60_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const handler = (e: Event) => {
      const level = parseDimLevel((e as CustomEvent<unknown>).detail);
      if (level === null) return;
      setManualDim(level);
      safeWriteStorage("sp_dim", String(level));
    };
    window.addEventListener("setDim", handler);
    return () => window.removeEventListener("setDim", handler);
  }, []);

  return { autoDim, manualDim };
}

export default function Page() {
  const { authenticated } = useAuth();
  const { toasts, dismiss } = useNotifications(authenticated);
  const { autoDim, manualDim } = useDim();
  const [pendingTodo, setPendingTodo] = useState<string | null>(null);
  const [showDisplay, setShowDisplay] = useState(false);
  const showDisplayRef = useRef(false);
  showDisplayRef.current = showDisplay;
  const todoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showMini, setShowMini] = useState(false);

  // Background brightness — persisted to localStorage
  const [bgBrightness, setBgBrightness] = useState(DEFAULT_BG_BRIGHTNESS);
  useEffect(() => {
    const saved = safeReadStorage("sp_bg_brightness");
    if (saved !== null) setBgBrightness(parseBgBrightness(saved));
  }, []);
  useEffect(() => {
    const handler = (e: Event) => {
      const val = parseBgBrightness((e as CustomEvent<unknown>).detail);
      setBgBrightness(val);
      safeWriteStorage("sp_bg_brightness", String(val));
    };
    window.addEventListener("setBgBrightness", handler);
    return () => window.removeEventListener("setBgBrightness", handler);
  }, []);

  // Camera enabled state — persisted to localStorage
  const [cameraEnabled, setCameraEnabled] = useState(true);
  useEffect(() => {
    const saved = safeReadStorage("sp_camera");
    if (saved === "off") setCameraEnabled(false);
  }, []);

  const handleCameraToggle = useCallback(() => {
    setCameraEnabled((prev) => {
      const next = !prev;
      safeWriteStorage("sp_camera", next ? "on" : "off");
      return next;
    });
  }, []);

  // Shared activity tracker (used by idle-scroll and deployment-reload)
  const lastActivityRef = useRef(Date.now());
  useEffect(() => {
    const onActivity = () => { lastActivityRef.current = Date.now(); };
    const events = ["mousemove", "keydown", "click", "scroll", "touchstart"] as const;
    events.forEach((ev) => window.addEventListener(ev, onActivity, { passive: true }));
    return () => events.forEach((ev) => window.removeEventListener(ev, onActivity));
  }, []);

  // Hide display mode on mouse movement or Escape key
  useEffect(() => {
    const hide = () => setShowDisplay(false);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setShowDisplay(false); };
    window.addEventListener("mousemove", hide, { passive: true });
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousemove", hide);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  // Show display mode after idle — DISABLED at night (6pm-9am)
  useEffect(() => {
    const DISPLAY_IDLE_MS = parseDisplayIdleMs(safeReadStorage("sp_display_idle"));
    const id = setInterval(() => {
      const hour = new Date().getHours();
      const isNightTime = hour >= 18 || hour < 9; // 6pm to 9am
      if (isNightTime) return; // Don't show display mode at night
      if (Date.now() - lastActivityRef.current > DISPLAY_IDLE_MS) setShowDisplay(true);
    }, 30_000);
    return () => clearInterval(id);
  }, []);

  // Auto-refresh data every 30 min + reload on new deployment after 10 min idle
  useEffect(() => {
    let deploymentId: string | null = null;
    let disposed = false;
    const IDLE_MS = 10 * 60 * 1000;
    const mountAbort = new AbortController();

    const fetchVersionId = async (): Promise<string | null> => {
      const controller = new AbortController();
      const onParentAbort = () => controller.abort();
      mountAbort.signal.addEventListener("abort", onParentAbort, { once: true });
      const timeout = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetch("/api/version", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) return null;
        const data: unknown = await res.json();
        return extractVersionId(data);
      } catch {
        return null;
      } finally {
        clearTimeout(timeout);
        mountAbort.signal.removeEventListener("abort", onParentAbort);
      }
    };

    void fetchVersionId().then((id) => {
      if (!disposed && id) deploymentId = id;
    });

    const id = setInterval(async () => {
      window.dispatchEvent(new CustomEvent("refreshData"));
      const latestId = await fetchVersionId();
      if (disposed || !latestId) return;
      if (!deploymentId) {
        deploymentId = latestId;
        return;
      }
      const idleMs = Date.now() - lastActivityRef.current;
      if (shouldReloadForVersion(deploymentId, latestId, idleMs, IDLE_MS)) {
        window.location.reload();
      }
    }, 30 * 60 * 1000);

    return () => {
      disposed = true;
      mountAbort.abort();
      clearInterval(id);
    };
  }, []);

  // Idle scroll-home: after 1 min of no activity, snap back to section 1
  useEffect(() => {
    const id = setInterval(() => {
      const idle = Date.now() - lastActivityRef.current > 60_000;
      if (idle && scrollRef.current && scrollRef.current.scrollTop > 0) {
        scrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
      }
    }, 5_000);
    return () => clearInterval(id);
  }, []);

  // Global keydown: printable characters open cmd+k prefilled, without hijacking controls/overlays
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      const overlayOpen =
        showDisplayRef.current || Boolean(document.querySelector('[cmdk-dialog], [role="dialog"]'));
      const allowed = shouldOpenPaletteOnKey({
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        defaultPrevented: e.defaultPrevented,
        isComposing: e.isComposing,
        keyCode: e.keyCode,
        tagName: activeEl?.tagName ?? null,
        role: activeEl?.getAttribute("role") ?? null,
        isContentEditable: Boolean(activeEl?.isContentEditable),
        overlayOpen,
      });
      if (!allowed) return;
      e.preventDefault();
      window.dispatchEvent(
        new CustomEvent("openCommandPalette", { detail: { prefill: e.key } })
      );
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => setShowMini(el.scrollTop > window.innerHeight * 0.4);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  // Animate sections when they snap into view
  useEffect(() => {
    const sections = document.querySelectorAll<HTMLElement>(".snap-section");
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.remove("is-visible");
            // Force reflow so re-entering a section replays the animation
            void (entry.target as HTMLElement).offsetWidth;
            entry.target.classList.add("is-visible");
          } else {
            entry.target.classList.remove("is-visible");
          }
        });
      },
      { threshold: 0.5 }
    );
    sections.forEach((s) => observer.observe(s));
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      if (todoTimerRef.current !== null) clearTimeout(todoTimerRef.current);
    };
  }, []);

  const handleAddTodo = useCallback((text: string) => {
    setPendingTodo(text);
    if (todoTimerRef.current !== null) clearTimeout(todoTimerRef.current);
    todoTimerRef.current = setTimeout(() => {
      todoTimerRef.current = null;
      setPendingTodo(null);
    }, 100);
  }, []);

  const dimOverlayClass = [
    "dim-overlay",
    autoDim && manualDim === null ? "is-dim" : "",
    manualDim != null && manualDim > 0 ? `dim-${manualDim}` : "",
  ].filter(Boolean).join(" ");

  const screensaverClass = manualDim != null && manualDim > 0 ? `screensaver-dim screensaver-dim-${manualDim}` : "";

  return (
    <TimeTrackerProvider>
      <main>
        {/* ── Always-on animated background (fixed) ── */}
        <div className={screensaverClass} style={bgBrightness !== 100 ? { filter: `brightness(${bgBrightness}%)` } : undefined}>
          <Screensaver paused={showDisplay} />
        </div>

        {/* ── Dim overlay ── */}
        <div className={dimOverlayClass} />

        {/* ── Fixed mini-clock ── */}
        <div className={`mini-clock-wrap${showMini ? " visible" : ""}`}>
          <MiniClock />
        </div>

        {/* ── Snap scroll container ── */}
        <div className="snap-container" ref={scrollRef}>

          {/* Section 1: Landing — big clock + search */}
          <section className="snap-section section-landing">
            <Clock />
            <SearchBar autoFocus />
          </section>

          {/* Section 2: Dashboard — compact clock + widgets + links */}
          <section className="snap-section section-dashboard">
            <Clock />
            <SearchBar />
            <div className="widget-row">
              <Weather />
              <Todos externalAdd={pendingTodo} />
              <TimeTracker />
              <Alarm />
            </div>
            <QuickLinks />
          </section>

          {/* Section 3: Balanced 12-column Bento Feed */}
          <section className="snap-section section-feed">
            <div className={`feed-section${authenticated ? " is-authed" : " is-public"}`}>
              <UnifiedBriefStrip />
              {modules.examCountdown && (
                <div className="bento-slot bento-full"><ExamCountdown /></div>
              )}
              {modules.assignments && (
                <div className="bento-slot bento-full"><Assignments /></div>
              )}

              {/* Row 1: Projects (7) + Reminders (5) — Projects expands to 12 when signed out */}
              <div className={`bento-slot bento-projects${!(modules.reminders && authenticated) ? " bento-span-full" : ""}`}>
                <ProjectTracker />
              </div>
              {modules.reminders && authenticated && (
                <div className="bento-slot bento-reminders">
                  <RemindersWidget />
                </div>
              )}

              {/* Row 2: Calendar (4) + GitHub (4) + Hacker News (4) */}
              <div className="bento-slot bento-calendar">
                <CalendarWidget />
              </div>
              <div className="bento-slot bento-github">
                <GitHubPRs />
              </div>
              <div className="bento-slot bento-hn">
                <HackerNews />
              </div>

              {/* Row 3: Momentum & People (5) + Photos (3) + Thoughts (4) */}
              {(modules.momentum || modules.people) && authenticated && (
                <div className="bento-slot bento-momentum-people">
                  <MomentumPeopleCard />
                </div>
              )}
              <div className={`bento-slot bento-photos${!((modules.momentum || modules.people) && authenticated) ? " bento-photos-wide" : ""}`}>
                <PhotoSlideshow />
              </div>
              <div className={`bento-slot bento-thoughts${!((modules.momentum || modules.people) && authenticated) ? " bento-thoughts-wide" : ""}`}>
                <ThoughtsFeed />
              </div>

              {authenticated && (
                <div className="bento-slot bento-full"><Mind /></div>
              )}

              {modules.cameraMonitor && (
                <div className="bento-slot bento-full"><RecentVisitors /></div>
              )}
            </div>
          </section>

          {/* Section 4: Display mode — TRMNL-style glanceable panel */}
          <section className="snap-section section-display">
            <DisplayShell inline />
          </section>

        </div>

        {/* ── Background camera monitor (auth-gated, invisible) ── */}
        {modules.cameraMonitor && <CameraMonitor enabled={cameraEnabled} />}

        {/* ── cmd+k palette ── */}
        <CommandPalette
          onAddTodo={handleAddTodo}
          cameraEnabled={cameraEnabled}
          onCameraToggle={handleCameraToggle}
        />

        {/* ── Android FAB ── */}
        <button
          type="button"
          className="fab-cmdk"
          aria-label="Open command palette"
          onClick={() => window.dispatchEvent(new CustomEvent("openCommandPalette"))}
        >
          ⌘
        </button>

        {/* ── Toasts ── */}
        <NotificationToast toasts={toasts} onDismiss={dismiss} />

        {/* ── Keyboard hint ── */}
        <div className="kbd-hint">
          {["⌘K", "/record", "/remind", "/alarm", "/dim", modules.cameraMonitor ? "/camera" : null, "/display"]
            .filter(Boolean)
            .join(" · ")}
        </div>

        {/* ── Idle display mode overlay ── */}
        {showDisplay && (
          <div className="display-overlay">
            <button
              type="button"
              className="display-close-btn"
              onClick={() => setShowDisplay(false)}
              aria-label="Close display mode"
            >
              ×
            </button>
            <DisplayShell />
          </div>
        )}
      </main>
    </TimeTrackerProvider>
  );
}
