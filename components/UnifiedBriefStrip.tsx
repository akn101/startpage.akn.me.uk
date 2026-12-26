"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { fetchWeatherCached, interpretWeather, WeatherData } from "@/lib/weather";

type BriefingTab = "morning" | "midday" | "evening" | "weekly";

interface BriefingDoc {
  id?: string;
  kind?: string;
  title?: string;
  summary?: string;
  highlights?: string[];
  body_md?: string;
  created_at?: string;
}

interface BriefingApiResponse {
  configured: boolean;
  ok?: boolean;
  active_kind?: string | null;
  briefing?: Record<string, unknown> | null;
  recent?: unknown[];
  error?: string;
  fetchedAt?: string;
}

interface TrackInfo {
  id?: string;
  title: string;
  artist: string | null;
  album: string | null;
  source: string;
  isPlaying: boolean;
  streamUrl?: string | null;
}

interface AirPlayDevice {
  name: string;
  active: boolean;
}

interface SubsonicTrack {
  id: string;
  title: string;
  artist: string | null;
  album: string | null;
  coverUrl: string | null;
  streamUrl: string;
  duration: number | null;
}

interface MusicApiResponse {
  configured: boolean;
  lifeConfigured?: boolean;
  subsonicConfigured?: boolean;
  navidromeUrl?: string;
  life?: Record<string, unknown> | null;
  lifeError?: boolean;
  subsonic?: {
    configured: boolean;
    nowPlaying: SubsonicTrack[];
    random: SubsonicTrack[];
    error?: boolean;
  };
  fetchedAt?: string;
}

const DEFAULT_NAVIDROME_URL = "https://cloud.akn.me.uk/music";
const BRIEF_TABS: { id: BriefingTab; label: string }[] = [
  { id: "morning", label: "Morning" },
  { id: "midday", label: "Midday" },
  { id: "evening", label: "Evening" },
  { id: "weekly", label: "Weekly" },
];

function localSlotKind(hour = new Date().getHours()): "morning" | "midday" | "evening" {
  if (hour >= 5 && hour < 13) return "morning";
  if (hour >= 13 && hour < 18) return "midday";
  return "evening";
}

function briefingHeading(kind: string | null | undefined): string {
  const k = (kind ?? "").toLowerCase();
  if (k === "morning") return "Morning Briefing";
  if (k === "midday") return "Midday Pulse";
  if (k === "evening") return "Evening Recap";
  if (k === "weekly") return "Weekly Digest";
  const slot = localSlotKind();
  if (slot === "morning") return "Morning Briefing";
  if (slot === "midday") return "Midday Pulse";
  return "Evening Recap";
}

function formatFreshness(iso?: string): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60_000));
  if (diffMin < 2) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const d = new Date(ts);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function parseBriefingDoc(raw: Record<string, unknown> | null | undefined): BriefingDoc | null {
  if (!raw || typeof raw !== "object") return null;
  const title =
    (typeof raw.title === "string" && raw.title.trim()) ||
    (typeof raw.headline === "string" && raw.headline.trim()) ||
    undefined;
  const summary =
    (typeof raw.summary === "string" && raw.summary.trim()) ||
    (typeof raw.tldr === "string" && raw.tldr.trim()) ||
    (typeof raw.excerpt === "string" && raw.excerpt.trim()) ||
    undefined;
  const rawHighlights = Array.isArray(raw.highlights)
    ? raw.highlights
    : Array.isArray(raw.bullets)
      ? raw.bullets
      : [];
  const highlights = rawHighlights
    .map((h) => (typeof h === "string" ? h.trim() : ""))
    .filter(Boolean)
    .slice(0, 6);
  const body_md =
    (typeof raw.body_md === "string" && raw.body_md.trim()) ||
    (typeof raw.body === "string" && raw.body.trim()) ||
    (typeof raw.markdown === "string" && raw.markdown.trim()) ||
    (typeof raw.content === "string" && raw.content.trim()) ||
    undefined;
  const created_at =
    (typeof raw.created_at === "string" && raw.created_at) ||
    (typeof raw.generated_at === "string" && raw.generated_at) ||
    (typeof raw.updated_at === "string" && raw.updated_at) ||
    (typeof raw.date === "string" && raw.date) ||
    undefined;
  const kind = typeof raw.kind === "string" ? raw.kind : undefined;
  const id = typeof raw.id === "string" ? raw.id : undefined;

  if (!title && !summary && highlights.length === 0 && !body_md) return null;
  return { id, kind, title, summary, highlights, body_md, created_at };
}

