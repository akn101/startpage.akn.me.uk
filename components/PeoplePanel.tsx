"use client";

import { useEffect, useState, useCallback } from "react";
import { useAuth } from "@/context/AuthContext";

interface BirthdayItem {
  uid?: string;
  name: string;
  org?: string;
  birthday: string;
  nextDate: string;
  daysUntil: number;
  turnsAge: number | null;
}

interface PeoplePayload {
  birthdays: BirthdayItem[];
  catchups: unknown;
  friends: unknown;
  carddavStatus: "ok" | "unconfigured" | "error";
  lifeConfigured: boolean;
}

function asArray(v: unknown, ...keys: string[]): Record<string, unknown>[] {
  if (Array.isArray(v)) return v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
  if (!v || typeof v !== "object") return [];
  const rec = v as Record<string, unknown>;
  for (const k of keys) {
    if (Array.isArray(rec[k])) {
      return (rec[k] as unknown[]).filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
    }
  }
  return [];
}

function fmtShortDate(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

const REFRESH_MS = 30 * 60 * 1000;

export default function PeoplePanel({ embedded = false }: { embedded?: boolean }) {
  const { authenticated } = useAuth();
  const [data, setData] = useState<PeoplePayload | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    if (!authenticated) return;
    fetch("/api/integrations/people?days=30", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: PeoplePayload | null) => {
        setData(d);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [authenticated]);

  useEffect(() => {
    if (!authenticated) {
      setData(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    load();
    const id = setInterval(load, REFRESH_MS);
    window.addEventListener("refreshData", load);
    return () => {
      clearInterval(id);
      window.removeEventListener("refreshData", load);
    };
  }, [authenticated, load]);

  if (!authenticated) return null;

  const catchups = asArray(data?.catchups, "people", "catchups", "items", "entries").slice(0, 6);
  const friends = asArray(data?.friends, "friends", "locations", "items", "entries").slice(0, 6);
  const birthdays = data?.birthdays ?? [];
  const hasAny = birthdays.length > 0 || catchups.length > 0 || friends.length > 0;

  const body = (
    <div className="feed-scroll people-body">
      {loading && <div className="feed-empty">Loading…</div>}
      {!loading && data?.carddavStatus === "error" && !hasAny && (
        <div className="feed-error">Could not reach CardDAV addressbook</div>
      )}
      {!loading && data?.carddavStatus === "unconfigured" && !data?.lifeConfigured && !hasAny && (
        <div className="feed-empty">Configure CardDAV or Life API to see birthdays &amp; catch-ups</div>
      )}
      {!loading && data && data.carddavStatus !== "error" && !hasAny && (data.carddavStatus === "ok" || data.lifeConfigured) && (
        <div className="feed-empty">No upcoming birthdays or catch-ups</div>
      )}

      {birthdays.length > 0 && (
        <div className="people-group">
          <div className="cal-day-label">birthdays</div>
          {birthdays.map((b) => (
            <div key={b.uid ?? `${b.name}-${b.nextDate}`} className="people-row">
              <span className="people-name">
                {b.name}
                {b.turnsAge !== null ? <span className="people-age"> ({b.turnsAge})</span> : null}
              </span>
              <span className="people-meta">
                {b.daysUntil === 0 ? "today" : `in ${b.daysUntil}d`} · {fmtShortDate(b.nextDate)}
              </span>
            </div>
          ))}
        </div>
      )}

      {friends.length > 0 && (
        <div className="people-group">
          <div className="cal-day-label">nearby</div>
          {friends.map((f, idx) => {
            const name = String(f.name ?? f.person ?? "Friend");
            const place = String(f.city ?? f.location ?? f.area ?? f.place ?? "");
            return (
              <div key={String(f.id ?? `${name}-${idx}`)} className="people-row">
                <span className="people-name">{name}</span>
                {place && <span className="people-meta">{place}</span>}
              </div>
            );
          })}
        </div>
      )}

      {catchups.length > 0 && (
        <div className="people-group">
          <div className="cal-day-label">catch-ups</div>
          {catchups.map((c, idx) => {
            const name = String(c.name ?? c.person ?? "Contact");
            const hint = String(c.note ?? c.reason ?? c.last_seen ?? (typeof c.days_since === "number" ? `${c.days_since}d ago` : ""));
            return (
              <div key={String(c.id ?? `${name}-${idx}`)} className="people-row">
                <span className="people-name">{name}</span>
                {hint && <span className="people-meta">{hint}</span>}
              </div>
            );
          })}
        </div>
      )}

      {!loading && data?.carddavStatus === "error" && hasAny && (
        <div className="people-subtle-warn">CardDAV unavailable — showing Life contacts</div>
      )}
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
