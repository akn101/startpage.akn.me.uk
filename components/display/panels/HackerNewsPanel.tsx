"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import {
  extractHnDomain,
  fetchTopHnStories,
  formatHnTimeAgo,
  isAbortError,
  type HNStory,
} from "@/lib/public-feeds";

export default function HackerNewsPanel() {
  const [stories, setStories] = useState<HNStory[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState(false);
  const [partial, setPartial] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);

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

    try {
      const result = await fetchTopHnStories({ signal: controller.signal, force });
      if (!mountedRef.current || seq !== seqRef.current) return;
      setStories(result.stories);
      setUpdatedAt(result.fetchedAt);
      setPartial(result.partialError);
      setErr(false);
    } catch (e) {
      if (isAbortError(e) || !mountedRef.current || seq !== seqRef.current) return;
      setErr(true);
      setPartial(false);
    } finally {
      if (mountedRef.current && seq === seqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load(false);
    const id = setInterval(() => void load(true), 10 * 60 * 1000);
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      clearInterval(id);
    };
  }, [load]);

  const updStr = updatedAt
    ? new Date(updatedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
    : "—";
  const statusSuffix =
    err && stories.length > 0 ? " · stale" : partial ? " · partial" : "";

  return (
    <>
      <header className="eink-header">
        <span className="eink-header-title">Hacker News</span>
        <span className="eink-header-meta">
          Updated {updStr}
          {statusSuffix}
        </span>
      </header>

      <div className="eink-body">
        {loading && <div className="eink-state">Loading stories…</div>}
        {!loading && err && stories.length === 0 && (
          <div className="eink-state">Could not reach Hacker News.</div>
        )}
        {!loading && !err && stories.length === 0 && (
          <div className="eink-state">No stories available.</div>
        )}
        {!loading && stories.length > 0 && (
          <div className="eink-list">
            {stories.map((s, i) => {
              const age = formatHnTimeAgo(s.time, Date.now(), true);
              const meta = [
                `${s.score} pts`,
                `${s.descendants} comments`,
                extractHnDomain(s.url),
                age,
              ]
                .filter(Boolean)
                .join(" · ");

              return (
                <div key={s.id} className="eink-row">
                  <span className="eink-row-time" style={{ minWidth: "1.6rem" }}>
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="eink-row-main">{s.title}</div>
                    <div className="eink-row-sub">{meta}</div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
