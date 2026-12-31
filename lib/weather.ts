import {
  DEFAULT_GEO,
  fetchJsonWithTimeout,
  getGeo,
  isValidCoords,
  sanitiseCity,
  type GeoResult,
  type GetGeoOptions,
} from "@/lib/geo";

export interface WeatherData {
  temp: number;
  windspeed: number;
  code: number;
  city?: string;
  locationFallback?: boolean;
  fetchedAt?: number;
}

export const WEATHER_TTL_MS = 15 * 60 * 1000;
export const WEATHER_TIMEOUT_MS = 6000;

export function interpretWeather(code: number): { emoji: string; label: string; kind: string } {
  if (!Number.isFinite(code) || code < 0 || code > 99) {
    return { emoji: "🌡️", label: "Unknown", kind: "cloud" };
  }
  if (code === 0)  return { emoji: "☀️",  label: "Clear", kind: "clear" };
  if (code <= 2)   return { emoji: "⛅",  label: "Partly cloudy", kind: "partly" };
  if (code === 3)  return { emoji: "☁️",  label: "Overcast", kind: "cloud" };
  if (code <= 49)  return { emoji: "🌫️",  label: "Fog", kind: "fog" };
  if (code <= 57)  return { emoji: "🌦️",  label: "Drizzle", kind: "rain" };
  if (code <= 67)  return { emoji: "🌧️",  label: "Rain", kind: "rain" };
  if (code <= 77)  return { emoji: "❄️",  label: "Snow", kind: "snow" };
  if (code <= 82)  return { emoji: "🌦️",  label: "Showers", kind: "rain" };
  if (code <= 86)  return { emoji: "🌨️",  label: "Snow showers", kind: "snow" };
  return { emoji: "⛈️",  label: "Thunderstorm", kind: "storm" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseOpenMeteoCurrent(
  raw: unknown,
  geo: GeoResult,
  fetchedAt = Date.now()
): WeatherData {
  if (!isRecord(raw) || !isRecord(raw.current)) {
    throw new Error("Invalid weather payload");
  }
  const current = raw.current;
  const temp = current.temperature_2m;
  const wind = current.windspeed_10m;
  const code = current.weathercode ?? current.weather_code;

  if (typeof temp !== "number" || !Number.isFinite(temp) || temp < -95 || temp > 65) {
    throw new Error("Invalid weather payload");
  }
  if (typeof wind !== "number" || !Number.isFinite(wind) || wind < 0 || wind > 450) {
    throw new Error("Invalid weather payload");
  }
  if (typeof code !== "number" || !Number.isFinite(code) || code < 0 || code > 99) {
    throw new Error("Invalid weather payload");
  }

  return {
    temp: Math.round(temp),
    windspeed: Math.round(wind),
    code: Math.round(code),
    city: sanitiseCity(geo.city),
    locationFallback: Boolean(geo.fallback),
    fetchedAt,
  };
}

export function formatWeatherLocation(
  weather: Pick<WeatherData, "city" | "locationFallback">
): string {
  const city = sanitiseCity(weather.city);
  if (city) return city;
  if (weather.locationFallback) return "London (default)";
  return "";
}

export function formatWeatherUpdated(fetchedAt?: number): string {
  if (typeof fetchedAt !== "number" || !Number.isFinite(fetchedAt) || fetchedAt <= 0) {
    return "";
  }
  const d = new Date(fetchedAt);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

let _weatherPromise: Promise<WeatherData> | null = null;
let _weatherFetchedAt = 0;

export function clearWeatherCache(): void {
  _weatherPromise = null;
  _weatherFetchedAt = 0;
}

export interface FetchWeatherOptions {
  force?: boolean;
  fetchImpl?: typeof fetch;
  getGeoImpl?: (opts?: GetGeoOptions) => Promise<GeoResult>;
  timeoutMs?: number;
}

export function fetchWeatherCached(opts: FetchWeatherOptions = {}): Promise<WeatherData> {
  const {
    force = false,
    fetchImpl = fetch,
    getGeoImpl = getGeo,
    timeoutMs = WEATHER_TIMEOUT_MS,
  } = opts;
  const now = Date.now();
  if (!force && _weatherPromise && now - _weatherFetchedAt < WEATHER_TTL_MS) {
    return _weatherPromise;
  }

  _weatherFetchedAt = now;
  const task: Promise<WeatherData> = (async () => {
    const rawGeo = await getGeoImpl(force ? { force: true } : undefined);
    const geo: GeoResult =
      rawGeo && isValidCoords(rawGeo.latitude, rawGeo.longitude)
        ? rawGeo
        : { ...DEFAULT_GEO };
    const url =
      `https://api.open-meteo.com/v1/forecast` +
      `?latitude=${encodeURIComponent(String(geo.latitude))}` +
      `&longitude=${encodeURIComponent(String(geo.longitude))}` +
      `&current=temperature_2m,weathercode,windspeed_10m&temperature_unit=celsius`;
    const data = await fetchJsonWithTimeout(url, { timeoutMs, fetchImpl });
    return parseOpenMeteoCurrent(data, geo, Date.now());
  })()
    .then((result) => {
      if (_weatherPromise === task) {
        _weatherFetchedAt = Date.now();
      }
      return result;
    })
    .catch((err) => {
      if (_weatherPromise === task) {
        _weatherPromise = null;
        _weatherFetchedAt = 0;
      }
      throw err;
    });

  _weatherPromise = task;
  return task;
}
