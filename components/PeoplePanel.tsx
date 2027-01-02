"use client";

import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { useAuth } from "@/context/AuthContext";
import {
  filterPeoplePayload,
  formatBirthdayDate,
  formatBirthdayRelative,
  formatContactSubtitle,
  getPeopleEmptyErrorMessage,
  getPeopleWarning,
  isPeoplePayload,
  normalizePeopleError,
  type PeoplePayload,
} from "@/lib/people-panel";

const REFRESH_MS = 30 * 60 * 1000;

export default function PeoplePanel({ embedded = false }: { embedded?: boolean }) {
  const { authenticated } = useAuth();
  const [data, setData] = useState<PeoplePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);

  const load = useCallback(async (manual = false) => {
    if (!authenticated) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++loadSeqRef.current;
    if (manual) setRetrying(true);

    try {
      const res = await fetch("/api/integrations/people?days=30", {
        cache: "no-store",
        signal: controller.signal,
      });

      if (seq !== loadSeqRef.current) return;

      if (!res.ok) {
        const errPayload = await res.json().catch(() => null);
        if (seq !== loadSeqRef.current) return;
        if (res.status === 401 || res.status === 423) {
          setData(null);
          setQuery("");
        }
        setErrorMsg(normalizePeopleError(res.status, errPayload, "Couldn't load people"));
        setLoading(false);
        return;
      }

      const payload: unknown = await res.json().catch(() => null);
      if (seq !== loadSeqRef.current) return;

      if (!isPeoplePayload(payload)) {
        setErrorMsg("Couldn't load people");
        setLoading(false);
        return;
      }

      setData(payload);
      setErrorMsg(null);
      setLoading(false);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq !== loadSeqRef.current) return;
      setErrorMsg("Couldn't load people");
      setLoading(false);
    } finally {
      if (seq === loadSeqRef.current) setRetrying(false);
    }
  }, [authenticated]);

  useEffect(() => {
    if (!authenticated) {
      loadSeqRef.current++;
      abortRef.current?.abort();
      setData(null);
      setErrorMsg(null);
      setQuery("");
      setLoading(false);
      setRetrying(false);
      return;
    }
    setLoading(true);
    void load();
    const id = setInterval(() => { void load(); }, REFRESH_MS);
    const onRefresh = () => { void load(); };
    window.addEventListener("refreshData", onRefresh);
    return () => {
      loadSeqRef.current++;
      abortRef.current?.abort();
      clearInterval(id);
      window.removeEventListener("refreshData", onRefresh);
    };
  }, [authenticated, load]);

  const unfiltered = useMemo(() => filterPeoplePayload(data, ""), [data]);
  const view = useMemo(() => filterPeoplePayload(data, query), [data, query]);

  if (!authenticated) return null;

  const hasUnfilteredContent =
    unfiltered.birthdays.length > 0 ||
    unfiltered.friends.length > 0 ||
    unfiltered.catchups.length > 0;
  const hasSearchableData =
    !loading && data !== null && (hasUnfilteredContent || (data.contacts?.length ?? 0) > 0);
  const warning = getPeopleWarning(data);
  const emptyCarddavError =
    !loading && !errorMsg && !hasUnfilteredContent ? getPeopleEmptyErrorMessage(data) : null;
  const hasFilteredContent = view.totalMatches > 0;

  const body = (
    <div className="people-wrap">
      {hasSearchableData && (
        <div className="people-search-row">
          <input
            type="search"
            className="people-search-input"
            placeholder="Filter people or contacts…"
            aria-label="Filter people or contacts"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.stopPropagation();
                setQuery("");
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="people-search-clear"
              aria-label="Clear people filter"
              onClick={() => setQuery("")}
            >
              ×
            </button>
          )}
        </div>
      )}

      <div className="feed-scroll people-body" aria-busy={loading || retrying}>
        {errorMsg && (
          <div className="project-status-row" role="alert">
            <div className="feed-error">{errorMsg}</div>
            <button
              type="button"
              className="project-retry-btn"
              disabled={retrying}
              aria-label="Retry loading people"
              onClick={() => { void load(true); }}
            >
              {retrying ? "…" : "Retry"}
            </button>
          </div>
        )}
        {loading && <div className="feed-empty">Loading…</div>}
        {emptyCarddavError && (
          <div className="project-status-row" role="alert">
            <div className="feed-error">{emptyCarddavError}</div>
            <button
              type="button"
              className="project-retry-btn"
              disabled={retrying}
              aria-label="Retry loading CardDAV contacts"
              onClick={() => { void load(true); }}
            >
              {retrying ? "…" : "Retry"}
            </button>
          </div>
        )}
        {!loading &&
          !errorMsg &&
          data?.carddavStatus === "unconfigured" &&
          !data?.lifeConfigured &&
          !hasUnfilteredContent && (
            <div className="feed-empty">Configure CardDAV or Life API to see birthdays &amp; catch-ups</div>
          )}
        {!loading &&
          !errorMsg &&
          !warning &&
          data &&
          data.carddavStatus !== "error" &&
          !hasUnfilteredContent &&
          !view.hasQuery &&
          (data.carddavStatus === "ok" || data.lifeConfigured) && (
            <div className="feed-empty">No upcoming birthdays or catch-ups</div>
          )}
        {!loading && view.hasQuery && !hasFilteredContent && (
          <div className="feed-empty">No matches for &ldquo;{query.trim()}&rdquo;</div>
        )}

        {view.birthdays.length > 0 && (
          <div className="people-group">
            <div className="cal-day-label">birthdays</div>
            {view.birthdays.map((b) => {
              const dateLabel = formatBirthdayDate(b.nextDate);
              const relative = formatBirthdayRelative(b.daysUntil);
              return (
                <div
                  key={b.uid ?? `${b.name}-${b.nextDate}`}
                  className="people-row"
                  title={b.org ? `${b.name} · ${b.org}` : undefined}
                >
                  <span className="people-name">
                    {b.name}
                    {b.turnsAge !== null ? <span className="people-age"> ({b.turnsAge})</span> : null}
                  </span>
                  <span className="people-meta">
                    {dateLabel ? `${relative} · ${dateLabel}` : relative}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {view.friends.length > 0 && (
          <div className="people-group">
            <div className="cal-day-label">nearby</div>
            {view.friends.map((f) => (
              <div key={f.key} className="people-row" title={f.title}>
                <span className="people-name">{f.name}</span>
                {f.meta && <span className="people-meta">{f.meta}</span>}
              </div>
            ))}
          </div>
        )}

        {view.catchups.length > 0 && (
          <div className="people-group">
            <div className="cal-day-label">catch-ups</div>
            {view.catchups.map((c) => (
              <div key={c.key} className="people-row" title={c.title}>
                <span className="people-name">{c.name}</span>
                {c.meta && <span className="people-meta people-meta-note">{c.meta}</span>}
              </div>
            ))}
          </div>
        )}

        {view.contacts.length > 0 && (
          <div className="people-group">
            <div className="cal-day-label">contacts</div>
            {view.contacts.map((c, idx) => {
              const sub = formatContactSubtitle(c);
              return (
                <div
                  key={c.uid ?? `contact-${c.name}-${idx}`}
                  className="people-row"
                  title={c.note ? `${c.name}\n${c.note}` : sub || undefined}
                >
                  <span className="people-name">{c.name}</span>
                  {sub && <span className="people-meta people-contact-sub">{sub}</span>}
                </div>
              );
            })}
          </div>
        )}

        {!loading && warning && (hasUnfilteredContent || !emptyCarddavError) && (
          <div className="project-status-row" role="status">
            <div className="people-subtle-warn">{warning}</div>
            <button
              type="button"
              className="project-retry-btn"
              disabled={retrying}
              aria-label="Retry loading unavailable sources"
              onClick={() => { void load(true); }}
            >
              {retrying ? "…" : "Retry"}
            </button>
          </div>
        )}
      </div>
    </div>
  );

  if (embedded) return body;

  return (
    <div className="feed-widget glass-sm people-widget">
      <div className="feed-widget-header">People</div>
      {body}
    </div>
  );
}
