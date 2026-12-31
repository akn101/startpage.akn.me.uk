"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchWeatherCached,
  formatWeatherLocation,
  formatWeatherUpdated,
  interpretWeather,
  type WeatherData,
} from "@/lib/weather";

export default function Weather() {
  const [weather, setWeather] = useState<WeatherData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const seqRef = useRef(0);

  const load = useCallback(async (force = false) => {
    const seq = ++seqRef.current;
    if (force) {
      setRefreshing(true);
    }
    try {
      const data = await fetchWeatherCached(force ? { force: true } : undefined);
      if (!mountedRef.current || seq !== seqRef.current) return;
      setWeather(data);
      setError(null);
    } catch {
      if (!mountedRef.current || seq !== seqRef.current) return;
      setError("Weather unavailable");
    } finally {
      if (mountedRef.current && seq === seqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load(false);
    const onRefresh = () => {
      void load(false);
    };
    window.addEventListener("refreshData", onRefresh);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("refreshData", onRefresh);
    };
  }, [load]);

  if (!weather) {
    return (
      <div className="weather-widget glass-sm" role="status" aria-live="polite">
        {loading && !error ? (
          <span className="weather-loading">Loading weather…</span>
        ) : (
          <div className="weather-error-row">
            <span className="weather-error">{error ?? "Weather unavailable"}</span>
            <button
              type="button"
              className="weather-retry-btn"
              onClick={() => void load(true)}
              disabled={refreshing}
              aria-label="Retry loading weather"
            >
              {refreshing ? "Retrying…" : "Retry"}
            </button>
          </div>
        )}
      </div>
    );
  }

  const { emoji, label } = interpretWeather(weather.code);
  const location = formatWeatherLocation(weather);
  const updated = formatWeatherUpdated(weather.fetchedAt);
  const titleParts = [
    location && weather.locationFallback ? "Approximate default location (IP lookup unavailable)" : "",
    updated ? `Updated ${updated}` : "",
  ].filter(Boolean);

  return (
    <div
      className="weather-widget glass-sm"
      title={titleParts.length > 0 ? titleParts.join(" · ") : undefined}
    >
      <span className="weather-emoji" aria-hidden="true">{emoji}</span>
      <div className="weather-info">
        <span className="weather-temp">{weather.temp}°C</span>
        <span className="weather-meta">
          {location ? `${location} · ` : ""}{label} · {weather.windspeed} km/h
        </span>
        {error && (
          <span className="weather-stale-note" role="status">
            Couldn&apos;t refresh
          </span>
        )}
      </div>
      <button
        type="button"
        className={`weather-refresh-btn${error ? " is-error" : ""}`}
        onClick={() => void load(true)}
        disabled={refreshing}
        aria-label={error ? "Retry refreshing weather" : "Refresh weather"}
        title={error ? "Couldn't refresh weather — click to retry" : "Refresh weather"}
      >
        {refreshing ? "…" : "↻"}
      </button>
    </div>
  );
}
