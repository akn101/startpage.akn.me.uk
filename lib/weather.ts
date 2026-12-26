import { getGeo } from "@/lib/geo";

export interface WeatherData {
  temp: number;
  windspeed: number;
  code: number;
  city?: string;
}

export function interpretWeather(code: number): { emoji: string; label: string; kind: string } {
  if (code === 0)  return { emoji: "☀️",  label: "Clear", kind: "clear" };
  if (code <= 2)   return { emoji: "⛅",  label: "Partly cloudy", kind: "partly" };
  if (code === 3)  return { emoji: "☁️",  label: "Overcast", kind: "cloud" };
  if (code <= 49)  return { emoji: "🌫️",  label: "Fog", kind: "fog" };
  if (code <= 57)  return { emoji: "🌦️",  label: "Drizzle", kind: "rain" };
  if (code <= 67)  return { emoji: "🌧️",  label: "Rain", kind: "rain" };
  if (code <= 77)  return { emoji: "❄️",  label: "Snow", kind: "snow" };
  if (code <= 82)  return { emoji: "🌦️",  label: "Showers", kind: "rain" };
  if (code <= 86)  return { emoji: "🌨️",  label: "Snow showers", kind: "snow" };
  if (code <= 99)  return { emoji: "⛈️",  label: "Thunderstorm", kind: "storm" };
  return { emoji: "🌡️", label: "Unknown", kind: "cloud" };
}

const WEATHER_TTL_MS = 15 * 60 * 1000;
let _weatherPromise: Promise<WeatherData> | null = null;
let _weatherFetchedAt = 0;

export function fetchWeatherCached(): Promise<WeatherData> {
  const now = Date.now();
  if (_weatherPromise && now - _weatherFetchedAt < WEATHER_TTL_MS) {
    return _weatherPromise;
  }
  _weatherFetchedAt = now;
  _weatherPromise = (async () => {
    const geo = await getGeo();
    const res = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${geo.latitude}&longitude=${geo.longitude}&current=temperature_2m,weathercode,windspeed_10m&temperature_unit=celsius`
    );
    if (!res.ok) throw new Error(`Weather HTTP ${res.status}`);
    const data = await res.json();
    return {
      temp: Math.round(data.current.temperature_2m),
      windspeed: Math.round(data.current.windspeed_10m),
      code: data.current.weathercode,
      city: geo.city,
    };
  })().catch((err) => {
    _weatherPromise = null;
    _weatherFetchedAt = 0;
    throw err;
  });
  return _weatherPromise;
}