function extractTrack(life: Record<string, unknown> | null | undefined, subNp: SubsonicTrack[]): TrackInfo | null {
  const candidates: { obj: Record<string, unknown>; source: string }[] = [];
  if (life) {
    if (life.now_playing && typeof life.now_playing === "object") {
      candidates.push({ obj: life.now_playing as Record<string, unknown>, source: "Mac" });
    }
    if (life.nowPlaying && typeof life.nowPlaying === "object") {
      candidates.push({ obj: life.nowPlaying as Record<string, unknown>, source: "Mac" });
    }
    const mac = life.mac && typeof life.mac === "object" ? (life.mac as Record<string, unknown>) : null;
    if (mac?.now_playing && typeof mac.now_playing === "object") {
      candidates.push({ obj: mac.now_playing as Record<string, unknown>, source: "Mac" });
    }
    if (mac?.title && typeof mac.title === "string") {
      candidates.push({ obj: mac, source: "Mac" });
    }
    const am = life.apple_music && typeof life.apple_music === "object" ? (life.apple_music as Record<string, unknown>) : null;
    if (am?.now_playing && typeof am.now_playing === "object") {
      candidates.push({ obj: am.now_playing as Record<string, unknown>, source: "Apple Music" });
    }
    if (am?.title && typeof am.title === "string") {
      candidates.push({ obj: am, source: "Apple Music" });
    }
    const navi = life.navidrome && typeof life.navidrome === "object" ? (life.navidrome as Record<string, unknown>) : null;
    if (navi?.now_playing && typeof navi.now_playing === "object") {
      candidates.push({ obj: navi.now_playing as Record<string, unknown>, source: "Navidrome" });
    }
    if (navi?.title && typeof navi.title === "string") {
      candidates.push({ obj: navi, source: "Navidrome" });
    }
  }

  for (const { obj, source } of candidates) {
    const title = typeof obj.title === "string" ? obj.title.trim() : typeof obj.name === "string" ? obj.name.trim() : "";
    if (!title) continue;
    const artist = typeof obj.artist === "string" && obj.artist.trim() ? obj.artist.trim() : null;
    const album = typeof obj.album === "string" && obj.album.trim() ? obj.album.trim() : null;
    const src = typeof obj.source === "string" && obj.source.trim() ? obj.source.trim() : source;
    const isPlaying =
      obj.is_playing === true ||
      obj.playing === true ||
      (typeof obj.state === "string" && obj.state.toLowerCase() === "playing");
    return { title, artist, album, source: src, isPlaying };
  }

  if (subNp.length > 0) {
    const t = subNp[0];
    return {
      id: t.id,
      title: t.title,
      artist: t.artist,
      album: t.album,
      source: "Navidrome",
      isPlaying: true,
      streamUrl: t.streamUrl,
    };
  }
  return null;
}

function extractAirPlayDevices(life: Record<string, unknown> | null | undefined): AirPlayDevice[] {
  if (!life) return [];
  const rawList = Array.isArray(life.airplay_devices)
    ? life.airplay_devices
    : Array.isArray(life.airplayDevices)
      ? life.airplayDevices
      : Array.isArray(life.devices)
        ? life.devices
        : [];
  const out: AirPlayDevice[] = [];
  for (const item of rawList) {
    if (typeof item === "string" && item.trim()) {
      out.push({ name: item.trim(), active: false });
    } else if (item && typeof item === "object") {
      const o = item as Record<string, unknown>;
      const name = typeof o.name === "string" ? o.name.trim() : "";
      if (!name) continue;
      out.push({ name, active: o.active === true || o.selected === true });
    }
  }
  return out;
}

