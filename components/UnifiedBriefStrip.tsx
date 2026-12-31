"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { useAuth } from "@/context/AuthContext";
import {
  fetchWeatherCached,
  formatWeatherLocation,
  interpretWeather,
  type WeatherData,
} from "@/lib/weather";
import {
  BRIEF_TABS,
  DEFAULT_NAVIDROME_URL,
  briefingHeading,
  extractAirPlayDevices,
  extractSubsonicTracks,
  extractTrack,
  formatFreshness,
  getMusicWarning,
  isBriefingApiResponse,
  isBriefingTab,
  isMusicApiResponse,
  localSlotKind,
  normalizeStripError,
  parseBriefingBlocks,
  parseBriefingDoc,
  safeExternalUrl,
  type BriefingApiResponse,
  type BriefingTab,
  type MusicApiResponse,
  type SubsonicTrack,
  type TrackInfo,
} from "@/lib/unified-brief-strip";

function renderSafeBodyLines(md: string) {
  return parseBriefingBlocks(md).map((b, i) => {
    if (b.kind === "heading") {
      return (
        <h4 key={i} className="ub-md-heading">
          {b.text}
        </h4>
      );
    }
    if (b.kind === "list") {
      return (
        <ul key={i} className="ub-md-list">
          {b.items.map((item, idx) => (
            <li key={idx}>{item}</li>
          ))}
        </ul>
      );
    }
    return (
      <p key={i} className="ub-md-p">
        {b.text}
      </p>
    );
  });
}

