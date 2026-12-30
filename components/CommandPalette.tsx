"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { Command } from "cmdk";
import { quickLinks, modules } from "@/lib/config";
import { useTimeTracker, fmtDuration } from "@/context/TimeTrackerContext";
import { useAuth } from "@/context/AuthContext";
import {
  matchContacts,
  normalizePaletteActionError,
  normalizePaletteUrl,
  parseAlarmCommand,
  parseSafeContacts,
  parseWaterCommand,
  safeHostname,
  shouldSuppressPaletteFilter,
  type SafeContact,
} from "@/lib/command-palette";
import {
  dedupeSearchQueries,
  parseSearchHistory,
  prependUniqueSearchQuery,
  validateSearchQuery,
} from "@/lib/searches";

const ACTION_TIMEOUT_MS = 8000;

interface Props {
  onAddTodo: (text: string) => void;
  cameraEnabled: boolean;
  onCameraToggle: () => void;
}

function openExternal(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

async function fetchWithTimeout(input: string, init: RequestInit, timeoutMs = ACTION_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export default function CommandPalette({ onAddTodo, cameraEnabled, onCameraToggle }: Props) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const tracker = useTimeTracker();
  const { authenticated } = useAuth();
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const actionBusyRef = useRef(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const suggestionsRef = useRef<string[]>([]);
  const [contacts, setContacts] = useState<SafeContact[]>([]);
  const contactsLoadedRef = useRef(false);
  const contactsAbortRef = useRef<AbortController | null>(null);
  const contactsSeqRef = useRef(0);
  const searchesLoadedRef = useRef(false);
  const searchesAbortRef = useRef<AbortController | null>(null);
  const searchesSeqRef = useRef(0);
  const [closing, setClosing] = useState(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearPrivateState = useCallback(() => {
    searchesAbortRef.current?.abort();
    searchesSeqRef.current += 1;
    searchesLoadedRef.current = false;
    suggestionsRef.current = [];
    setSuggestions([]);
    contactsAbortRef.current?.abort();
    contactsSeqRef.current += 1;
    contactsLoadedRef.current = false;
    setContacts([]);
  }, []);

  // Clear private search history and contacts on sign-out
  useEffect(() => {
    if (!authenticated) clearPrivateState();
  }, [authenticated, clearPrivateState]);

  const cancelCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setClosing(false);
  }, []);

  useEffect(() => {
    const keyHandler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        cancelCloseTimer();
        setActionError(null);
        setOpen((v) => !v);
      }
    };
    const paletteHandler = (e: Event) => {
      const prefill = (e as CustomEvent<{ prefill?: string }>).detail?.prefill;
      cancelCloseTimer();
      setActionError(null);
      setOpen(true);
      if (prefill) setInput(prefill);
    };
    document.addEventListener("keydown", keyHandler);
    window.addEventListener("openCommandPalette", paletteHandler);
    return () => {
      document.removeEventListener("keydown", keyHandler);
      window.removeEventListener("openCommandPalette", paletteHandler);
    };
  }, [cancelCloseTimer]);

  // Load search history & safe contact summaries lazily when authenticated
  useEffect(() => {
    if (!authenticated || !open) return;
    if (!searchesLoadedRef.current) {
      searchesLoadedRef.current = true;
      searchesAbortRef.current?.abort();
      const controller = new AbortController();
      searchesAbortRef.current = controller;
      const seq = ++searchesSeqRef.current;
      fetch("/api/data/searches", { cache: "no-store", signal: controller.signal })
        .then((r) => {
          if (r.status === 401 || r.status === 423) {
            clearPrivateState();
            return null;
          }
          return r.ok ? r.json() : Promise.reject(new Error("searches"));
        })
        .then((d) => {
          if (!d || seq !== searchesSeqRef.current) return;
          suggestionsRef.current = dedupeSearchQueries(parseSearchHistory(d?.searches));
        })
        .catch((err) => {
          if ((err as { name?: string })?.name === "AbortError") return;
          if (seq === searchesSeqRef.current) searchesLoadedRef.current = false;
        });
    }
    if (modules.people && !contactsLoadedRef.current) {
      contactsLoadedRef.current = true;
      contactsAbortRef.current?.abort();
      const controller = new AbortController();
      contactsAbortRef.current = controller;
      const seq = ++contactsSeqRef.current;
      fetch("/api/integrations/people?days=30", { cache: "no-store", signal: controller.signal })
        .then((r) => {
          if (r.status === 401 || r.status === 423) {
            clearPrivateState();
            return null;
          }
          return r.ok ? r.json() : Promise.reject(new Error("people"));
        })
        .then((d) => {
          if (!d || seq !== contactsSeqRef.current) return;
          setContacts(parseSafeContacts(d?.contacts));
        })
        .catch((err) => {
          if ((err as { name?: string })?.name === "AbortError") return;
          if (seq === contactsSeqRef.current) contactsLoadedRef.current = false;
        });
    }
  }, [authenticated, open, clearPrivateState]);

  const close = useCallback(() => {
    if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current);
    setClosing(true);
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
      setClosing(false);
      setInput("");
      setSuggestions([]);
      setActionError(null);
      setBusyAction(null);
      actionBusyRef.current = false;
    }, 180);
  }, []);

  useEffect(() => {
    return () => {
      searchesAbortRef.current?.abort();
      contactsAbortRef.current?.abort();
      if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape" && open) close(); };
    document.addEventListener("keydown", onEsc);
    return () => document.removeEventListener("keydown", onEsc);
  }, [open, close]);

  const handleInputChange = useCallback((value: string) => {
    setInput(value);
    if (actionError) setActionError(null);
  }, [actionError]);

  const runApiAction = useCallback(async (
    label: string,
    url: string,
    init: RequestInit,
    onSuccess: () => void
  ) => {
    if (actionBusyRef.current) return;
    actionBusyRef.current = true;
    setBusyAction(label);
    setActionError(null);
    try {
      const res = await fetchWithTimeout(url, { cache: "no-store", ...init });
      if (!res.ok) {
        if (res.status === 401) clearPrivateState();
        const body = await res.json().catch(() => null);
        setActionError(normalizePaletteActionError(label, res.status, body));
        return;
      }
      onSuccess();
      close();
    } catch (err) {
      const timedOut = (err as { name?: string })?.name === "AbortError";
      setActionError(
        timedOut
          ? `${label} timed out — try again.`
          : normalizePaletteActionError(label)
      );
    } finally {
      actionBusyRef.current = false;
      setBusyAction(null);
    }
  }, [clearPrivateState, close]);

  const isTodo = input.toLowerCase().startsWith("/todo ");
  const todoText = input.replace(/^\/todo\s*/i, "").trim();
  const handleAddTodo = useCallback(() => {
    if (todoText) { onAddTodo(todoText); close(); }
  }, [todoText, onAddTodo, close]);

  const isRemind = authenticated && input.toLowerCase().startsWith("/remind");
  const remindText = input.replace(/^\/remind\s*/i, "").trim();
  const handleAddReminder = useCallback(() => {
    if (!remindText || !authenticated) return;
    void runApiAction(
      "Reminder",
      "/api/integrations/reminders",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ summary: remindText }),
      },
      () => window.dispatchEvent(new CustomEvent("refreshReminders"))
    );
  }, [remindText, authenticated, runApiAction]);

  // /mind <thought> → the PIN-gated Mind panel (keeps /remind for CalDAV reminders)
  const isMind = /^\/mind(?:\s|$)/i.test(input);
  const mindText = input.replace(/^\/mind\s*/i, "").trim();
  const handleAddMind = useCallback(() => {
    if (!mindText || !authenticated) return;
    void runApiAction(
      "Mind note",
      "/api/mind",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "thought", text: mindText }),
      },
      () => window.dispatchEvent(new Event("mindChanged"))
    );
  }, [mindText, authenticated, runApiAction]);

  const isBrief = /^\/brief\b/i.test(input);

  const isPursuit = authenticated && input.toLowerCase().startsWith("/pursuit");
  const pursuitText = input.replace(/^\/pursuit\s*/i, "").trim();
  const handleLogPursuit = useCallback(() => {
    if (!pursuitText || !authenticated) return;
    void runApiAction(
      "Pursuit",
      "/api/integrations/life",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "pursuit", pursuit: pursuitText, duration_min: 20 }),
      },
      () => window.dispatchEvent(new CustomEvent("refreshLife"))
    );
  }, [pursuitText, authenticated, runApiAction]);

  const isFood = authenticated && input.toLowerCase().startsWith("/food");
  const foodText = input.replace(/^\/food\s*/i, "").trim();
  const handleLogFood = useCallback(() => {
    if (!foodText || !authenticated) return;
    void runApiAction(
      "Food",
      "/api/integrations/life",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "food", description: foodText }),
      },
      () => window.dispatchEvent(new CustomEvent("refreshLife"))
    );
  }, [foodText, authenticated, runApiAction]);

  const isWater = authenticated && input.toLowerCase().startsWith("/water");
  const waterMl = parseWaterCommand(input);
  const handleLogWater = useCallback((amount: number) => {
    if (!authenticated) return;
    void runApiAction(
      "Water",
      "/api/integrations/life",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "water", water_ml: amount }),
      },
      () => window.dispatchEvent(new CustomEvent("refreshLife"))
    );
  }, [authenticated, runApiAction]);

  const handlePlayPauseMusic = useCallback(() => {
    if (!authenticated) return;
    void runApiAction(
      "Mac Music",
      "/api/integrations/music",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "play_pause" }),
      },
      () => window.dispatchEvent(new CustomEvent("refreshMusic"))
    );
  }, [authenticated, runApiAction]);

  const handleLogout = useCallback(() => {
    void runApiAction(
      "Log out",
      "/api/auth/logout",
      { method: "POST" },
      () => {
        clearPrivateState();
        window.location.href = "/access";
      }
    );
  }, [runApiAction, clearPrivateState]);

  const isRecord = input.toLowerCase().startsWith("/record");
  const recordText = input.replace(/^\/record\s*/i, "").trim();

  const isAlarm = input.toLowerCase().startsWith("/alarm");
  const alarmArgs = input.replace(/^\/alarm\s*/i, "").trim();
  const alarmParsed = parseAlarmCommand(input);

  const isDim = input.toLowerCase().startsWith("/dim");
  const dimLevels: { label: string; value: 0 | 25 | 50 | 75 | 90 }[] = [
    { label: "Off", value: 0 },
    { label: "25%", value: 25 },
    { label: "50%", value: 50 },
    { label: "75%", value: 75 },
    { label: "90%", value: 90 },
  ];

  const isBright = input.toLowerCase().startsWith("/bright");
  const brightLevels = [
    { label: "Default (100%)", value: 100 },
    { label: "Brighter (140%)", value: 140 },
    { label: "Max (200%)", value: 200 },
  ];

  const isCamera = modules.cameraMonitor && input.toLowerCase().startsWith("/camera");
  const isDisplay = input.toLowerCase().startsWith("/display");
  const isLogin = input.toLowerCase().startsWith("/login");
  const isLogout = input.toLowerCase().startsWith("/logout");
  const isClear = input.toLowerCase().startsWith("/clear");

  const plainText = input.trim();
  const isCommand = plainText.startsWith("/");
  const isJustSlash = plainText === "/";
  const detectedURL = !isCommand ? normalizePaletteUrl(plainText) : null;
  const showGoogle = plainText.length > 0 && !isCommand;

  // Filter suggestions to match current input
  useEffect(() => {
    if (!plainText || isCommand) { setSuggestions([]); return; }
    const lc = plainText.toLowerCase();
    setSuggestions(
      suggestionsRef.current.filter((q) => q.toLowerCase().includes(lc) && q !== plainText).slice(0, 5)
    );
  }, [plainText, isCommand]);

  const recordQuery = useCallback((rawQuery: string) => {
    if (!authenticated) return;
    const validated = validateSearchQuery(rawQuery);
    if (!validated.ok) return;
    fetch("/api/data/searches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: validated.query }),
    })
      .then((r) => {
        if (r.ok) {
          suggestionsRef.current = prependUniqueSearchQuery(suggestionsRef.current, validated.query);
        }
      })
      .catch(() => {});
  }, [authenticated]);

  const handleNavigate = useCallback((url: string, query: string) => {
    openExternal(url);
    recordQuery(query);
    close();
  }, [recordQuery, close]);

  const handleGoogle = useCallback((query = plainText) => {
    const url = normalizePaletteUrl(query);
    if (url) { handleNavigate(url, query); return; }
    openExternal(`https://www.google.com/search?q=${encodeURIComponent(query)}`);
    recordQuery(query);
    close();
  }, [plainText, handleNavigate, recordQuery, close]);

  const suppressFilter = shouldSuppressPaletteFilter({
    isBrief,
    isMind,
    isTodo,
    isRemind,
    isPursuit,
    isFood,
    isWater,
    isRecord,
    isAlarm,
    isDim,
    isBright,
    isCamera,
    isDisplay,
    isLogin,
    isLogout,
    isClear,
    isJustSlash,
  });

  const matchedContacts =
    authenticated && plainText.length > 0 && !isCommand
      ? matchContacts(contacts, plainText, 5)
      : [];

  if (!open && !closing) return null;

  const isBusy = busyAction !== null;

  return (
    <div className={`cmdk-overlay${closing ? " cmdk-overlay--closing" : ""}`} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <Command className={`cmdk-dialog${closing ? " cmdk-dialog--closing" : ""}`} shouldFilter={!suppressFilter} loop>
        <Command.Input
          placeholder="Search Google, or /todo · /remind · /pursuit · /food · /water · /record…"
          value={input}
          onValueChange={handleInputChange}
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Enter" && showGoogle) {
              const root = e.currentTarget.closest("[cmdk-root]");
              const selected = root?.querySelector('[cmdk-item][aria-selected="true"]');
              if (!selected) {
                e.preventDefault();
                if (detectedURL) handleNavigate(detectedURL, plainText);
                else handleGoogle(plainText);
              }
            }
          }}
        />
        {isBusy && (
          <div className="cmdk-status" role="status" aria-live="polite">
            Saving {busyAction}…
          </div>
        )}
        {actionError && (
          <div className="cmdk-error" role="alert">
            {actionError}
          </div>
        )}
        <Command.List>
          <Command.Empty>No results</Command.Empty>

          {showGoogle && (
            <Command.Group heading="Web">
              {detectedURL ? (
                <Command.Item value={`goto-${plainText}`} onSelect={() => handleNavigate(detectedURL, plainText)}>
                  <span className="cmdk-icon">↗</span>
                  Go to {plainText}
                </Command.Item>
              ) : (
                <Command.Item value={`google-${plainText}`} onSelect={() => handleGoogle(plainText)}>
                  <span className="cmdk-icon">⌕</span>
                  Search Google for &quot;{plainText}&quot;
                </Command.Item>
              )}
              {suggestions.map((q) => {
                const qURL = normalizePaletteUrl(q);
                return (
                  <Command.Item key={q} value={`suggestion-${q}`} onSelect={() => qURL ? handleNavigate(qURL, q) : handleGoogle(q)}>
                    <span className="cmdk-icon">{qURL ? "↗" : "↺"}</span>
                    {q}
                  </Command.Item>
                );
              })}
            </Command.Group>
          )}

          {isTodo && todoText && (
            <Command.Group heading="Tasks">
              <Command.Item value="add-todo" onSelect={handleAddTodo}>
                <span className="cmdk-icon">＋</span>
                Add &quot;{todoText}&quot; to todos
              </Command.Item>
            </Command.Group>
          )}

          {isBrief && (
            <Command.Group heading="Mind">
              {authenticated ? (
                <Command.Item value="brief" onSelect={() => { window.dispatchEvent(new Event("mindBrief")); close(); }}>
                  <span className="cmdk-icon">☀</span>Morning brief
                </Command.Item>
              ) : (
                <Command.Item value="brief-auth" disabled>Sign in at /access to open your brief.</Command.Item>
              )}
            </Command.Group>
          )}

          {isMind && (
            <Command.Group heading="Mind">
              {!authenticated ? (
                <Command.Item value="mind-auth" disabled>Sign in at /access to save to Mind.</Command.Item>
              ) : mindText ? (
                <Command.Item value="add-mind" disabled={isBusy} onSelect={handleAddMind}>
                  <span className="cmdk-icon">·</span>
                  {busyAction === "Mind note" ? "Saving to Mind…" : `On my mind: "${mindText}"`}
                </Command.Item>
              ) : (
                <Command.Item value="mind-hint" onSelect={() => setInput("/mind ")}>
                  <span className="cmdk-icon">·</span>
                  /mind thought (PIN-gated)
                </Command.Item>
              )}
            </Command.Group>
          )}

          {matchedContacts.length > 0 && (
            <Command.Group heading="People">
              {matchedContacts.map((c) => (
                <Command.Item
                  key={c.uid ?? `${c.name}-${c.emails[0] ?? ""}`}
                  value={`person-${c.uid ?? c.name}`}
                  onSelect={() => {
                    if (c.emails[0]) {
                      openExternal(`mailto:${encodeURIComponent(c.emails[0])}`);
                    }
                    close();
                  }}
                >
                  <span className="cmdk-icon">◎</span>
                  {c.name}
                  <span className="cmdk-shortcut">{c.org ?? c.emails[0] ?? (c.birthday ? `bday ${c.birthday}` : "")}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}

          {isRemind && (
            <Command.Group heading="Reminders">
              {remindText ? (
                <Command.Item value="add-reminder" disabled={isBusy} onSelect={handleAddReminder}>
                  <span className="cmdk-icon">□</span>
                  {busyAction === "Reminder" ? "Saving reminder…" : `Remind: "${remindText}"`}
                </Command.Item>
              ) : (
                <Command.Item value="remind-hint" onSelect={() => setInput("/remind ")}>
                  <span className="cmdk-icon">□</span>
                  /remind what to remember
                </Command.Item>
              )}
            </Command.Group>
          )}

          {isPursuit && (
            <Command.Group heading="Pursuits">
              {pursuitText ? (
                <Command.Item value="log-pursuit" disabled={isBusy} onSelect={handleLogPursuit}>
                  <span className="cmdk-icon">◆</span>
                  {busyAction === "Pursuit" ? "Logging pursuit…" : `Log pursuit "${pursuitText}" (20m)`}
                </Command.Item>
              ) : (
                <Command.Item value="pursuit-hint" onSelect={() => setInput("/pursuit ")}>
                  <span className="cmdk-icon">◆</span>
                  /pursuit name (logs 20m)
                </Command.Item>
              )}
            </Command.Group>
          )}

          {isFood && (
            <Command.Group heading="Food">
              {foodText ? (
                <Command.Item value="log-food" disabled={isBusy} onSelect={handleLogFood}>
                  <span className="cmdk-icon">○</span>
                  {busyAction === "Food" ? "Logging food…" : `Log food: "${foodText}"`}
                </Command.Item>
              ) : (
                <Command.Item value="food-hint" onSelect={() => setInput("/food ")}>
                  <span className="cmdk-icon">○</span>
                  /food description
                </Command.Item>
              )}
            </Command.Group>
          )}

          {isWater && (
            <Command.Group heading="Water">
              {waterMl !== null ? (
                <Command.Item value="log-water" disabled={isBusy} onSelect={() => handleLogWater(waterMl)}>
                  <span className="cmdk-icon">◡</span>
                  {busyAction === "Water" ? "Logging water…" : `Log ${waterMl}ml water`}
                </Command.Item>
              ) : (
                <Command.Item value="water-hint" onSelect={() => setInput("/water 250")}>
                  <span className="cmdk-icon">◡</span>
                  /water 250 (ml, or e.g. 0.5l)
                </Command.Item>
              )}
            </Command.Group>
          )}

          {isRecord && (
            <Command.Group heading="Timer">
              {recordText && (
                <Command.Item value="record-start" onSelect={() => { tracker.start(recordText); close(); }}>
                  <span className="cmdk-icon">▶</span>
                  Start &quot;{recordText}&quot;{tracker.running ? " (alongside current)" : ""}
                </Command.Item>
              )}
              {tracker.timers.map((t) => (
                <Command.Item key={t.id} value={`stop-${t.id}`} onSelect={() => { tracker.stop(t.id); close(); }}>
                  <span className="cmdk-icon">⏹</span>
                  Stop &quot;{t.label}&quot; ({fmtDuration(t.elapsed)})
                </Command.Item>
              ))}
              {tracker.timers.length > 1 && (
                <Command.Item value="record-stop-all" onSelect={() => { tracker.stopAll(); close(); }}>
                  <span className="cmdk-icon">⏹</span>
                  Stop all ({tracker.timers.length} timers)
                </Command.Item>
              )}
              {!recordText && !tracker.running && (
                <Command.Item value="record-hint" onSelect={() => setInput("/record ")}>
                  <span className="cmdk-icon">▶</span>
                  /record what you are working on
                </Command.Item>
              )}
            </Command.Group>
          )}

          {isAlarm && (
            <Command.Group heading="Alarm">
              {alarmParsed ? (
                <Command.Item value="alarm-set" onSelect={() => {
                  window.dispatchEvent(new CustomEvent("addAlarm", { detail: alarmParsed }));
                  close();
                }}>
                  <span className="cmdk-icon">⏰</span>
                  Set alarm for {alarmParsed.time}{alarmParsed.label ? ` — ${alarmParsed.label}` : ""}
                </Command.Item>
              ) : alarmArgs ? (
                <Command.Item value="alarm-invalid" disabled>
                  Use HH:MM (00:00–23:59), e.g. /alarm 07:30 tea
                </Command.Item>
              ) : (
                <Command.Item value="alarm-hint" onSelect={() => setInput("/alarm ")}>
                  <span className="cmdk-icon">⏰</span>
                  /alarm HH:MM optional-label
                </Command.Item>
              )}
            </Command.Group>
          )}

          {isDim && (
            <Command.Group heading="Dim">
              {dimLevels.map(({ label, value }) => (
                <Command.Item key={value} value={`dim-${value}`} onSelect={() => {
                  window.dispatchEvent(new CustomEvent("setDim", { detail: value }));
                  close();
                }}>
                  <span className="cmdk-icon">🌙</span>
                  {label === "Off" ? "Dim off" : `Dim to ${label}`}
                </Command.Item>
              ))}
            </Command.Group>
          )}

          {isBright && (
            <Command.Group heading="Background Brightness">
              {brightLevels.map(({ label, value }) => (
                <Command.Item key={value} value={`bright-${value}`} onSelect={() => {
                  window.dispatchEvent(new CustomEvent("setBgBrightness", { detail: value }));
                  close();
                }}>
                  <span className="cmdk-icon">☀</span>
                  {label}
                </Command.Item>
              ))}
            </Command.Group>
          )}

          {isCamera && (
            <Command.Group heading="Camera">
              <Command.Item value="camera-toggle" onSelect={() => { onCameraToggle(); close(); }}>
                <span className="cmdk-icon">📷</span>
                {cameraEnabled ? "Disable camera monitoring" : "Enable camera monitoring"}
              </Command.Item>
            </Command.Group>
          )}

          {isDisplay && (
            <Command.Group heading="Display">
              <Command.Item value="display-open" onSelect={() => { window.location.href = "/display"; close(); }}>
                <span className="cmdk-icon">▣</span>
                Open display mode
              </Command.Item>
            </Command.Group>
          )}

          {isLogin && !authenticated && (
            <Command.Group heading="Auth">
              <Command.Item value="login-aknid" onSelect={() => { window.location.href = "/api/auth/callback"; close(); }}>
                <span className="cmdk-icon">→</span>
                Login with akn ID
              </Command.Item>
            </Command.Group>
          )}

          {isLogout && authenticated && (
            <Command.Group heading="Auth">
              <Command.Item value="logout-now" disabled={isBusy} onSelect={handleLogout}>
                <span className="cmdk-icon">←</span>
                {busyAction === "Log out" ? "Logging out…" : "Log out"}
              </Command.Item>
            </Command.Group>
          )}

          {isClear && (
            <Command.Group heading="Tasks">
              <Command.Item value="clear-done-todos" onSelect={() => {
                window.dispatchEvent(new CustomEvent("clearDoneTodos")); close();
              }}>
                <span className="cmdk-icon">✓</span>
                Clear completed todos
              </Command.Item>
            </Command.Group>
          )}

          {isJustSlash && (
            <Command.Group heading="All Commands">
              <Command.Item value="cmd-todo" onSelect={() => setInput("/todo ")}>
                <span className="cmdk-icon">＋</span>
                /todo — Add a todo
              </Command.Item>
              {authenticated && (
                <>
                  <Command.Item value="cmd-remind" onSelect={() => setInput("/remind ")}>
                    <span className="cmdk-icon">□</span>
                    /remind — Add a CalDAV reminder
                  </Command.Item>
                  <Command.Item value="cmd-mind" onSelect={() => setInput("/mind ")}>
                    <span className="cmdk-icon">·</span>
                    /mind — Save a thought (PIN-gated)
                  </Command.Item>
                  <Command.Item value="cmd-brief" onSelect={() => setInput("/brief")}>
                    <span className="cmdk-icon">☀</span>
                    /brief — Open morning brief
                  </Command.Item>
                  <Command.Item value="cmd-pursuit" onSelect={() => setInput("/pursuit ")}>
                    <span className="cmdk-icon">◆</span>
                    /pursuit — Log a pursuit (20m)
                  </Command.Item>
                  <Command.Item value="cmd-food" onSelect={() => setInput("/food ")}>
                    <span className="cmdk-icon">○</span>
                    /food — Log food
                  </Command.Item>
                  <Command.Item value="cmd-water" onSelect={() => setInput("/water 250")}>
                    <span className="cmdk-icon">◡</span>
                    /water — Log water (ml)
                  </Command.Item>
                </>
              )}
              <Command.Item value="cmd-record" onSelect={() => setInput("/record ")}>
                <span className="cmdk-icon">▶</span>
                /record — Start/stop timer
              </Command.Item>
              <Command.Item value="cmd-alarm" onSelect={() => setInput("/alarm ")}>
                <span className="cmdk-icon">⏰</span>
                /alarm — Set an alarm
              </Command.Item>
              <Command.Item value="cmd-dim" onSelect={() => setInput("/dim")}>
                <span className="cmdk-icon">🌙</span>
                /dim — Dim screen
              </Command.Item>
              <Command.Item value="cmd-bright" onSelect={() => setInput("/bright")}>
                <span className="cmdk-icon">☀</span>
                /bright — Background brightness
              </Command.Item>
              {modules.cameraMonitor && (
                <Command.Item value="cmd-camera" onSelect={() => setInput("/camera")}>
                  <span className="cmdk-icon">📷</span>
                  /camera — Toggle camera
                </Command.Item>
              )}
              <Command.Item value="cmd-display" onSelect={() => setInput("/display")}>
                <span className="cmdk-icon">▣</span>
                /display — Display mode
              </Command.Item>
              <Command.Item value="cmd-clear" onSelect={() => setInput("/clear")}>
                <span className="cmdk-icon">✓</span>
                /clear — Clear completed todos
              </Command.Item>
              {!authenticated && (
                <Command.Item value="cmd-login" onSelect={() => setInput("/login")}>
                  <span className="cmdk-icon">→</span>
                  /login — Login with akn ID
                </Command.Item>
              )}
              {authenticated && (
                <Command.Item value="cmd-logout" onSelect={() => setInput("/logout")}>
                  <span className="cmdk-icon">←</span>
                  /logout — Log out
                </Command.Item>
              )}
            </Command.Group>
          )}

          {!suppressFilter && (
            <Command.Group heading="Go to">
              {quickLinks.map((link) => (
                <Command.Item
                  key={link.url}
                  value={link.label}
                  onSelect={() => { openExternal(link.url); close(); }}
                >
                  <span className="cmdk-icon">↗</span>
                  {link.label}
                  <span className="cmdk-shortcut">{safeHostname(link.url)}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}

          {!suppressFilter && (
            <Command.Group heading="Actions">
              <Command.Item value="open tv mode" onSelect={() => { window.location.href = "/tv"; close(); }}>
                <span className="cmdk-icon">▣</span>
                TV mode
                <span className="cmdk-shortcut">/tv</span>
              </Command.Item>
              {!authenticated && (
                <Command.Item value="login" onSelect={() => { window.location.href = "/api/auth/callback"; close(); }}>
                  <span className="cmdk-icon">→</span>
                  Login with akn ID
                  <span className="cmdk-shortcut">/login</span>
                </Command.Item>
              )}
              {authenticated && (
                <Command.Item value="logout" disabled={isBusy} onSelect={handleLogout}>
                  <span className="cmdk-icon">←</span>
                  {busyAction === "Log out" ? "Logging out…" : "Log out"}
                  <span className="cmdk-shortcut">/logout</span>
                </Command.Item>
              )}
              <Command.Item value="add todo" onSelect={() => setInput("/todo ")}>
                <span className="cmdk-icon">＋</span>
                Add todo
                <span className="cmdk-shortcut">/todo</span>
              </Command.Item>
              <Command.Item value="record timer" onSelect={() => setInput("/record ")}>
                <span className="cmdk-icon">▶</span>
                {tracker.timers.length > 0 ? `${tracker.timers.length} active timer(s)` : "Start recording"}
                <span className="cmdk-shortcut">/record</span>
              </Command.Item>
              <Command.Item value="set alarm" onSelect={() => setInput("/alarm ")}>
                <span className="cmdk-icon">⏰</span>
                Set alarm
                <span className="cmdk-shortcut">/alarm</span>
              </Command.Item>
              <Command.Item value="dim screen" onSelect={() => setInput("/dim")}>
                <span className="cmdk-icon">🌙</span>
                Dim screen
                <span className="cmdk-shortcut">/dim</span>
              </Command.Item>
              <Command.Item value="background brightness" onSelect={() => setInput("/bright")}>
                <span className="cmdk-icon">☀</span>
                Background brightness
                <span className="cmdk-shortcut">/bright</span>
              </Command.Item>
              {modules.cameraMonitor && (
                <Command.Item value="toggle camera" onSelect={() => { onCameraToggle(); close(); }}>
                  <span className="cmdk-icon">📷</span>
                  {cameraEnabled ? "Disable camera" : "Enable camera"}
                  <span className="cmdk-shortcut">/camera</span>
                </Command.Item>
              )}
              <Command.Item value="clear done" onSelect={() => {
                window.dispatchEvent(new CustomEvent("clearDoneTodos")); close();
              }}>
                <span className="cmdk-icon">✓</span>
                Clear completed todos
                <span className="cmdk-shortcut">/clear</span>
              </Command.Item>
              <Command.Item value="open display" onSelect={() => { window.location.href = "/display"; close(); }}>
                <span className="cmdk-icon">▣</span>
                Display mode
                <span className="cmdk-shortcut">/display</span>
              </Command.Item>
              {authenticated && (
                <>
                  <Command.Item
                    value="open latest briefing"
                    onSelect={() => {
                      window.dispatchEvent(new CustomEvent("openLatestBriefing"));
                      close();
                    }}
                  >
                    <span className="cmdk-icon">≡</span>
                    Open Latest Briefing
                  </Command.Item>
                  <Command.Item
                    value="play pause mac music"
                    disabled={isBusy}
                    onSelect={handlePlayPauseMusic}
                  >
                    <span className="cmdk-icon">▷</span>
                    {busyAction === "Mac Music" ? "Sending…" : "Play / Pause Mac Music"}
                  </Command.Item>
                  <Command.Item
                    value="switch airplay speaker"
                    onSelect={() => {
                      window.dispatchEvent(new CustomEvent("openAirplayPicker"));
                      close();
                    }}
                  >
                    <span className="cmdk-icon">◉</span>
                    Switch AirPlay Speaker
                  </Command.Item>
                </>
              )}
            </Command.Group>
          )}
        </Command.List>
      </Command>
    </div>
  );
}