function renderSafeBodyLines(md: string) {
  const lines = md.split(/\r?\n/);
  const blocks: { kind: "heading" | "list" | "p"; text?: string; items?: string[] }[] = [];
  let listBuf: string[] = [];

  const flushList = () => {
    if (listBuf.length > 0) {
      blocks.push({ kind: "list", items: listBuf });
      listBuf = [];
    }
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      flushList();
      continue;
    }
    if (/^#{1,4}\s+/.test(line)) {
      flushList();
      blocks.push({ kind: "heading", text: line.replace(/^#{1,4}\s+/, "") });
      continue;
    }
    if (/^[-*•]\s+/.test(line)) {
      listBuf.push(line.replace(/^[-*•]\s+/, ""));
      continue;
    }
    flushList();
    blocks.push({ kind: "p", text: line });
  }
  flushList();

  return blocks.map((b, i) => {
    if (b.kind === "heading") {
      return (
        <h4 key={i} className="ub-md-heading">
          {b.text}
        </h4>
      );
    }
    if (b.kind === "list" && b.items) {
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
  const audioRef = useRef<HTMLAudioElement>(null);

  const [activeTab, setActiveTab] = useState<BriefingTab>(() => localSlotKind());
  const activeTabRef = useRef<BriefingTab>(activeTab);
  activeTabRef.current = activeTab;
  const [briefRes, setBriefRes] = useState<BriefingApiResponse | null>(null);
  const [briefLoading, setBriefLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const [weather, setWeather] = useState<WeatherData | null>(null);

  const [musicRes, setMusicRes] = useState<MusicApiResponse | null>(null);
  const [musicBusy, setMusicBusy] = useState(false);
  const [musicNotice, setMusicNotice] = useState<string | null>(null);
  const [airplayOpen, setAirplayOpen] = useState(false);
  const [localTrack, setLocalTrack] = useState<SubsonicTrack | null>(null);
  const [localPlaying, setLocalPlaying] = useState(false);

  const loadBriefing = useCallback(async (kind: string) => {
    setBriefLoading(true);
    try {
      const r = await fetch(`/api/integrations/briefing?kind=${encodeURIComponent(kind)}`, {
        cache: "no-store",
      });
      if (!r.ok) {
        setBriefRes({ configured: true, ok: false, error: `HTTP ${r.status}` });
        return;
      }
      const data = (await r.json()) as BriefingApiResponse;
      setBriefRes(data);
      if (kind === "auto" && data.active_kind) {
        const ak = data.active_kind.toLowerCase();
        if (ak === "morning" || ak === "midday" || ak === "evening" || ak === "weekly") {
          setActiveTab(ak);
        }
      }
    } catch {
      setBriefRes({ configured: true, ok: false, error: "Network error" });
    } finally {
      setBriefLoading(false);
    }
  }, []);

  const loadMusic = useCallback(async () => {
    try {
      const r = await fetch("/api/integrations/music", { cache: "no-store" });
      if (!r.ok) return;
      const data = (await r.json()) as MusicApiResponse;
      setMusicRes(data);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    loadBriefing("auto");
    loadMusic();
    fetchWeatherCached().then(setWeather).catch(() => {});

    const onRefresh = () => {
      loadBriefing(activeTabRef.current);
      loadMusic();
      fetchWeatherCached().then(setWeather).catch(() => {});
    };
    const onRefreshMusic = () => loadMusic();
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
      window.removeEventListener("refreshData", onRefresh);
      window.removeEventListener("refreshMusic", onRefreshMusic);
      window.removeEventListener("openLatestBriefing", onOpenBrief);
      window.removeEventListener("openAirplayPicker", onOpenAirplay);
    };
  }, [authenticated, loadBriefing, loadMusic]);

  const handleTab = useCallback(
    (tab: BriefingTab) => {
      setActiveTab(tab);
      setExpanded(false);
      loadBriefing(tab);
    },
    [loadBriefing]
  );

  const sendControl = useCallback(
    async (payload: { action: "play_pause" | "next" | "prev" | "volume_set" | "airplay_select"; value?: number; target_device?: string }) => {
      setMusicBusy(true);
      setMusicNotice(null);
      try {
        const r = await fetch("/api/integrations/music", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = (await r.json().catch(() => ({}))) as { error?: string; configured?: boolean };
        if (!r.ok) {
          setMusicNotice(data.configured === false ? "Life API offline" : data.error ?? `HTTP ${r.status}`);
          return;
        }
        setAirplayOpen(false);
        await loadMusic();
      } catch {
        setMusicNotice("Control failed");
      } finally {
        setMusicBusy(false);
      }
    },
    [loadMusic]
  );

  const playRandomSubsonic = useCallback(async () => {
    setMusicBusy(true);
    setMusicNotice(null);
    try {
      const r = await fetch("/api/music/subsonic/random", { cache: "no-store" });
      if (!r.ok) {
        setMusicNotice("Navidrome unavailable");
        return;
      }
      const list = (await r.json()) as SubsonicTrack[];
      if (!Array.isArray(list) || list.length === 0) {
        setMusicNotice("No tracks found");
        return;
      }
      const pick = list.find((t) => t.id !== localTrack?.id) ?? list[0];
      setLocalTrack(pick);
      setLocalPlaying(true);
      requestAnimationFrame(() => {
        audioRef.current?.play().catch(() => setLocalPlaying(false));
      });
    } catch {
      setMusicNotice("Navidrome unavailable");
    } finally {
      setMusicBusy(false);
    }
  }, [localTrack]);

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
    sendControl({ action: "play_pause" });
  }, [localTrack, localPlaying, sendControl]);

  const doc = useMemo(() => parseBriefingDoc(briefRes?.briefing ?? null), [briefRes]);
  const lifeConfigured = briefRes?.configured === true || musicRes?.lifeConfigured === true;
  const subsonicOn = musicRes?.subsonic?.configured === true || musicRes?.subsonicConfigured === true;
  const navidromeUrl = musicRes?.navidromeUrl ?? DEFAULT_NAVIDROME_URL;
  const airplayDevices = useMemo(() => extractAirPlayDevices(musicRes?.life ?? null), [musicRes]);
  const activeSpeaker = airplayDevices.find((d) => d.active)?.name ?? null;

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

  const isBriefUnconfigured = briefRes !== null && briefRes.configured === false;
  const isCompactStrip = isBriefUnconfigured && !displayedTrack && !subsonicOn;
  const heading = briefingHeading(briefRes?.active_kind ?? doc?.kind ?? activeTab);
  const freshness = formatFreshness(doc?.created_at ?? briefRes?.fetchedAt);
  const weatherInfo = weather ? interpretWeather(weather.code) : null;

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
                {BRIEF_TABS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === t.id}
                    className={`ub-tab${activeTab === t.id ? " active" : ""}`}
                    onClick={() => handleTab(t.id)}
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
            <div className="ub-brief-body">
              {briefLoading && !doc ? (
                <span className="ub-muted">Loading briefing…</span>
              ) : briefRes?.ok === false ? (
                <span className="ub-muted">Briefing unavailable ({briefRes.error ?? "upstream error"})</span>
              ) : !doc ? (
                <span className="ub-muted">No {activeTab} briefing recorded yet.</span>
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
                  <span className="ub-weather-meta">
                    {weather.city ? `${weather.city} · ` : ""}
                    {weatherInfo?.label} · {weather.windspeed} km/h
                  </span>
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
                onClick={() => (localTrack ? playRandomSubsonic() : sendControl({ action: "prev" }))}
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
                onClick={() => (localTrack ? playRandomSubsonic() : sendControl({ action: "next" }))}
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
                  onClick={playRandomSubsonic}
                >
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
                  </svg>
                </button>
              )}

              {airplayDevices.length > 0 && (
                <div className="ub-airplay-wrap">
                  <button
                    type="button"
                    className={`ub-airplay-pill${activeSpeaker ? " active" : ""}`}
                    aria-expanded={airplayOpen}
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
                          className={`ub-airplay-opt${d.active ? " active" : ""}`}
                          onClick={() => sendControl({ action: "airplay_select", target_device: d.name })}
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

          {localTrack && (
            <audio
              ref={audioRef}
              src={localTrack.streamUrl}
              onEnded={playRandomSubsonic}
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
