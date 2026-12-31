import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_GEO,
  GEO_FALLBACK_TTL_MS,
  GEO_FALLBACK_URL,
  GEO_PRIMARY_URL,
  GEO_TTL_MS,
  clearGeoCache,
  fetchJsonWithTimeout,
  getGeo,
  parseGeoPayload,
  sanitiseCity,
} from "@/lib/geo";
import {
  WEATHER_TTL_MS,
  clearWeatherCache,
  fetchWeatherCached,
  formatWeatherLocation,
  formatWeatherUpdated,
  interpretWeather,
  parseOpenMeteoCurrent,
} from "@/lib/weather";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("geo parsing and caching", () => {
  beforeEach(() => {
    clearGeoCache();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("validates coordinates, rejects HTTP-200 error objects, and sanitises city names", () => {
    expect(
      parseGeoPayload({ latitude: 51.5074, longitude: -0.1278, city: "  London\n\tEast  " })
    ).toEqual({
      latitude: 51.5074,
      longitude: -0.1278,
      city: "London East",
      fallback: false,
    });

    expect(parseGeoPayload({ success: true, latitude: 22.5431, longitude: 114.0579, city: "Shenzhen" })).toEqual({
      latitude: 22.5431,
      longitude: 114.0579,
      city: "Shenzhen",
      fallback: false,
    });

    expect(parseGeoPayload({ error: true, reason: "RateLimited", latitude: 51.5, longitude: -0.12 })).toBeNull();
    expect(parseGeoPayload({ success: false, message: "Invalid IP", latitude: 51.5, longitude: -0.12 })).toBeNull();
    expect(parseGeoPayload({ latitude: "51.5", longitude: -0.12, city: "London" })).toBeNull();
    expect(parseGeoPayload({ latitude: 91, longitude: 0, city: "North" })).toBeNull();
    expect(parseGeoPayload({ latitude: 0, longitude: -181, city: "West" })).toBeNull();
    expect(parseGeoPayload({ latitude: Number.NaN, longitude: 0, city: "Bad" })).toBeNull();
    expect(parseGeoPayload(null)).toBeNull();
    expect(sanitiseCity("x".repeat(80)).length).toBe(60);
  });

  it("falls back from ipapi.co HTTP-200 error payloads to ipwho.is and caches within TTL", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const target = String(url);
      if (target === GEO_PRIMARY_URL) {
        return jsonResponse({ error: true, reason: "RateLimited" }, 200);
      }
      if (target === GEO_FALLBACK_URL) {
        return jsonResponse({ success: true, latitude: 22.3193, longitude: 114.1694, city: "Hong Kong" });
      }
      throw new Error(`Unexpected URL ${target}`);
    });

    const first = await getGeo({ fetchImpl: fetchMock });
    const second = await getGeo({ fetchImpl: fetchMock });
    expect(first).toEqual({
      latitude: 22.3193,
      longitude: 114.1694,
      city: "Hong Kong",
      fallback: false,
    });
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("uses short fallback TTL when both providers fail and recovers after expiry or force", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T15:00:00Z"));

    let fail = true;
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (fail) return jsonResponse({ error: true }, 503);
      if (String(url) === GEO_PRIMARY_URL) {
        return jsonResponse({ latitude: 51.52, longitude: -0.02, city: "Bow" });
      }
      return jsonResponse({ success: false }, 500);
    });

    const fallback = await getGeo({ fetchImpl: fetchMock });
    expect(fallback).toEqual(DEFAULT_GEO);
    expect(fallback.fallback).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Cached during fallback TTL
    await getGeo({ fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Recovers after fallback TTL expires
    fail = false;
    vi.advanceTimersByTime(GEO_FALLBACK_TTL_MS + 10);
    const recovered = await getGeo({ fetchImpl: fetchMock });
    expect(recovered).toEqual({ latitude: 51.52, longitude: -0.02, city: "Bow", fallback: false });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Stays cached during full TTL until force refresh
    vi.advanceTimersByTime(GEO_FALLBACK_TTL_MS);
    await getGeo({ fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    vi.advanceTimersByTime(GEO_TTL_MS);
    await getGeo({ fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenCalledTimes(4);

    await getGeo({ force: true, fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("times out hung requests and rejects HTTP error statuses in fetchJsonWithTimeout", async () => {
    vi.useFakeTimers();
    const hungFetch = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        })
    );

    const pending = fetchJsonWithTimeout("https://example.test/geo", {
      timeoutMs: 250,
      fetchImpl: hungFetch,
    });
    const assertion = expect(pending).rejects.toThrow("Timed out after 250ms");
    await vi.advanceTimersByTimeAsync(260);
    await assertion;

    await expect(
      fetchJsonWithTimeout("https://example.test/err", {
        fetchImpl: async () => new Response("bad", { status: 429 }),
      })
    ).rejects.toThrow("HTTP 429");
  });
});

describe("weather parsing, formatting, and caching", () => {
  beforeEach(() => {
    clearGeoCache();
    clearWeatherCache();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("maps valid WMO codes and treats negative, out-of-range, and NaN codes as Unknown", () => {
    expect([0, 2, 3, 45, 55, 63, 75, 81, 85, 95].map((c) => interpretWeather(c).label)).toEqual([
      "Clear",
      "Partly cloudy",
      "Overcast",
      "Fog",
      "Drizzle",
      "Rain",
      "Snow",
      "Showers",
      "Snow showers",
      "Thunderstorm",
    ]);
    for (const bad of [-1, 100, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(interpretWeather(bad)).toEqual({ emoji: "🌡️", label: "Unknown", kind: "cloud" });
    }
  });

  it("validates Open-Meteo payloads and rejects malformed or NaN-producing values", () => {
    const geo = { latitude: 51.5, longitude: -0.12, city: "London", fallback: false };
    expect(
      parseOpenMeteoCurrent(
        { current: { temperature_2m: 9.6, windspeed_10m: 14.2, weathercode: 2 } },
        geo,
        1_798_729_200_000
      )
    ).toEqual({
      temp: 10,
      windspeed: 14,
      code: 2,
      city: "London",
      locationFallback: false,
      fetchedAt: 1_798_729_200_000,
    });

    // Supports Open-Meteo weather_code field alias
    expect(
      parseOpenMeteoCurrent(
        { current: { temperature_2m: -1.4, windspeed_10m: 0, weather_code: 71 } },
        { ...DEFAULT_GEO },
        1_798_729_200_000
      )
    ).toEqual({
      temp: -1,
      windspeed: 0,
      code: 71,
      city: "",
      locationFallback: true,
      fetchedAt: 1_798_729_200_000,
    });

    for (const bad of [
      null,
      {},
      { current: { temperature_2m: "10", windspeed_10m: 5, weathercode: 0 } },
      { current: { temperature_2m: Number.NaN, windspeed_10m: 5, weathercode: 0 } },
      { current: { temperature_2m: 10, windspeed_10m: -2, weathercode: 0 } },
      { current: { temperature_2m: 10, windspeed_10m: 5, weathercode: 120 } },
      { current: { temperature_2m: 10, windspeed_10m: 5 } },
    ]) {
      expect(() => parseOpenMeteoCurrent(bad, geo)).toThrow("Invalid weather payload");
    }
  });

  it("labels fallback coordinates honestly and formats updated timestamps safely", () => {
    expect(formatWeatherLocation({ city: "Shenzhen", locationFallback: false })).toBe("Shenzhen");
    expect(formatWeatherLocation({ city: "", locationFallback: true })).toBe("London (default)");
    expect(formatWeatherLocation({ city: "", locationFallback: false })).toBe("");
    expect(formatWeatherUpdated(undefined)).toBe("");
    expect(formatWeatherUpdated(0)).toBe("");
    expect(formatWeatherUpdated(Date.UTC(2026, 11, 31, 15, 5))).toMatch(/^\d{2}:\d{2}$/);
  });

  it("deduplicates concurrent fetches, clears rejected cache entries, and passes force to geo", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T15:00:00Z"));

    const getGeoMock = vi.fn(async () => ({
      latitude: 51.5,
      longitude: -0.12,
      city: "London",
      fallback: false,
    }));

    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls++;
      if (calls === 1) {
        return new Response("upstream down", { status: 502 });
      }
      return jsonResponse({ current: { temperature_2m: 8.4, windspeed_10m: 12.1, weathercode: 3 } });
    });

    await expect(
      fetchWeatherCached({ fetchImpl: fetchMock, getGeoImpl: getGeoMock })
    ).rejects.toThrow("HTTP 502");

    // Rejected promise was cleared, so subsequent calls retry and dedupe concurrently.
    const [a, b] = await Promise.all([
      fetchWeatherCached({ fetchImpl: fetchMock, getGeoImpl: getGeoMock }),
      fetchWeatherCached({ fetchImpl: fetchMock, getGeoImpl: getGeoMock }),
    ]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ temp: 8, windspeed: 12, code: 3, city: "London", locationFallback: false });
    expect(calls).toBe(2);
    expect(getGeoMock).toHaveBeenLastCalledWith(undefined);

    // Within TTL -> cached
    await fetchWeatherCached({ fetchImpl: fetchMock, getGeoImpl: getGeoMock });
    expect(calls).toBe(2);

    // Force refresh bypasses TTL and passes { force: true } to geo
    await fetchWeatherCached({ force: true, fetchImpl: fetchMock, getGeoImpl: getGeoMock });
    expect(calls).toBe(3);
    expect(getGeoMock).toHaveBeenLastCalledWith({ force: true });

    // Expired TTL refreshes naturally
    vi.advanceTimersByTime(WEATHER_TTL_MS + 10);
    await fetchWeatherCached({ fetchImpl: fetchMock, getGeoImpl: getGeoMock });
    expect(calls).toBe(4);
  });
});
