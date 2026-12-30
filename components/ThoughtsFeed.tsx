"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchThoughts,
  isAbortError,
  normalizeFeedError,
  type ThoughtItem,
} from "@/lib/public-feeds";

export default function ThoughtsFeed() {
  const [thoughts, setThoughts] = useState<ThoughtItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const thoughtsRef = useRef<ThoughtItem[]>([]);
  thoughtsRef.current = thoughts;
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    if (thoughtsRef.current.length === 0) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }

    try {
      const items = await fetchThoughts({ signal: controller.signal });
      if (!mountedRef.current || seq !== seqRef.current) return;
      setThoughts(items);
      setError(null);
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current || seq !== seqRef.current) return;
      setError(normalizeFeedError("Thoughts", err, thoughtsRef.current.length > 0));
    } finally {
      if (mountedRef.current && seq === seqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    const handler = () => void load();
    window.addEventListener("refreshData", handler);
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      window.removeEventListener("refreshData", handler);
    };
  }, [load]);

  return (
    <div className="feed-widget glass-sm thoughts-widget">
      <div className="feed-widget-header">
        <span>Thoughts</span>
        {thoughts.length > 0 && <span className="header-count-pill">{thoughts.length}</span>}
      </div>

      {error && thoughts.length > 0 && (
        <div className="feed-status-row" role="status">
          <span className="feed-status-warn">{error}</span>
          <button
            type="button"
            className="feed-retry-btn"
            onClick={() => void load()}
            disabled={refreshing}
            aria-label="Retry loading thoughts"
          >
            {refreshing ? "…" : "Retry"}
          </button>
        </div>
      )}

      <div className="feed-scroll thoughts-list">
        {loading ? (
          <span className="feed-empty">loading…</span>
        ) : error && thoughts.length === 0 ? (
          <div className="feed-status-row" role="alert">
            <span className="feed-error">{error}</span>
            <button
              type="button"
              className="feed-retry-btn"
              onClick={() => void load()}
              aria-label="Retry loading thoughts"
            >
              Retry
            </button>
          </div>
        ) : thoughts.length === 0 ? (
          <span className="feed-empty">no thoughts yet</span>
        ) : (
          thoughts.map((t, i) => (
            <div key={`${i}-${t.text.slice(0, 24)}`} className="thought-item">
              <p className="thought-text">{t.text}</p>
              {t.location && <span className="thought-location">{t.location}</span>}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