function WeatherGlyph({ kind }: { kind: string }) {
  if (kind === "clear") {
    return (
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2.5v2.2M12 19.3v2.2M4.8 4.8l1.6 1.6M17.6 17.6l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.8 19.2l1.6-1.6M17.6 6.4l1.6-1.6" />
      </svg>
    );
  }
  if (kind === "rain" || kind === "storm") {
    return (
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M7 15h10a3.5 3.5 0 0 0 .5-6.96A5 5 0 0 0 7.7 7.1 3.5 3.5 0 0 0 7 15Z" />
        <path d="M9 18l-1 2.5M13 18l-1 2.5M17 18l-1 2.5" />
      </svg>
    );
  }
  if (kind === "snow") {
    return (
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M7 14h10a3.5 3.5 0 0 0 .5-6.96A5 5 0 0 0 7.7 6.1 3.5 3.5 0 0 0 7 14Z" />
        <circle cx="9" cy="18.5" r="0.8" fill="currentColor" />
        <circle cx="13" cy="19.5" r="0.8" fill="currentColor" />
        <circle cx="16.5" cy="17.8" r="0.8" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6.5 17h11a3.5 3.5 0 0 0 .6-6.95A5.2 5.2 0 0 0 8 8.7 3.8 3.8 0 0 0 6.5 17Z" />
    </svg>
  );
}

export default function UnifiedBriefStrip() {
  const { authenticated } = useAuth();
  const briefCardRef = useRef<HTMLDivElement>(null);
  const airplayWrapRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const mountedRef = useRef(true);

  const briefAbortRef = useRef<AbortController | null>(null);
  const briefSeqRef = useRef(0);
  const musicAbortRef = useRef<AbortController | null>(null);
  const musicSeqRef = useRef(0);
  const musicBusyRef = useRef(false);
  const weatherSeqRef = useRef(0);

  const [activeTab, setActiveTab] = useState<BriefingTab>(() => localSlotKind());
  const activeTabRef = useRef<BriefingTab>(activeTab);
  activeTabRef.current = activeTab;

  const [briefRes, setBriefRes] = useState<BriefingApiResponse | null>(null);
  const [briefLoadedTab, setBriefLoadedTab] = useState<BriefingTab | null>(null);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [briefLoading, setBriefLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const [weather, setWeather] = useState<WeatherData | null>(null);
  const [weatherError, setWeatherError] = useState(false);
  const [weatherRefreshing, setWeatherRefreshing] = useState(false);

  const [musicRes, setMusicRes] = useState<MusicApiResponse | null>(null);
  const [musicError, setMusicError] = useState<string | null>(null);
  const [musicBusy, setMusicBusy] = useState(false);
  const [musicNotice, setMusicNotice] = useState<string | null>(null);
  const [airplayOpen, setAirplayOpen] = useState(false);
  const [localTrack, setLocalTrack] = useState<SubsonicTrack | null>(null);
  const [localPlaying, setLocalPlaying] = useState(false);

  const clearPrivateMusicState = useCallback(() => {
    audioRef.current?.pause();
    setMusicRes(null);
    setLocalTrack(null);
    setLocalPlaying(false);
    setAirplayOpen(false);
  }, []);

  const clearAllPrivateState = useCallback(() => {
    briefSeqRef.current++;
    musicSeqRef.current++;
    briefAbortRef.current?.abort();
    musicAbortRef.current?.abort();
    briefAbortRef.current = null;
    musicAbortRef.current = null;
    setBriefRes(null);
    setBriefLoadedTab(null);
    setBriefError(null);
    setBriefLoading(false);
    setExpanded(false);
    clearPrivateMusicState();
    setMusicError(null);
    setMusicNotice(null);
  }, [clearPrivateMusicState]);

  const loadBriefing = useCallback(async (kind: string) => {
    briefAbortRef.current?.abort();
    const controller = new AbortController();
    briefAbortRef.current = controller;
    const seq = ++briefSeqRef.current;

    setBriefLoading(true);
    try {
      const r = await fetch(`/api/integrations/briefing?kind=${encodeURIComponent(kind)}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (seq !== briefSeqRef.current) return;

      if (!r.ok) {
        const errPayload = await r.json().catch(() => null);
        if (seq !== briefSeqRef.current) return;
        const msg = normalizeStripError(r.status, errPayload, "Briefing unavailable");
        setBriefError(msg);
        if (r.status === 401 || r.status === 423) {
          setBriefRes(null);
          setBriefLoadedTab(null);
          setExpanded(false);
        }
        return;
      }

      const raw: unknown = await r.json().catch(() => null);
      if (seq !== briefSeqRef.current) return;

      if (!isBriefingApiResponse(raw)) {
        setBriefError("Briefing unavailable (invalid response)");
        return;
      }
      if (raw.ok === false) {
        setBriefError(raw.error?.trim() || "Briefing unavailable");
        return;
      }

      setBriefRes(raw);
      setBriefError(null);

      const normalizedActive = typeof raw.active_kind === "string" ? raw.active_kind.toLowerCase() : "";
      if (kind === "auto" && isBriefingTab(normalizedActive)) {
        setActiveTab(normalizedActive);
        setBriefLoadedTab(normalizedActive);
      } else if (isBriefingTab(kind)) {
        setBriefLoadedTab(kind);
      } else {
        setBriefLoadedTab(activeTabRef.current);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq !== briefSeqRef.current) return;
      setBriefError("Network error");
    } finally {
      if (seq === briefSeqRef.current) {
        setBriefLoading(false);
      }
    }
  }, []);

  const loadMusic = useCallback(async () => {
    musicAbortRef.current?.abort();
    const controller = new AbortController();
    musicAbortRef.current = controller;
    const seq = ++musicSeqRef.current;

    try {
      const r = await fetch("/api/integrations/music", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (seq !== musicSeqRef.current) return;

      if (!r.ok) {
        const errPayload = await r.json().catch(() => null);
        if (seq !== musicSeqRef.current) return;
        const msg = normalizeStripError(r.status, errPayload, "Music unavailable");
        setMusicError(msg);
        if (r.status === 401 || r.status === 423) {
          clearPrivateMusicState();
          setMusicNotice(msg);
        }
        return;
      }

      const raw: unknown = await r.json().catch(() => null);
      if (seq !== musicSeqRef.current) return;

      if (!isMusicApiResponse(raw)) {
        setMusicError("Music unavailable (invalid response)");
        return;
      }
      setMusicRes(raw);
      setMusicError(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq !== musicSeqRef.current) return;
      setMusicError("Music unavailable");
    }
  }, [clearPrivateMusicState]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearAllPrivateState();
    };
  }, [clearAllPrivateState]);

  const loadWeather = useCallback(async (force = false) => {
    const seq = ++weatherSeqRef.current;
    if (force) setWeatherRefreshing(true);
    try {
      const data = await fetchWeatherCached(force ? { force: true } : undefined);
      if (!mountedRef.current || seq !== weatherSeqRef.current) return;
      setWeather(data);
      setWeatherError(false);
    } catch {
      if (!mountedRef.current || seq !== weatherSeqRef.current) return;
      setWeatherError(true);
    } finally {
      if (mountedRef.current && seq === weatherSeqRef.current) {
        setWeatherRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!authenticated) {
      clearAllPrivateState();
      return;
    }

    void loadBriefing("auto");
    void loadMusic();
    void loadWeather(false);

    const onRefresh = () => {
      void loadBriefing(activeTabRef.current);
      void loadMusic();
      void loadWeather(false);
    };
    const onRefreshMusic = () => {
      void loadMusic();
    };
    const onOpenBrief = () => {
      setExpanded(true);
      briefCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      briefCardRef.current?.focus({ preventScroll: true });
    };
    const onOpenAirplay = () => {
      setAirplayOpen(true);
      briefCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    };

    window.addEventListener("refreshData", onRefresh);
    window.addEventListener("refreshMusic", onRefreshMusic);
    window.addEventListener("openLatestBriefing", onOpenBrief);
    window.addEventListener("openAirplayPicker", onOpenAirplay);
    return () => {
      weatherSeqRef.current++;
      briefAbortRef.current?.abort();
      musicAbortRef.current?.abort();
      window.removeEventListener("refreshData", onRefresh);
      window.removeEventListener("refreshMusic", onRefreshMusic);
      window.removeEventListener("openLatestBriefing", onOpenBrief);
      window.removeEventListener("openAirplayPicker", onOpenAirplay);
    };
  }, [authenticated, clearAllPrivateState, loadBriefing, loadMusic, loadWeather]);

  useEffect(() => {
    if (!airplayOpen) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setAirplayOpen(false);
    };
    const onMouseDown = (e: MouseEvent) => {
      if (airplayWrapRef.current && !airplayWrapRef.current.contains(e.target as Node)) {
        setAirplayOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [airplayOpen]);

  const handleTab = useCallback(
    (tab: BriefingTab) => {
      setActiveTab(tab);
      setExpanded(false);
      setBriefError(null);
      void loadBriefing(tab);
    },
    [loadBriefing]
  );

  const handleTabKeyDown = useCallback(
    (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
      let nextIdx: number | null = null;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % BRIEF_TABS.length;
      else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + BRIEF_TABS.length) % BRIEF_TABS.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = BRIEF_TABS.length - 1;
      if (nextIdx === null) return;
      e.preventDefault();
      const nextTab = BRIEF_TABS[nextIdx].id;
      handleTab(nextTab);
      document.getElementById(`ub-tab-${nextTab}`)?.focus();
    },
    [handleTab]
  );

  const sendControl = useCallback(
    async (payload: {
      action: "play_pause" | "next" | "prev" | "volume_set" | "airplay_select";
      value?: number;
      target_device?: string;
    }) => {
      if (musicBusyRef.current) return;
      musicBusyRef.current = true;
      setMusicBusy(true);
      setMusicNotice(null);
      try {
        const r = await fetch("/api/integrations/music", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = (await r.json().catch(() => null)) as { error?: string; configured?: boolean } | null;
        if (!r.ok) {
          const msg =
            data?.configured === false
              ? "Life API offline"
              : normalizeStripError(r.status, data, "Control failed");
          if (r.status === 401 || r.status === 423) {
            clearPrivateMusicState();
            setMusicError(msg);
          }
          setMusicNotice(msg);
          return;
        }
        setAirplayOpen(false);
        await loadMusic();
      } catch {
        setMusicNotice("Control failed");
      } finally {
        musicBusyRef.current = false;
        setMusicBusy(false);
      }
    },
    [clearPrivateMusicState, loadMusic]
  );

  const playRandomSubsonic = useCallback(async () => {
    if (musicBusyRef.current) return;
    musicBusyRef.current = true;
    setMusicBusy(true);
    setMusicNotice(null);
    try {
      const r = await fetch("/api/music/subsonic/random", { cache: "no-store" });
      if (!r.ok) {
        const errPayload = await r.json().catch(() => null);
        const msg =
          r.status === 401 || r.status === 423
            ? normalizeStripError(r.status, errPayload, "Navidrome unavailable")
            : "Navidrome unavailable";
        if (r.status === 401 || r.status === 423) {
          clearPrivateMusicState();
          setMusicError(msg);
        }
        setMusicNotice(msg);
        return;
      }
      const list = extractSubsonicTracks(await r.json().catch(() => null));
      if (list.length === 0) {
        setMusicNotice("No tracks found");
        return;
      }
      const pick = list.find((t) => t.id !== localTrack?.id) ?? list[0];
      setLocalTrack(pick);
      setLocalPlaying(true);
      requestAnimationFrame(() => {
        if (!mountedRef.current) return;
        audioRef.current?.play().catch(() => {
          if (mountedRef.current) setLocalPlaying(false);
        });
      });
    } catch {
      setMusicNotice("Navidrome unavailable");
    } finally {
      musicBusyRef.current = false;
      setMusicBusy(false);
    }
  }, [clearPrivateMusicState, localTrack]);

  const handlePlayPause = useCallback(() => {
    if (localTrack && audioRef.current) {
      if (localPlaying) {
        audioRef.current.pause();
        setLocalPlaying(false);
      } else {
        audioRef.current.play().catch(() => setLocalPlaying(false));
        setLocalPlaying(true);
      }
      return;
    }
    void sendControl({ action: "play_pause" });
  }, [localTrack, localPlaying, sendControl]);

  const cachedDoc = useMemo(() => parseBriefingDoc(briefRes?.briefing ?? null), [briefRes]);
  const docMatchesActiveTab = briefLoadedTab === activeTab;
  const doc = docMatchesActiveTab ? cachedDoc : null;

  const lifeConfigured = briefRes?.configured === true || musicRes?.lifeConfigured === true;
  const subsonicOn = musicRes?.subsonic?.configured === true || musicRes?.subsonicConfigured === true;
  const navidromeUrl = safeExternalUrl(musicRes?.navidromeUrl, DEFAULT_NAVIDROME_URL);
  const airplayDevices = useMemo(() => extractAirPlayDevices(musicRes?.life ?? null), [musicRes]);
  const activeSpeaker = airplayDevices.find((d) => d.active)?.name ?? null;
  const musicWarning = getMusicWarning(musicRes, musicError, lifeConfigured, subsonicOn);

  const displayedTrack: TrackInfo | null = useMemo(() => {
    if (localTrack) {
      return {
        id: localTrack.id,
        title: localTrack.title,
        artist: localTrack.artist,
        album: localTrack.album,
        source: "Navidrome",
        isPlaying: localPlaying,
        streamUrl: localTrack.streamUrl,
      };
    }
    return extractTrack(musicRes?.life ?? null, musicRes?.subsonic?.nowPlaying ?? []);
  }, [localTrack, localPlaying, musicRes]);

  if (!authenticated) return null;

  const isBriefUnconfigured = briefRes !== null && briefRes.configured === false && !briefError;
  const isCompactStrip = isBriefUnconfigured && !displayedTrack && !subsonicOn && !musicWarning;
  const heading = briefingHeading(
    docMatchesActiveTab ? briefRes?.active_kind ?? doc?.kind ?? activeTab : activeTab
  );
  const freshness = docMatchesActiveTab ? formatFreshness(doc?.created_at ?? briefRes?.fetchedAt) : "";
  const weatherInfo = weather ? interpretWeather(weather.code) : null;
  const weatherLocation = weather ? formatWeatherLocation(weather) : "";

  return (
    <>
      {/* Left: Time-aware Aria Briefing (7 cols) */}
      <div
        id="unified-brief-card"
        ref={briefCardRef}
        tabIndex={-1}
        className={`bento-slot bento-brief${isCompactStrip ? " is-compact" : ""}${expanded ? " is-expanded" : ""}`}
      >
        <div className={`feed-widget glass-sm ub-card ub-brief-card${isBriefUnconfigured ? " is-unconfigured" : ""}`}>
          <div className="ub-brief-head">
            <div className="ub-brief-title-row">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="ub-accent-icon" aria-hidden="true">
                <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" />
              </svg>
              <span className="ub-kicker">{heading}</span>
              {freshness && !isBriefUnconfigured && (
                <span className="ub-badge">{freshness}</span>
              )}
              {isBriefUnconfigured && (
                <span className="ub-unconf-inline">Connect Life API in Vercel for live briefings</span>
              )}
            </div>

            {!isBriefUnconfigured && (
              <div className="ub-tabs" role="tablist" aria-label="Briefing timeframe">
                {BRIEF_TABS.map((t, idx) => (
                  <button
                    key={t.id}
                    id={`ub-tab-${t.id}`}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === t.id}
                    aria-controls="ub-brief-panel"
                    tabIndex={activeTab === t.id ? 0 : -1}
                    className={`ub-tab${activeTab === t.id ? " active" : ""}`}
                    onClick={() => handleTab(t.id)}
                    onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}

            {isBriefUnconfigured && (
              <span className="ub-pill-muted">Life API off</span>
            )}
          </div>

          {!isBriefUnconfigured && (
            <div
              id="ub-brief-panel"
              role="tabpanel"
              aria-labelledby={`ub-tab-${activeTab}`}
              aria-busy={briefLoading}
              className="ub-brief-body"
            >
              {briefError && (
                <div className="ub-status-row" role="alert">
                  <span className="ub-status-warn">
                    {doc ? `Couldn't refresh briefing (${briefError})` : `Briefing unavailable (${briefError})`}
                  </span>
                  <button
                    type="button"
                    className="ub-retry-btn"
                    disabled={briefLoading}
                    onClick={() => void loadBriefing(activeTab)}
                  >
                    Retry
                  </button>
                </div>
              )}

              {briefLoading && !doc ? (
                <span className="ub-muted">Loading briefing…</span>
              ) : !doc ? (
                !briefError && (
                  <span className="ub-muted">No {activeTab} briefing recorded yet.</span>
                )
              ) : (
                <>
                  {doc.title && <h3 className="ub-headline">{doc.title}</h3>}
                  {doc.summary && <p className="ub-summary">{doc.summary}</p>}
                  {!expanded && doc.highlights && doc.highlights.length > 0 && (
                    <ul className="ub-highlights">
                      {doc.highlights.slice(0, 3).map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                  )}
                  {expanded && doc.body_md && (
                    <div className="ub-full-md">{renderSafeBodyLines(doc.body_md)}</div>
                  )}
                  {doc.body_md && (
                    <button
                      type="button"
                      className="ub-expand-btn"
                      aria-expanded={expanded}
                      onClick={() => setExpanded((v) => !v)}
                    >
                      {expanded ? "Collapse briefing" : "Read full briefing"}
                      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ transform: expanded ? "rotate(180deg)" : undefined }}>
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right: Unified Weather + Music / Navidrome / AirPlay (5 cols) */}
      <div className={`bento-slot bento-media${isCompactStrip ? " is-compact" : ""}`}>
        <div className={`feed-widget glass-sm ub-card ub-media-card${isCompactStrip ? " is-compact" : ""}`}>
          <div className="ub-weather-row">
            <div className="ub-weather-left">
              <span className="ub-weather-icon">
                <WeatherGlyph kind={weatherInfo?.kind ?? "cloud"} />
              </span>
              {weather ? (
                <>
                  <span className="ub-temp">{weather.temp}°C</span>
                  <span
                    className="ub-weather-meta"
                    title={
                      weather.locationFallback
                        ? "Approximate default location (IP lookup unavailable)"
                        : undefined
                    }
                  >
                    {weatherLocation ? `${weatherLocation} · ` : ""}
                    {weatherInfo?.label} · {weather.windspeed} km/h
                    {weatherError ? " · Stale" : ""}
                  </span>
                </>
              ) : weatherError ? (
                <>
                  <span className="ub-muted">Weather unavailable</span>
                  <button
                    type="button"
                    className="ub-retry-btn"
                    disabled={weatherRefreshing}
                    onClick={() => void loadWeather(true)}
                  >
                    {weatherRefreshing ? "Retrying…" : "Retry"}
                  </button>
                </>
              ) : (
                <span className="ub-muted">Weather loading…</span>
              )}
            </div>

            <a
              href={navidromeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="ub-navidrome-link"
              title="Open Navidrome"
            >
              Navidrome
              <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
              </svg>
            </a>
          </div>

          <div className="ub-music-row">
            <div className="ub-track-info">
              {displayedTrack ? (
                <>
                  <span className="ub-track-title" title={displayedTrack.title}>
                    {displayedTrack.title}
                  </span>
                  <span className="ub-track-meta">
                    {displayedTrack.artist ? `${displayedTrack.artist} · ` : ""}
                    {displayedTrack.source}
                  </span>
                </>
              ) : (
                <span className="ub-track-offline">
                  {musicNotice
                    ? musicNotice
                    : lifeConfigured
                      ? "Nothing playing on Mac"
                      : "Mac Music offline"}
                </span>
              )}
            </div>

            <div className="ub-controls">
              <button
                type="button"
                className="ub-icon-btn"
                aria-label="Previous track"
                title="Previous track"
                disabled={musicBusy || (!lifeConfigured && !localTrack)}
                onClick={() => (localTrack ? void playRandomSubsonic() : void sendControl({ action: "prev" }))}
              >
                <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true">
                  <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                </svg>
              </button>
              <button
                type="button"
                className="ub-icon-btn is-primary"
                aria-label={displayedTrack?.isPlaying ? "Pause" : "Play"}
                title={displayedTrack?.isPlaying ? "Pause" : "Play"}
                disabled={musicBusy || (!lifeConfigured && !localTrack)}
                onClick={handlePlayPause}
              >
                {displayedTrack?.isPlaying ? (
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true">
                    <path d="M6 5h4v14H6zm8 0h4v14h-4z" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                className="ub-icon-btn"
                aria-label="Next track"
                title="Next track"
                disabled={musicBusy || (!lifeConfigured && !localTrack)}
                onClick={() => (localTrack ? void playRandomSubsonic() : void sendControl({ action: "next" }))}
              >
                <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true">
                  <path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z" />
                </svg>
              </button>

              {subsonicOn && (
                <button
                  type="button"
                  className="ub-icon-btn"
                  aria-label="Play random Navidrome track"
                  title="Random Navidrome track"
                  disabled={musicBusy}
                  onClick={() => void playRandomSubsonic()}
                >
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
                  </svg>
                </button>
              )}

              {airplayDevices.length > 0 && (
                <div className="ub-airplay-wrap" ref={airplayWrapRef}>
                  <button
                    type="button"
                    className={`ub-airplay-pill${activeSpeaker ? " active" : ""}`}
                    aria-expanded={airplayOpen}
                    aria-haspopup="menu"
                    aria-label="Select AirPlay speaker"
                    title="Select AirPlay speaker"
                    onClick={() => setAirplayOpen((v) => !v)}
                  >
                    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M5 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-1" />
                      <polygon points="12 15 17 21 7 21 12 15" />
                    </svg>
                    <span>{activeSpeaker ?? "AirPlay"}</span>
                  </button>
                  {airplayOpen && (
                    <div className="ub-airplay-menu" role="menu">
                      {airplayDevices.map((d) => (
                        <button
                          key={d.name}
                          type="button"
                          role="menuitem"
                          disabled={musicBusy}
                          className={`ub-airplay-opt${d.active ? " active" : ""}`}
                          onClick={() => void sendControl({ action: "airplay_select", target_device: d.name })}
                        >
                          {d.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {(musicWarning || (displayedTrack && musicNotice)) && (
            <div className="ub-status-row ub-music-status-row" role="alert">
              <span className="ub-status-warn">
                {displayedTrack && musicNotice ? musicNotice : musicWarning}
              </span>
              <button
                type="button"
                className="ub-retry-btn"
                disabled={musicBusy}
                onClick={() => {
                  setMusicNotice(null);
                  void loadMusic();
                }}
              >
                Retry
              </button>
            </div>
          )}

          {localTrack && (
            <audio
              ref={audioRef}
              src={localTrack.streamUrl}
              onEnded={() => void playRandomSubsonic()}
              onPause={() => setLocalPlaying(false)}
              onPlay={() => setLocalPlaying(true)}
              preload="none"
            />
          )}
        </div>
      </div>
    </>
  );
}
