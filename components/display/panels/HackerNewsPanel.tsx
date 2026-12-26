"use client";

import { useState, useEffect } from "react";

interface HNStory {
  id: number;
  title: string;
  url?: string;
  score: number;
  by: string;
  descendants?: number;
  time: number;
}

function domain(url?: string): string {
  if (!url) return "news.ycombinator.com";
  try { return new URL(url).hostname.replace(/^www\./, ""); }
  catch { return ""; }
}

function timeAgo(unixSec: number): string {
  const h = Math.floor((Date.now() / 1000 - unixSec) / 3600);
  if (h < 1) return "<1h";
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export default function HackerNewsPanel() {
  const [stories, setStories] = useState<HNStory[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState(false);
  const [updated, setUpdated] = useState(() => new Date());

  useEffect(() => {
    const load = async () => {
      try {
        const idsRes = await fetch("https://hacker-news.firebaseio.com/v0/topstories.json");
        if (!idsRes.ok) throw new Error("hn");
        const ids = (await idsRes.json()) as number[];
        const top = (Array.isArray(ids) ? ids : []).slice(0, 8);
        const fetched = await Promise.all(
          top.map((id) =>
            fetch(`https://hacker-news.firebaseio.com/v0/item/${id}.json`).then((r) =>
              r.ok ? r.json() : null
            )
          )
        );
        setStories(fetched.filter((x): x is HNStory => Boolean(x && x.title)));
        setErr(false);
      } catch {
        setErr(true);
      } finally {
        setLoading(false);
        setUpdated(new Date());
      }
    };

    load();
    const id = setInterval(load, 10 * 60 * 1000);
    return () => clearInterval(id);
  }, []);

  const updStr = updated.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

  return (
    <>
      <header className="eink-header">
        <span className="eink-header-title">Hacker News</span>
        <span className="eink-header-meta">Updated {updStr}</span>
      </header>

      <div className="eink-body">
        {loading && <div className="eink-state">Loading stories…</div>}
        {!loading && err && <div className="eink-state">Could not reach Hacker News.</div>}
        {!loading && !err && stories.length === 0 && <div className="eink-state">No stories available.</div>}
        {!loading && stories.length > 0 && (
          <div className="eink-list">
            {stories.map((s, i) => (
              <div key={s.id} className="eink-row">
                <span className="eink-row-time" style={{ minWidth: "1.6rem" }}>
                  {String(i + 1).padStart(2, "0")}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="eink-row-main">{s.title}</div>
                  <div className="eink-row-sub">
                    {s.score} pts · {s.descendants ?? 0} comments · {domain(s.url)} · {timeAgo(s.time)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
