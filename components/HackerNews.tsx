"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  extractHnDomain,
  fetchTopHnStories,
  formatHnTimeAgo,
  isAbortError,
  normalizeFeedError,
  safeHnUrl,
  type HNStory,
} from "@/lib/public-feeds";

export default function HackerNewsWidget() {
  const [stories, setStories] = useState<HNStory[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [partial, setPartial] = useState(false);

  const storiesRef = useRef<HNStory[]>([]);
  storiesRef.current = stories;
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const load = useCallback(async (force = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    if (storiesRef.current.length === 0) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }

    try {
      const result = await fetchTopHnStories({ signal: controller.signal, force });
      if (!mountedRef.current || seq !== seqRef.current) return;
      setStories(result.stories);
      setPartial(result.partialError);
      setError(null);
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current || seq !== seqRef.current) return;
      setPartial(false);
      setError(normalizeFeedError("Hacker News", err, storiesRef.current.length > 0));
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
    const id = setInterval(() => void load(true), 15 * 60 * 1000);
    const onRefresh = () => void load(true);
    window.addEventListener("refreshData", onRefresh);
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      clearInterval(id);
      window.removeEventListener("refreshData", onRefresh);
    };
  }, [load]);

  return (
    <div className="feed-widget glass-sm hn-widget">
      <div className="feed-widget-header">
        <span>Hacker News</span>
        {stories.length > 0 && <span className="header-count-pill">{stories.length}</span>}
      </div>

      {error && stories.length > 0 && (
        <div className="feed-status-row" role="status">
          <span className="feed-status-warn">{error}</span>
          <button
            type="button"
            className="feed-retry-btn"
            onClick={() => void load(true)}
            disabled={refreshing}
            aria-label="Retry loading Hacker News"
          >
            {refreshing ? "…" : "Retry"}
          </button>
        </div>
      )}

      {!error && partial && stories.length > 0 && (
        <div className="feed-status-row" role="status">
          <span className="feed-status-note">Some stories couldn&apos;t load</span>
          <button
            type="button"
            className="feed-retry-btn"
            onClick={() => void load(true)}
            disabled={refreshing}
            aria-label="Retry loading all Hacker News stories"
          >
            {refreshing ? "…" : "Retry"}
          </button>
        </div>
      )}

      <div className="feed-scroll hn-list">
        {loading && <div className="feed-empty">loading…</div>}
        {!loading && error && stories.length === 0 && (
          <div className="feed-status-row" role="alert">
            <span className="feed-error">{error}</span>
            <button
              type="button"
              className="feed-retry-btn"
              onClick={() => void load(true)}
              aria-label="Retry loading Hacker News"
            >
              Retry
            </button>
          </div>
        )}
        {!loading && !error && stories.length === 0 && (
          <div className="feed-empty">no stories available</div>
        )}
        {stories.map((s, i) => {
          const href = safeHnUrl(s.url, s.id);
          const age = formatHnTimeAgo(s.time);
          const meta = [
            `${s.score} pts`,
            `${s.descendants} comments`,
            extractHnDomain(s.url),
            age,
          ]
            .filter(Boolean)
            .join(" · ");

          return (
            <a
              key={s.id}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="feed-item hn-item"
              aria-label={`${s.title} (${extractHnDomain(s.url)})`}
            >
              <span className="hn-rank">{i + 1}</span>
              <span className="hn-body">
                <span className="feed-item-title" title={s.title}>
                  {s.title}
                </span>
                <span className="feed-item-meta">{meta}</span>
              </span>
            </a>
          );
        })}
      </div>
    </div>
  );
}
