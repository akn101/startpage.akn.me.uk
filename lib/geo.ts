/** Cached IP geolocation with timeout, payload validation, and ipwho.is fallback. */

export interface GeoResult {
  latitude: number;
  longitude: number;
  city: string;
  fallback?: boolean;
}

export const GEO_PRIMARY_URL = "https://ipapi.co/json/";
export const GEO_FALLBACK_URL = "https://ipwho.is/";
export const GEO_TIMEOUT_MS = 5000;
export const GEO_TTL_MS = 30 * 60 * 1000;
export const GEO_FALLBACK_TTL_MS = 2 * 60 * 1000;
export const DEFAULT_GEO: GeoResult = {
  latitude: 51.5,
  longitude: -0.12,
  city: "",
  fallback: true,
};

const MAX_CITY_LEN = 60;

type FetchFn = typeof fetch;

export interface FetchJsonOptions {
  timeoutMs?: number;
  fetchImpl?: FetchFn;
  signal?: AbortSignal;
}

function makeAbortError(): Error {
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sanitiseCity(value: unknown): string {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned.slice(0, MAX_CITY_LEN);
}

export function isValidCoords(latitude: unknown, longitude: unknown): boolean {
  return (
    typeof latitude === "number" &&
    typeof longitude === "number" &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
}

export async function fetchJsonWithTimeout(
  url: string,
  { timeoutMs = GEO_TIMEOUT_MS, fetchImpl = fetch, signal }: FetchJsonOptions = {}
): Promise<unknown> {
  if (signal?.aborted) throw makeAbortError();

  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectTimeout: ((err: Error) => void) | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    rejectTimeout = reject;
  });
  const onCallerAbort = () => controller.abort();
  signal?.addEventListener("abort", onCallerAbort, { once: true });
  timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
    const timeoutErr = new Error(`Timed out after ${timeoutMs}ms`);
    timeoutErr.name = "TimeoutError";
    rejectTimeout?.(timeoutErr);
  }, timeoutMs);

  try {
    const run = (async () => {
      const res = await fetchImpl(url, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return await res.json();
    })();
    return await Promise.race([run, timeoutPromise]);
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error(`Timed out after ${timeoutMs}ms`);
      timeoutErr.name = "TimeoutError";
      throw timeoutErr;
    }
    if (signal?.aborted) {
      throw makeAbortError();
    }
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal?.removeEventListener("abort", onCallerAbort);
  }
}

export function parseGeoPayload(raw: unknown): GeoResult | null {
  if (!isRecord(raw)) return null;
  if (raw.error === true || raw.success === false) return null;
  if (!isValidCoords(raw.latitude, raw.longitude)) return null;

  return {
    latitude: raw.latitude as number,
    longitude: raw.longitude as number,
    city: sanitiseCity(raw.city),
    fallback: false,
  };
}

let _geoPromise: Promise<GeoResult> | null = null;
let _geoFetchedAt = 0;
let _geoIsFallback = false;

export function clearGeoCache(): void {
  _geoPromise = null;
  _geoFetchedAt = 0;
  _geoIsFallback = false;
}

export interface GetGeoOptions {
  force?: boolean;
  fetchImpl?: FetchFn;
  timeoutMs?: number;
}

export function getGeo(opts: GetGeoOptions = {}): Promise<GeoResult> {
  const { force = false, fetchImpl = fetch, timeoutMs = GEO_TIMEOUT_MS } = opts;
  const now = Date.now();
  const ttl = _geoIsFallback ? GEO_FALLBACK_TTL_MS : GEO_TTL_MS;

  if (!force && _geoPromise && now - _geoFetchedAt < ttl) {
    return _geoPromise;
  }

  _geoFetchedAt = now;
  _geoIsFallback = false;

  const task = (async (): Promise<GeoResult> => {
    for (const url of [GEO_PRIMARY_URL, GEO_FALLBACK_URL]) {
      try {
        const raw = await fetchJsonWithTimeout(url, { timeoutMs, fetchImpl });
        const parsed = parseGeoPayload(raw);
        if (parsed) return parsed;
      } catch {
        // Fall through to secondary provider, then London default.
      }
    }
    return { ...DEFAULT_GEO };
  })().then((result) => {
    if (_geoPromise === task) {
      _geoIsFallback = Boolean(result.fallback);
      _geoFetchedAt = Date.now();
    }
    return result;
  });

  _geoPromise = task;
  return task;
}
