"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import {
  normalizePhotoError,
  parsePhotosPayload,
  stepPhotoIndex,
  type PhotoEntry,
} from "@/lib/photos";

const INTERVAL_MS = 30_000;
const FADE_MS = 220;

export default function PhotoSlideshow() {
  const { authenticated } = useAuth();
  const [photos, setPhotos] = useState<PhotoEntry[]>([]);
  const [idx, setIdx] = useState(0);
  const [fade, setFade] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [signingWarn, setSigningWarn] = useState(false);
  const [brokenIds, setBrokenIds] = useState<Set<string>>(() => new Set());

  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevAuthRef = useRef<boolean | null>(null);

  const clearFadeTimer = useCallback(() => {
    if (fadeTimerRef.current !== null) {
      clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
  }, []);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;

    try {
      const res = await fetch("/api/data/photos", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (seq !== reqSeqRef.current) return;

      const payload = await res.json().catch(() => null);
      if (seq !== reqSeqRef.current) return;

      if (res.status === 401 || res.status === 423) {
        setPhotos([]);
        setIdx(0);
        setBrokenIds(new Set());
        setSigningWarn(false);
        setError(normalizePhotoError(res.status, payload));
        setLoading(false);
        return;
      }

      if (!res.ok) {
        setError(normalizePhotoError(res.status, payload));
        setLoading(false);
        return;
      }

      const parsed = parsePhotosPayload(payload);
      if (!parsed) {
        setError("Unexpected photos response");
        setLoading(false);
        return;
      }

      setPhotos(parsed.photos);
      setIdx((prev) => stepPhotoIndex(prev, 0, parsed.photos.length));
      setBrokenIds(new Set());
      setSigningWarn(parsed.signingError);
      setError(null);
      setFade(true);
      setLoading(false);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      if (seq !== reqSeqRef.current) return;
      setError("Could not reach photos");
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const authChanged = prevAuthRef.current !== null && prevAuthRef.current !== authenticated;
    prevAuthRef.current = authenticated;
    if (authChanged && !authenticated) {
      clearFadeTimer();
      setPhotos([]);
      setIdx(0);
      setBrokenIds(new Set());
      setSigningWarn(false);
      setError(null);
      setLoading(true);
    }
    void load();
  }, [authenticated, clearFadeTimer, load]);

  useEffect(() => {
    const onRefresh = () => {
      void load();
    };
    window.addEventListener("refreshData", onRefresh);
    return () => {
      window.removeEventListener("refreshData", onRefresh);
      abortRef.current?.abort();
      clearFadeTimer();
    };
  }, [clearFadeTimer, load]);

  const advance = useCallback(
    (delta: number, delayMs = FADE_MS) => {
      if (photos.length <= 1) return;
      clearFadeTimer();
      setFade(false);
      fadeTimerRef.current = setTimeout(() => {
        fadeTimerRef.current = null;
        setIdx((i) => stepPhotoIndex(i, delta, photos.length));
        setFade(true);
      }, delayMs);
    },
    [clearFadeTimer, photos.length],
  );

  useEffect(() => {
    if (photos.length <= 1) return;
    const id = setInterval(() => {
      advance(1, 350);
    }, INTERVAL_MS);
    return () => clearInterval(id);
  }, [advance, photos.length]);

  const markBroken = useCallback((id: string) => {
    setBrokenIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const safeIdx = stepPhotoIndex(idx, 0, photos.length);
  const current = photos[safeIdx];
  const isBroken = current ? brokenIds.has(current.id) : false;

  if (photos.length === 0) {
    return (
      <div className="photo-widget glass-sm feed-widget">
        <div className="feed-widget-header">Photos</div>
        {error ? (
          <div className="photo-status-row">
            <span className="photo-status-warn">{error}</span>
            <button type="button" className="photo-retry-btn" onClick={() => void load()}>
              Retry
            </button>
          </div>
        ) : (
          <div className="feed-empty">{loading ? "loading…" : "No photos yet"}</div>
        )}
      </div>
    );
  }

  const statusText = error ?? (signingWarn ? "Some photos unavailable" : null);

  return (
    <div
      className="photo-widget photo-widget-bleed feed-widget glass-sm"
      tabIndex={photos.length > 1 ? 0 : undefined}
      role="region"
      aria-label="Photo slideshow"
      onKeyDown={(e) => {
        if (photos.length <= 1) return;
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          advance(-1);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          advance(1);
        }
      }}
    >
      {isBroken ? (
        <div className="photo-broken">
          <span className="photo-status-warn">Image failed to load</span>
          <button type="button" className="photo-retry-btn" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img
          key={current.id}
          src={current.url}
          alt={current.caption ?? "Slideshow photo"}
          className={`photo-img-bleed${fade ? " visible" : ""}`}
          onError={() => markBroken(current.id)}
        />
      )}
      <div className="photo-overlay-top">
        <span className="photo-overlay-label">Photos</span>
        <span className="photo-count">
          {safeIdx + 1}/{photos.length}
        </span>
      </div>
      {statusText && (
        <div className="photo-overlay-status">
          <span className="photo-status-warn">{statusText}</span>
          <button type="button" className="photo-retry-btn" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}
      {photos.length > 1 && (
        <>
          <button
            type="button"
            className="photo-nav prev"
            onClick={() => advance(-1)}
            aria-label="Previous photo"
          >
            ‹
          </button>
          <button
            type="button"
            className="photo-nav next"
            onClick={() => advance(1)}
            aria-label="Next photo"
          >
            ›
          </button>
        </>
      )}
      {current.caption && (
        <div className="photo-overlay-bottom">
          <div className="photo-caption-bleed">{current.caption}</div>
        </div>
      )}
    </div>
  );
}
