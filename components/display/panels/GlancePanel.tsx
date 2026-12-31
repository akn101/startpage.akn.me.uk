"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useAuth } from "@/context/AuthContext";
import type { CalEvent } from "@/lib/calendar-widget";
import {
  extractMacPlayingLabel,
  extractNextAlarm,
  extractSubsonicPlayingLabel,
  fetchPanelJson,
  formatClockTime,
  formatDisplayEventWhen,
  formatUpdatedAt,
  isDisplayAbortError,
  selectNextDisplayEvent,
  type DisplayAlarm,
} from "@/lib/display-panels";
import {
  fetchWeatherCached,
  formatWeatherLocation,
  interpretWeather,
  type WeatherData,
} from "@/lib/weather";

export default function GlancePanel({ showSeconds = false }: { showSeconds?: boolean }) {
  const { authenticated } = useAuth();
  const [now, setNow] = useState(() => new Date());
  const [weather, setWeather] = useState<WeatherData | null>(null);
  const [weatherState, setWeatherState] = useState<"loading" | "ok" | "err">("loading");
  const [nextEvent, setNextEvent] = useState<CalEvent | null>(null);
  const [calState, setCalState] = useState<"loading" | "ok" | "auth" | "err">("auth");
  const [nextAlarm, setNextAlarm] = useState<DisplayAlarm | null>(null);
  const [alarmLoaded, setAlarmLoaded] = useState(false);
  const [alarmErr, setAlarmErr] = useState(false);
  const [nowPlaying, setNowPlaying] = useState<string | null>(null);
  const [updated, setUpdated] = useState<Date | null>(null);

  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const load = useCallback(
    async (force = false) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++seqRef.current;

      if (!authenticated) {
        setCalState("auth");
        setNextEvent(null);
        setNextAlarm(null);
        setAlarmLoaded(false);
        setAlarmErr(false);
        setNowPlaying(null);
      } else {
        setCalState((prev) => (prev === "auth" ? "loading" : prev));
      }

      const [wRes, calRes, alarmRes, musicRes] = await Promise.allSettled([
        fetchWeatherCached({ force }),
        authenticated
          ? fetchPanelJson("/api/integrations/calendar", { signal: controller.signal })
          : Promise.resolve(null),
        authenticated
          ? fetchPanelJson("/api/data/alarms", { signal: controller.signal })
          : Promise.resolve(null),
        authenticated
          ? fetchPanelJson("/api/music/mac", { signal: controller.signal })
          : Promise.resolve(null),
      ]);

      if (!mountedRef.current || seq !== seqRef.current || controller.signal.aborted) return;

      if (wRes.status === "fulfilled") {
        setWeather(wRes.value);
        setWeatherState("ok");
      } else {
        setWeatherState("err");
      }

      if (authenticated) {
        if (calRes.status === "fulfilled" && calRes.value) {
          if (calRes.value.kind === "auth") {
            setCalState("auth");
            setNextEvent(null);
          } else if (calRes.value.kind === "error") {
            setCalState("err");
          } else {
            setNextEvent(selectNextDisplayEvent(calRes.value.data));
            setCalState("ok");
          }
        } else if (calRes.status === "rejected" && !isDisplayAbortError(calRes.reason)) {
          setCalState("err");
        }

        if (alarmRes.status === "fulfilled" && alarmRes.value) {
          if (alarmRes.value.kind === "auth") {
            setNextAlarm(null);
            setAlarmLoaded(true);
            setAlarmErr(false);
          } else if (alarmRes.value.kind === "error") {
            setAlarmLoaded(true);
            setAlarmErr(true);
          } else {
            setNextAlarm(extractNextAlarm(alarmRes.value.data));
            setAlarmLoaded(true);
            setAlarmErr(false);
          }
        } else if (alarmRes.status === "rejected" && !isDisplayAbortError(alarmRes.reason)) {
          setAlarmLoaded(true);
          setAlarmErr(true);
        }

        let playingLabel: string | null = null;
        let macAuthBlocked = false;
        if (musicRes.status === "fulfilled" && musicRes.value) {
          if (musicRes.value.kind === "auth") {
            macAuthBlocked = true;
          } else if (musicRes.value.kind === "ok") {
            playingLabel = extractMacPlayingLabel(musicRes.value.data);
          }
        }

        if (!playingLabel && !macAuthBlocked) {
          try {
            const fallback = await fetchPanelJson("/api/integrations/music", {
              signal: controller.signal,
            });
            if (!mountedRef.current || seq !== seqRef.current || controller.signal.aborted) return;
            if (fallback.kind === "ok") {
              playingLabel = extractSubsonicPlayingLabel(fallback.data);
            }
          } catch (err) {
            if (isDisplayAbortError(err)) return;
          }
        }

        if (!mountedRef.current || seq !== seqRef.current || controller.signal.aborted) return;
        setNowPlaying(playingLabel);
      }

      setUpdated(new Date());
    },
    [authenticated]
  );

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
    mountedRef.current = true;
    void load(false);
    const id = setInterval(() => {
      void load(false);
    }, 5 * 60 * 1000);
    const onRefresh = () => void load(true);
    window.addEventListener("refreshData", onRefresh);
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      clearInterval(id);
      window.removeEventListener("refreshData", onRefresh);
    };
  }, [load]);

  const timeStr = formatClockTime(now);
  const secStr = String(now.getSeconds()).padStart(2, "0");
  const dateStr = now.toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const updStr = formatUpdatedAt(updated);
  const nextEventWhen = nextEvent ? formatDisplayEventWhen(nextEvent, now) : "";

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
          ) : weatherState === "loading" ? (
            <div className="eink-state">Loading weather…</div>
          ) : (
            <div className="eink-state-row">
              <span className="eink-state">Weather unavailable</span>
              <button type="button" className="eink-retry-btn" onClick={() => void load(true)}>
                Retry
              </button>
            </div>
          )}
        </div>

        <div className="eink-cell">
          <div className="eink-cell-label">
            Next event
            {calState === "err" && nextEvent ? <span className="eink-stale-note"> · Stale</span> : null}
          </div>
          {calState === "auth" ? (
            <div className="eink-state">Sign in at /access</div>
          ) : calState === "loading" && !nextEvent ? (
            <div className="eink-state">Loading calendar…</div>
          ) : calState === "err" && !nextEvent ? (
            <div className="eink-state-row">
              <span className="eink-state">Calendar unavailable</span>
              <button type="button" className="eink-retry-btn" onClick={() => void load(true)}>
                Retry
              </button>
            </div>
          ) : nextEvent ? (
            <>
              <div className="eink-big-val">{nextEvent.summary}</div>
              {nextEventWhen && <div className="eink-sub-val">{nextEventWhen}</div>}
            </>
          ) : (
            <div className="eink-state">No upcoming events</div>
          )}
        </div>

        <div className="eink-cell">
          <div className="eink-cell-label">
            {nowPlaying ? "Now playing" : "Next alarm"}
            {alarmErr && nextAlarm ? <span className="eink-stale-note"> · Stale</span> : null}
          </div>
          {!authenticated ? (
            <div className="eink-state">Sign in at /access</div>
          ) : nowPlaying ? (
            <>
              <div className="eink-big-val">{nowPlaying}</div>
              {nextAlarm && (
                <div className="eink-sub-val">
                  Alarm {nextAlarm.time}
                  {nextAlarm.label ? ` · ${nextAlarm.label}` : ""}
                </div>
              )}
            </>
          ) : nextAlarm ? (
            <>
              <div className="eink-big-val">{nextAlarm.time}</div>
              <div className="eink-sub-val">{nextAlarm.label || "Alarm set"}</div>
            </>
          ) : alarmErr ? (
            <div className="eink-state-row">
              <span className="eink-state">Alarms unavailable</span>
              <button type="button" className="eink-retry-btn" onClick={() => void load(true)}>
                Retry
              </button>
            </div>
          ) : !alarmLoaded ? (
            <div className="eink-state">Loading…</div>
          ) : (
            <div className="eink-state">No active alarms</div>
          )}
        </div>
      </div>
    </>
  );
}
