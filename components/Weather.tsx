"use client";

import { useEffect, useState } from "react";
import { fetchWeatherCached, interpretWeather, WeatherData } from "@/lib/weather";

export default function Weather() {
  const [weather, setWeather] = useState<WeatherData | null>(null);

  useEffect(() => {
    fetchWeatherCached().then(setWeather).catch(() => {});
  }, []);

  if (!weather) return (
    <div className="weather-widget glass-sm">
      <span className="weather-loading">loading…</span>
    </div>
  );

  const { emoji, label } = interpretWeather(weather.code);

  return (
    <div className="weather-widget glass-sm">
      <span className="weather-emoji">{emoji}</span>
      <div className="weather-info">
        <span className="weather-temp">{weather.temp}°C</span>
        <span className="weather-meta">
          {weather.city ? `${weather.city} · ` : ""}{label} · {weather.windspeed} km/h
        </span>
      </div>
    </div>
  );
}
