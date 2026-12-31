"use client";

import { useState, useEffect } from "react";
import {
  fetchWeatherCached,
  formatWeatherLocation,
  interpretWeather,
  type WeatherData,
} from "@/lib/weather";
interface CalEvent { uid: string; summary: string; start: string; end: string; allDay: boolean }
interface Alarm { id: string; time: string; label: string; enabled: boolean }
interface MacMusicState {
  playing?: boolean;
  track?: { title?: string; artist?: string } | null;
  title?: string;
  artist?: string;
}
interface MusicApiFallback {
  subsonic?: {
    nowPlaying?: Array<{ title?: string; artist?: string | null }>;
  };
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

export default function GlancePanel({ showSeconds = false }: { showSeconds?: boolean }) {
  const [now, setNow] = useState(() => new Date());
  const [weather, setWeather] = useState<WeatherData | null>(null);
  const [weatherState, setWeatherState] = useState<"loading" | "ok" | "err">("loading");
  const [nextEvent, setNextEvent] = useState<CalEvent | null>(null);
  const [calState, setCalState] = useState<"ok" | "auth" | "err">("ok");
  const [nextAlarm, setNextAlarm] = useState<Alarm | null>(null);
  const [nowPlaying, setNowPlaying] = useState<string | null>(null);
  const [updated, setUpdated] = useState(() => new Date());

  // Default to minute-boundary ticks to eliminate 1Hz e-ink flicker
  useEffect(() => {
    if (showSeconds) {
      const id = setInterval(() => setNow(new Date()), 1000);
      return () => clearInterval(id);
    }
    let timeoutId: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const ms = 60_000 - (Date.now() % 60_000) + 25;
      timeoutId = setTimeout(() => {
        setNow(new Date());
        schedule();
      }, ms);
    };
    setNow(new Date());
    schedule();
    return () => clearTimeout(timeoutId);
  }, [showSeconds]);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      const [w, cal, alarms, music] = await Promise.allSettled([
        fetchWeatherCached(),
        fetch("/api/integrations/calendar", { cache: "no-store" }),
        fetch("/api/data/alarms", { cache: "no-store" }),
        fetch("/api/music/mac", { cache: "no-store" }),
      ]);
      if (cancelled) return;

      if (w.status === "fulfilled") {
        setWeather(w.value);
        setWeatherState("ok");
      } else {
        setWeatherState("err");
      }

      if (cal.status === "fulfilled") {
        if (cal.value.status === 401 || cal.value.status === 423) {
          setCalState("auth");
          setNextEvent(null);
        } else if (!cal.value.ok) {
          setCalState("err");
        } else {
          const raw = await cal.value.json().catch(() => null);
          if (cancelled) return;
          const events: CalEvent[] = Array.isArray(raw) ? raw : (raw?.events ?? []);
          setCalState("ok");
          const nowMs = Date.now();
          const upcoming =
            events.find((e) => e.allDay || Date.parse(e.end || e.start) >= nowMs) ??
            events[0] ??
            null;
          setNextEvent(upcoming);
        }
      } else {
        setCalState("err");
      }

      if (alarms.status === "fulfilled" && alarms.value.ok) {
        const raw = await alarms.value.json().catch(() => null);
        if (cancelled) return;
        const list: Alarm[] = Array.isArray(raw) ? raw : (raw?.alarms ?? []);
        const enabled = list.filter((a) => a.enabled).sort((a, b) => a.time.localeCompare(b.time));
        setNextAlarm(enabled[0] ?? null);
      }

      let playingLabel: string | null = null;
      if (music.status === "fulfilled" && music.value.ok) {
        const m = (await music.value.json().catch(() => null)) as MacMusicState | null;
        if (cancelled) return;
        const title = m?.track?.title ?? m?.title;
        const artist = m?.track?.artist ?? m?.artist;
        if (m?.playing && title) {
          playingLabel = artist ? `${title} — ${artist}` : title;
        }
      }

      if (!playingLabel) {
        try {
          const fallbackRes = await fetch("/api/integrations/music", { cache: "no-store" });
          if (fallbackRes.ok) {
            const fm = (await fallbackRes.json().catch(() => null)) as MusicApiFallback | null;
            if (cancelled) return;
            const np = fm?.subsonic?.nowPlaying?.[0];
            if (np?.title) {
              playingLabel = np.artist ? `${np.title} — ${np.artist}` : np.title;
            }
          }
        } catch {
          // Ignore fallback errors
        }
      }

      if (cancelled) return;
      setNowPlaying(playingLabel);

      setUpdated(new Date());
    };

    void load();
    const id = setInterval(() => {
      void load();
    }, 5 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  const timeStr = now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const secStr = String(now.getSeconds()).padStart(2, "0");
  const dateStr = now.toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const updStr = updated.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

  return (
    <>
      <header className="eink-header">
        <span className="eink-header-title">Glance</span>
        <span className="eink-header-meta">Updated {updStr}</span>
      </header>

      <div className="eink-glance-grid">
        <div className="eink-cell eink-cell--invert">
          <div className="eink-cell-label">Time</div>
          <div className="eink-clock">
            {timeStr}
            {showSeconds && <span className="eink-clock-sec">:{secStr}</span>}
          </div>
          <div className="eink-date">{dateStr}</div>
        </div>

        <div className="eink-cell">
          <div className="eink-cell-label">Weather</div>
          {weather ? (
            <>
              <div className="eink-big-val">
                {weather.temp}°C · {interpretWeather(weather.code).label}
              </div>
              <div className="eink-sub-val">
                {formatWeatherLocation(weather) ? `${formatWeatherLocation(weather)} · ` : ""}
                Wind {weather.windspeed} km/h
                {weatherState === "err" ? " · Stale" : ""}
              </div>
            </>
          ) : (
            <div className="eink-state">
              {weatherState === "loading" ? "Loading weather…" : "Weather unavailable"}
            </div>
          )}
        </div>

        <div className="eink-cell">
          <div className="eink-cell-label">Next event</div>
          {calState === "auth" ? (
            <div className="eink-state">Sign in at /access</div>
          ) : calState === "err" ? (
            <div className="eink-state">Calendar unavailable</div>
          ) : nextEvent ? (
            <>
              <div className="eink-big-val">{nextEvent.summary}</div>
              <div className="eink-sub-val">
                {nextEvent.allDay ? "All day" : fmtTime(nextEvent.start)}
              </div>
            </>
          ) : (
            <div className="eink-state">No upcoming events</div>
          )}
        </div>

        <div className="eink-cell">
          <div className="eink-cell-label">{nowPlaying ? "Now playing" : "Next alarm"}</div>
          {nowPlaying ? (
            <>
              <div className="eink-big-val">{nowPlaying}</div>
              {nextAlarm && (
                <div className="eink-sub-val">Alarm {nextAlarm.time}{nextAlarm.label ? ` · ${nextAlarm.label}` : ""}</div>
              )}
            </>
          ) : nextAlarm ? (
            <>
              <div className="eink-big-val">{nextAlarm.time}</div>
              <div className="eink-sub-val">{nextAlarm.label || "Alarm set"}</div>
            </>
          ) : (
            <div className="eink-state">No active alarms</div>
          )}
        </div>
      </div>
    </>
  );
}
