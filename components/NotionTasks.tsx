"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useAuth } from "@/context/AuthContext";
import { safeExternalHref } from "@/lib/project-tracker";

interface Task {
  id: string;
  title: string;
  url: string;
  status: string;
}

export default function NotionTasks() {
  const { authenticated } = useAuth();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    if (!authenticated) {
      setTasks([]);
      setError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/integrations/notion", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (seq !== seqRef.current) return;

      if (res.status === 401 || res.status === 423) {
        setTasks([]);
        setError(res.status === 423 ? "Unlock PIN to view Notion tasks" : null);
        setLoading(false);
        return;
      }

      if (!res.ok) {
        setError(`Could not load Notion tasks (HTTP ${res.status})`);
        setLoading(false);
        return;
      }

      const data = (await res.json().catch(() => null)) as { tasks?: unknown } | null;
      if (seq !== seqRef.current) return;
      if (!data || !Array.isArray(data.tasks)) {
        setError("Could not read Notion tasks");
        setLoading(false);
        return;
      }

      const valid = data.tasks.filter(
        (item): item is Task =>
          Boolean(item && typeof item === "object" && typeof (item as Task).id === "string")
      );
      setTasks(valid);
      setError(null);
      setLoading(false);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError" || seq !== seqRef.current) return;
      setError("Could not load Notion tasks");
      setLoading(false);
    }
  }, [authenticated]);

  useEffect(() => {
    load();
    window.addEventListener("refreshData", load);
    return () => {
      window.removeEventListener("refreshData", load);
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, [load]);

  if (!authenticated) {
    return (
      <div className="feed-widget glass-sm">
        <div className="feed-widget-header">Notion</div>
        <div className="feed-empty">Sign in to view Notion tasks</div>
      </div>
    );
  }

  return (
    <div className="feed-widget glass-sm">
      <div className="feed-widget-header">Notion</div>
      {loading && tasks.length === 0 && <div className="feed-empty">loading…</div>}
      {error && (
        <div className="project-status-row">
          <div className="feed-error">{error}</div>
          <button type="button" className="project-retry-btn" onClick={load}>
            Retry
          </button>
        </div>
      )}
      {!loading && !error && tasks.length === 0 && (
        <div className="feed-empty">no tasks</div>
      )}
      {tasks.map((t) => {
        const href = safeExternalHref(t.url);
        return href ? (
          <a key={t.id} href={href} target="_blank" rel="noopener noreferrer" className="feed-item">
            <span className="feed-item-title">{t.title}</span>
            <span className="feed-item-meta">{t.status}</span>
          </a>
        ) : (
          <div key={t.id} className="feed-item">
            <span className="feed-item-title">{t.title}</span>
            <span className="feed-item-meta">{t.status}</span>
          </div>
        );
      })}
    </div>
  );
}
