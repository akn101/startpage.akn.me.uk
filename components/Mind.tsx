"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import PinGate, { fetchSensitive } from "./PinGate";
import {
  formatMindDue,
  isItemOverdue,
  MAX_MIND_PERSON_LENGTH,
  MAX_MIND_TEXT_LENGTH,
  MIND_KINDS,
  normalizeMindError,
  parseBriefResponse,
  parseMindPreview,
  parseMindResponse,
  type BondsSnapshotView,
  type BriefPayload,
  type MindItem,
  type MindKind,
} from "@/lib/mind";

const KIND_LABEL: Record<MindKind, string> = {
  wish: "Wants for you",
  thought: "On my mind",
  reminder: "Reminders",
};

const KIND_TAB: Record<MindKind, string> = {
  reminder: "Remind",
  wish: "Wish",
  thought: "Thought",
};

const TAB_ORDER: readonly MindKind[] = ["reminder", "wish", "thought"];

/**
 * Wants people have for you, things on your mind, reminders, and live Bonds
 * tasks/reminders. Sensitive: needs a fresh PIN on the TV.
 * The `/brief` palette command dispatches "mindBrief".
 */
export default function Mind() {
  const { authenticated } = useAuth();
  const [status, setStatus] = useState(0);
  const [items, setItems] = useState<MindItem[]>([]);
  const [bonds, setBonds] = useState<BondsSnapshotView | null>(null);
  const [kind, setKind] = useState<MindKind>("reminder");
  const [text, setText] = useState("");
  const [person, setPerson] = useState("");
  const [err, setErr] = useState("");
  const [loadErr, setLoadErr] = useState("");
  const [notice, setNotice] = useState("");
  const [brief, setBrief] = useState<BriefPayload | null>(null);
  const [briefing, setBriefing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());

  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const briefSeqRef = useRef(0);
  const briefAbortRef = useRef<AbortController | null>(null);
  const briefBusyRef = useRef(false);
  const addingRef = useRef(false);
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const clearNotice = useCallback(() => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setNotice("");
  }, []);

  const flashNotice = useCallback((msg: string) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setNotice(msg);
    noticeTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setNotice("");
      noticeTimerRef.current = null;
    }, 3500);
  }, []);

  const clearPrivateState = useCallback((nextStatus: number) => {
    setItems([]);
    setBonds(null);
    setBrief(null);
    setErr("");
    setLoadErr("");
    clearNotice();
    setStatus(nextStatus);
  }, [clearNotice]);

  const load = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const seq = ++loadSeqRef.current;

    try {
      const r = await fetchSensitive<unknown>("/api/mind", controller.signal);
      if (controller.signal.aborted || seq !== loadSeqRef.current || !mountedRef.current) return;

      if (r.status === 401 || r.status === 423) {
        clearPrivateState(r.status);
        return;
      }

      if (r.status !== 200) {
        setLoadErr(normalizeMindError(r.status));
        setStatus((prev) => (prev === 200 ? 200 : r.status || -1));
        return;
      }

      const parsed = parseMindResponse(r.data);
      if (!parsed) {
        setLoadErr("Received invalid Mind response.");
        setStatus((prev) => (prev === 200 ? 200 : -1));
        return;
      }

      setItems(parsed.items);
      setBonds(parsed.bonds);
      setLoadErr("");
      setStatus(200);
    } catch {
      if (controller.signal.aborted || seq !== loadSeqRef.current || !mountedRef.current) return;
      setLoadErr(normalizeMindError(0));
      setStatus((prev) => (prev === 200 ? 200 : -1));
    }
  }, [clearPrivateState]);

  const getBrief = useCallback(async () => {
    if (briefBusyRef.current) return;
    briefBusyRef.current = true;
    setBriefing(true);
    setErr("");
    briefAbortRef.current?.abort();
    const controller = new AbortController();
    briefAbortRef.current = controller;
    const seq = ++briefSeqRef.current;

    try {
      const r = await fetchSensitive<unknown>("/api/brief", controller.signal);
      if (controller.signal.aborted || seq !== briefSeqRef.current || !mountedRef.current) return;
      if (r.status === 401 || r.status === 423) {
        clearPrivateState(r.status);
        return;
      }
      if (r.status !== 200) {
        setErr(`Brief failed (${r.status}).`);
        return;
      }
      const parsed = parseBriefResponse(r.data);
      if (!parsed) {
        setErr("Brief response was empty or invalid.");
        return;
      }
      setBrief(parsed);
    } catch {
      if (controller.signal.aborted || seq !== briefSeqRef.current || !mountedRef.current) return;
      setErr("Could not load morning brief.");
    } finally {
      if (seq === briefSeqRef.current) {
        briefBusyRef.current = false;
        if (mountedRef.current) setBriefing(false);
      }
    }
  }, [clearPrivateState]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadAbortRef.current?.abort();
      briefAbortRef.current?.abort();
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  // `/brief` in the palette
  useEffect(() => {
    const on = () => {
      if (!authenticated) return;
      document.querySelector(".mind-widget")?.scrollIntoView({ behavior: "smooth", block: "center" });
      void getBrief();
    };
    window.addEventListener("mindBrief", on);
    return () => window.removeEventListener("mindBrief", on);
  }, [authenticated, getBrief]);

  useEffect(() => {
    if (!authenticated) {
      loadAbortRef.current?.abort();
      briefAbortRef.current?.abort();
      briefBusyRef.current = false;
      setBriefing(false);
      clearPrivateState(401);
      return;
    }
    void load();
    const onRefresh = () => void load();
    window.addEventListener("refreshData", onRefresh);
    window.addEventListener("mindChanged", onRefresh);
    return () => {
      window.removeEventListener("refreshData", onRefresh);
      window.removeEventListener("mindChanged", onRefresh);
    };
  }, [authenticated, clearPrivateState, load]);

  // The sensitive unlock lasts 3 minutes; hide the data again when it lapses.
  useEffect(() => {
    if (status !== 200) return;
    const t = setTimeout(() => {
      clearPrivateState(423);
    }, 3 * 60 * 1000);
    return () => clearTimeout(t);
  }, [status, clearPrivateState]);

  const send = useCallback(async (
    method: "POST" | "PATCH" | "DELETE",
    body: Record<string, unknown>,
  ): Promise<{ ok: boolean; dueAt?: string }> => {
    try {
      const r = await fetch("/api/mind", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!mountedRef.current) return { ok: false };
      if (r.status === 401 || r.status === 423) {
        clearPrivateState(r.status);
        return { ok: false };
      }
      const payload = (await r.json().catch(() => null)) as { error?: unknown; due_at?: unknown } | null;
      if (!r.ok) {
        const msg = typeof payload?.error === "string" ? payload.error : undefined;
        setErr(normalizeMindError(r.status, msg));
        if (r.status === 404) await load();
        return { ok: false };
      }
      setErr("");
      const dueAt = typeof payload?.due_at === "string" ? payload.due_at : undefined;
      await load();
      return { ok: true, dueAt };
    } catch {
      if (mountedRef.current) setErr(normalizeMindError(0));
      return { ok: false };
    }
  }, [clearPrivateState, load]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || addingRef.current) return;
    addingRef.current = true;
    setAdding(true);
    try {
      const res = await send("POST", {
        kind,
        text,
        person: kind === "wish" ? person : undefined,
      });
      if (res.ok && mountedRef.current) {
        setText("");
        setPerson("");
      }
    } finally {
      addingRef.current = false;
      if (mountedRef.current) setAdding(false);
    }
  };

  const mutateItem = async (id: string, method: "PATCH" | "DELETE", body: Record<string, unknown>) => {
    if (pendingIdsRef.current.has(id)) return;
    const nextPending = new Set(pendingIdsRef.current);
    nextPending.add(id);
    pendingIdsRef.current = nextPending;
    setPendingIds(new Set(nextPending));

    try {
      const res = await send(method, body);
      if (res.ok && method === "PATCH" && res.dueAt && mountedRef.current) {
        const formatted = formatMindDue(res.dueAt);
        if (formatted) flashNotice(`Scheduled next occurrence for ${formatted}.`);
      }
    } finally {
      const updated = new Set(pendingIdsRef.current);
      updated.delete(id);
      pendingIdsRef.current = updated;
      if (mountedRef.current) setPendingIds(new Set(updated));
    }
  };

  const onTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, current: MindKind) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const idx = TAB_ORDER.indexOf(current);
    const nextIdx = (idx + (e.key === "ArrowRight" ? 1 : TAB_ORDER.length - 1)) % TAB_ORDER.length;
    setKind(TAB_ORDER[nextIdx]);
  };

  const preview = parseMindPreview(kind, text);
  const previewDue = formatMindDue(preview.due?.toISOString());
  const now = Date.now();
  const byKind = (k: MindKind) => items.filter((i) => i.kind === k);
  const hasVisibleContent = items.length > 0 || !!(bonds?.tasks.length || bonds?.reminders.length);
  const showEmpty = !hasVisibleContent && !loadErr && !bonds?.error;

  return (
    <div className="mind-widget glass-sm">
      <div className="mind-header">
        <span>🧠 Mind</span>
        {status === 200 && (
          <button
            type="button"
            className="mind-brief-btn"
            onClick={() => void getBrief()}
            disabled={briefing}
            title="Morning brief"
          >
            {briefing ? "…" : "☀️ Brief me"}
          </button>
        )}
      </div>

      {brief && status === 200 && (
        <div className="mind-brief">
          <pre>{brief.text}</pre>
          <small>
            {brief.ai ? "Written by Claude from your data" : "Plain summary (AI unavailable)"} ·{" "}
            <button type="button" onClick={() => setBrief(null)}>hide</button>
          </small>
        </div>
      )}

      <PinGate locked={status === 423} onUnlocked={() => void load()} label="Mind is private — enter PIN">
        {status === 401 ? (
          <p className="mind-empty">Sign in to see this.</p>
        ) : status === 0 ? (
          <p className="mind-empty">Loading…</p>
        ) : status !== 200 ? (
          <div className="mind-status-row" role="alert">
            <span className="mind-status-warn">{loadErr || normalizeMindError(status)}</span>
            <button type="button" className="mind-retry-btn" onClick={() => void load()}>Retry</button>
          </div>
        ) : (
          <>
            {loadErr && (
              <div className="mind-status-row" role="alert">
                <span className="mind-status-warn">{loadErr}</span>
                <button type="button" className="mind-retry-btn" onClick={() => void load()}>Retry</button>
              </div>
            )}

            <form className="mind-add" onSubmit={add}>
              <div className="mind-kinds" role="tablist" aria-label="Mind entry type">
                {TAB_ORDER.filter((k) => MIND_KINDS.includes(k)).map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={kind === k}
                    disabled={adding}
                    className={kind === k ? "active" : ""}
                    onClick={() => setKind(k)}
                    onKeyDown={(e) => onTabKeyDown(e, k)}
                  >
                    {KIND_TAB[k]}
                  </button>
                ))}
              </div>
              {kind === "wish" && (
                <input
                  value={person}
                  onChange={(e) => setPerson(e.target.value)}
                  placeholder="Who (e.g. Lyra)"
                  aria-label="Person"
                  maxLength={MAX_MIND_PERSON_LENGTH}
                  disabled={adding}
                />
              )}
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                maxLength={MAX_MIND_TEXT_LENGTH}
                disabled={adding}
                aria-label={kind === "wish" ? "Wish text" : kind === "thought" ? "Thought text" : "Reminder text"}
                placeholder={
                  kind === "wish"
                    ? "wants me to… (be more relaxed)"
                    : kind === "thought"
                      ? "What's on your mind"
                      : "journal tomorrow"
                }
              />
              {(previewDue || preview.repeat) && (
                <span className="mind-preview">
                  ⏰ {previewDue || "scheduled"}
                  {preview.repeat && <span className="mind-repeat-badge">{preview.repeat}</span>}
                </span>
              )}
              <button type="submit" disabled={!text.trim() || adding}>
                {adding ? "Saving…" : "Add"}
              </button>
            </form>

            {err && (
              <div className="mind-status-row" role="alert">
                <p className="mind-error">{err}</p>
                <button type="button" className="mind-retry-btn" onClick={() => setErr("")}>Dismiss</button>
              </div>
            )}
            {notice && <p className="mind-notice" role="status">{notice}</p>}

            {TAB_ORDER.map((k) => {
              const list = byKind(k);
              if (!list.length) return null;
              return (
                <section key={k} className="mind-section">
                  <h4>{KIND_LABEL[k]}</h4>
                  <ul>
                    {list.map((i) => {
                      const overdue = isItemOverdue(i.due_at, now);
                      const pending = pendingIds.has(i.id);
                      const dueLabel = formatMindDue(i.due_at);
                      return (
                        <li key={i.id} className={`${overdue ? "overdue" : ""}${pending ? " is-pending" : ""}`.trim()}>
                          <button
                            type="button"
                            className="mind-check"
                            title={i.repeat ? "Complete and schedule next" : "Done"}
                            aria-label={i.repeat ? `Advance repeating reminder: ${i.text}` : `Mark done: ${i.text}`}
                            disabled={pending}
                            onClick={() => void mutateItem(i.id, "PATCH", { id: i.id, done: true })}
                          >
                            ○
                          </button>
                          <span className="mind-text">
                            {i.person && <b>{i.person}: </b>}
                            {i.text}
                            {dueLabel && <em> · {dueLabel}</em>}
                            {i.repeat && <span className="mind-repeat-badge">{i.repeat}</span>}
                          </span>
                          <button
                            type="button"
                            className="mind-del"
                            title="Delete"
                            aria-label={`Delete: ${i.text}`}
                            disabled={pending}
                            onClick={() => void mutateItem(i.id, "DELETE", { id: i.id })}
                          >
                            ×
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}

            {bonds && (bonds.tasks.length > 0 || bonds.reminders.length > 0 || bonds.error) && (
              <section className="mind-section mind-bonds">
                <h4>From Bonds</h4>
                {bonds.error && (
                  <div className="mind-status-row" role="alert">
                    <p className="mind-error">Bonds unavailable</p>
                    <button type="button" className="mind-retry-btn" onClick={() => void load()}>Retry</button>
                  </div>
                )}
                <ul>
                  {bonds.reminders.map((r) => (
                    <li key={`r${r.id}`}>
                      <span className="mind-text">
                        🎂 <b>{r.person}</b> — {r.label}
                        {r.next && <em> · {r.next}</em>}
                      </span>
                    </li>
                  ))}
                  {bonds.tasks.map((t) => (
                    <li key={`t${t.id}`}>
                      <span className="mind-text">
                        ☐ {t.label}
                        {t.people.length > 0 && <> ({t.people.join(", ")})</>}
                        {t.due_at && <em> · {t.due_at.slice(0, 10)}</em>}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {showEmpty && (
              <p className="mind-empty">Nothing yet. Try “journal tomorrow”, or a wish: Lyra — be more relaxed.</p>
            )}
          </>
        )}
      </PinGate>
    </div>
  );
}
