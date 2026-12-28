"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useAuth } from "@/context/AuthContext";
import { type BondsTodo } from "@/lib/todo-sync";
import {
  MAX_TODO_TEXT,
  buildTodoRows,
  getBondsWarning,
  normalizeTodoError,
  parseBondsTodos,
  parseTodoItems,
  pruneBondsDone,
  rollbackBondsDone,
  validateMigrateSuggestions,
  validateTodoText,
  type MigrateSuggestion,
  type TodoItem,
} from "@/lib/todos-widget";

interface Props {
  externalAdd?: string | null;
}

type MigrateState = "idle" | "loading" | "preview" | "executing" | "done";

export default function Todos({ externalAdd }: Props) {
  const [todos, setTodos] = useState<TodoItem[]>([]);
  // Bonds vault tasks, shown in the same list (ticking one ticks it in Bonds).
  const [bonds, setBonds] = useState<BondsTodo[]>([]);
  const [bondsDone, setBondsDone] = useState<Set<string>>(new Set());
  const [bondsWarning, setBondsWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [savingAdd, setSavingAdd] = useState(false);
  const [loading, setLoading] = useState(true);
  const { authenticated } = useAuth();

  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const addingRef = useRef(false);
  const cancelledAddRef = useRef(false);
  const migrateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      if (migrateTimerRef.current) clearTimeout(migrateTimerRef.current);
    };
  }, []);

  const setPending = useCallback((id: string, busy: boolean) => {
    if (busy) pendingIdsRef.current.add(id);
    else pendingIdsRef.current.delete(id);
    if (!mountedRef.current) return;
    setPendingIds(new Set(pendingIdsRef.current));
  }, []);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;

    try {
      const r = await fetch("/api/data/todos", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (controller.signal.aborted || seq !== reqSeqRef.current || !mountedRef.current) return;

      const body = (await r.json().catch(() => null)) as {
        todos?: unknown;
        bonds?: unknown;
        bondsLocked?: boolean;
        bondsError?: string;
        error?: unknown;
      } | null;

      if (!r.ok) {
        if (r.status === 401 || r.status === 423) {
          setBonds([]);
          setBondsDone(new Set());
          setBondsWarning(r.status === 423 ? "Bonds locked — enter PIN" : null);
        }
        setError(normalizeTodoError(r.status, body, "Could not load todos"));
        setLoading(false);
        return;
      }

      const nextTodos = parseTodoItems(body?.todos);
      const nextBonds = authenticated ? parseBondsTodos(body?.bonds) : [];
      setTodos(nextTodos);
      setBonds(nextBonds);
      setBondsDone((prev) => (authenticated ? pruneBondsDone(prev, nextBonds) : new Set()));
      setBondsWarning(authenticated ? getBondsWarning(body?.bondsLocked, body?.bondsError) : null);
      setError(null);
      setLoading(false);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      if (seq !== reqSeqRef.current || !mountedRef.current) return;
      setError("Could not load todos");
      setLoading(false);
    }
  }, [authenticated]);

  useEffect(() => {
    if (!authenticated) {
      setBonds([]);
      setBondsDone(new Set());
      setBondsWarning(null);
    }
    void load();
    const onRefresh = () => { void load(); };
    window.addEventListener("refreshData", onRefresh);
    return () => window.removeEventListener("refreshData", onRefresh);
  }, [authenticated, load]);

  // Listen for clearDoneTodos event from command palette
  useEffect(() => {
    const handler = async () => {
      if (!authenticated) return;
      const doneIds = todos.filter((t) => t.done).map((t) => t.id);
      if (doneIds.length === 0) return;
      try {
        const res = await fetch("/api/data/todos", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: doneIds }),
        });
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        if (!res.ok) {
          if (mountedRef.current) setError(normalizeTodoError(res.status, body, "Could not clear done todos"));
          return;
        }
        const doneSet = new Set(doneIds);
        if (mountedRef.current) {
          setTodos((prev) => prev.filter((t) => !doneSet.has(t.id)));
          setError(null);
        }
      } catch {
        if (mountedRef.current) setError("Could not clear done todos");
      }
    };
    window.addEventListener("clearDoneTodos", handler);
    return () => window.removeEventListener("clearDoneTodos", handler);
  }, [authenticated, todos]);

  // Accept external adds from command palette
  useEffect(() => {
    if (!externalAdd || !authenticated) return;
    const validated = validateTodoText(externalAdd);
    if (!validated.ok) return;
    let active = true;
    fetch("/api/data/todos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: validated.text }),
    })
      .then(async (r) => {
        const body = (await r.json().catch(() => null)) as { todo?: unknown; error?: unknown } | null;
        if (!active || !mountedRef.current) return;
        if (!r.ok) {
          setError(normalizeTodoError(r.status, body, "Could not add todo"));
          return;
        }
        const [todo] = parseTodoItems(body?.todo ? [body.todo] : []);
        if (todo) {
          setTodos((prev) => [...prev, todo]);
          setError(null);
        }
      })
      .catch(() => {
        if (active && mountedRef.current) setError("Could not add todo");
      });
    return () => { active = false; };
  }, [externalAdd, authenticated]);

  const [adding, setAdding] = useState(false);
  const [newText, setNewText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const toggle = useCallback(async (id: string) => {
    if (pendingIdsRef.current.has(id)) return;
    const current = todos.find((t) => t.id === id);
    if (!current) return;
    const nextDone = !current.done;

    setPending(id, true);
    setTodos((prev) => prev.map((t) => (t.id === id ? { ...t, done: nextDone } : t)));
    try {
      const res = await fetch("/api/data/todos", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, done: nextDone }),
      });
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
      if (!res.ok) {
        if (mountedRef.current) {
          setTodos((prev) => prev.map((t) => (t.id === id ? { ...t, done: current.done } : t)));
          setError(normalizeTodoError(res.status, body, "Could not update todo"));
        }
        return;
      }
      if (mountedRef.current) setError(null);
    } catch {
      if (mountedRef.current) {
        setTodos((prev) => prev.map((t) => (t.id === id ? { ...t, done: current.done } : t)));
        setError("Could not update todo");
      }
    } finally {
      setPending(id, false);
    }
  }, [todos, setPending]);

  const toggleBonds = useCallback(async (id: string) => {
    if (pendingIdsRef.current.has(id)) return;
    const wasDone = bondsDone.has(id);
    const nextDone = !wasDone;

    setPending(id, true);
    setBondsDone((prev) => rollbackBondsDone(prev, id, nextDone));
    try {
      const res = await fetch("/api/data/todos", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, done: nextDone }),
      });
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
      if (!res.ok) {
        if (mountedRef.current) {
          setBondsDone((prev) => rollbackBondsDone(prev, id, wasDone));
          setError(normalizeTodoError(res.status, body, "Could not update Bonds task"));
        }
        return;
      }
      if (mountedRef.current) setError(null);
    } catch {
      if (mountedRef.current) {
        setBondsDone((prev) => rollbackBondsDone(prev, id, wasDone));
        setError("Could not update Bonds task");
      }
    } finally {
      setPending(id, false);
    }
  }, [bondsDone, setPending]);

  const addTodo = useCallback(async () => {
    if (cancelledAddRef.current) {
      cancelledAddRef.current = false;
      return;
    }
    if (addingRef.current) return;
    const text = newText.trim();
    if (!text) {
      setAdding(false);
      setNewText("");
      return;
    }
    const validated = validateTodoText(text);
    if (!validated.ok) {
      setError(validated.error);
      return;
    }

    addingRef.current = true;
    setSavingAdd(true);
    try {
      const res = await fetch("/api/data/todos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: validated.text }),
      });
      const body = (await res.json().catch(() => null)) as { todo?: unknown; error?: unknown } | null;
      if (!res.ok) {
        if (mountedRef.current) {
          setError(normalizeTodoError(res.status, body, "Could not add todo"));
        }
        return;
      }
      const [todo] = parseTodoItems(body?.todo ? [body.todo] : []);
      if (mountedRef.current) {
        if (todo) setTodos((prev) => [...prev, todo]);
        else void load();
        setNewText("");
        setAdding(false);
        setError(null);
      }
    } catch {
      if (mountedRef.current) setError("Could not add todo");
    } finally {
      addingRef.current = false;
      if (mountedRef.current) setSavingAdd(false);
    }
  }, [newText, load]);

  useEffect(() => {
    if (adding) {
      cancelledAddRef.current = false;
      inputRef.current?.focus();
    }
  }, [adding]);

  // AI migrate state
  const [migrateState, setMigrateState] = useState<MigrateState>("idle");
  const [suggestions, setSuggestions] = useState<MigrateSuggestion[]>([]);

  const startMigrate = useCallback(async () => {
    setMigrateState("loading");
    setError(null);
    try {
      const res = await fetch("/api/data/todos/migrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ analyze: true }),
      });
      const data = (await res.json().catch(() => null)) as { suggestions?: unknown; error?: unknown } | null;
      if (!res.ok) {
        if (mountedRef.current) {
          setError(normalizeTodoError(res.status, data, "Could not analyze todos"));
          setMigrateState("idle");
        }
        return;
      }
      if (mountedRef.current) {
        setSuggestions(validateMigrateSuggestions(data?.suggestions));
        setMigrateState("preview");
      }
    } catch {
      if (mountedRef.current) {
        setError("Could not analyze todos");
        setMigrateState("idle");
      }
    }
  }, []);

  const confirmMigrate = useCallback(async () => {
    setMigrateState("executing");
    setError(null);
    try {
      const res = await fetch("/api/data/todos/migrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true, suggestions }),
      });
      const data = (await res.json().catch(() => null)) as {
        moved?: number;
        movedIds?: unknown;
        error?: unknown;
      } | null;
      if (!res.ok) {
        if (mountedRef.current) {
          setError(normalizeTodoError(res.status, data, "Could not migrate todos"));
          setMigrateState("idle");
        }
        return;
      }
      const movedIds = Array.isArray(data?.movedIds)
        ? data.movedIds.filter((id): id is string => typeof id === "string")
        : [];
      const movedSet = new Set(movedIds);
      if (!mountedRef.current) return;
      if (movedSet.size > 0) {
        setTodos((prev) => prev.filter((t) => !movedSet.has(t.id)));
      }
      setSuggestions([]);
      if (typeof data?.error === "string" && data.error.trim()) {
        setError(data.error.trim().slice(0, 120));
        setMigrateState("idle");
        return;
      }
      setMigrateState("done");
      if (migrateTimerRef.current) clearTimeout(migrateTimerRef.current);
      migrateTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setMigrateState("idle");
      }, 2000);
    } catch {
      if (mountedRef.current) {
        setError("Could not migrate todos");
        setMigrateState("idle");
      }
    }
  }, [suggestions]);

  const cancelMigrate = useCallback(() => {
    setSuggestions([]);
    setMigrateState("idle");
  }, []);

  // Done todos sink to bottom
  const sorted = buildTodoRows(todos, authenticated ? bonds : [], bondsDone);
  const undoneTodos = todos.filter((t) => !t.done);
  const matchedCount = suggestions.filter((s) => s.project !== null).length;
  const notice = error ?? bondsWarning;

  return (
    <div className="todos-widget glass-sm">
      <div className="todos-header">
        Todos
        {authenticated && (
          <div className="todos-header-actions">
            {migrateState === "idle" && undoneTodos.length > 0 && (
              <button
                type="button"
                className="todos-migrate-btn"
                onClick={startMigrate}
                title="AI: move todos to projects"
                aria-label="Move todos to projects with AI"
              >
                ✦
              </button>
            )}
            {migrateState === "loading" && (
              <span className="todos-migrate-spinner" title="Analyzing…" aria-label="Analyzing todos">○</span>
            )}
            {migrateState === "done" && (
              <span className="todos-migrate-done" aria-label="Todos migrated">✓</span>
            )}
            {(migrateState === "idle" || migrateState === "done") && (
              <button
                type="button"
                className="todos-add-btn"
                onClick={() => setAdding(true)}
                title="Add todo"
                aria-label="Add todo"
              >
                +
              </button>
            )}
          </div>
        )}
      </div>

      {notice && (
        <div className="todos-status-row" role="status">
          <span className="todos-status-warn" title={notice}>{notice}</span>
          <button type="button" className="todos-retry-btn" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}

      {migrateState === "preview" && (
        <div className="todos-migrate-preview">
          <div className="todos-migrate-preview-list">
            {suggestions.map((s) => (
              <div key={s.todoId} className="todos-migrate-row">
                <span className="todos-migrate-text">{s.todoText}</span>
                <span className={`todos-migrate-project${s.project ? " matched" : " unmatched"}`}>
                  {s.project ?? "no match"}
                </span>
              </div>
            ))}
          </div>
          <div className="todos-migrate-actions">
            <button type="button" className="todos-migrate-confirm" onClick={confirmMigrate} disabled={matchedCount === 0}>
              Move {matchedCount}
            </button>
            <button type="button" className="todos-migrate-cancel" onClick={cancelMigrate}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {migrateState === "executing" && (
        <div className="todos-migrate-executing">Moving to projects…</div>
      )}

      {migrateState !== "preview" && migrateState !== "executing" && (
        <div className="todos-list">
          {loading && sorted.length === 0 && !adding ? (
            <div className="todos-empty">Loading…</div>
          ) : sorted.length === 0 && !adding ? (
            <div className="todos-empty">No tasks</div>
          ) : (
            sorted.map((t) => {
              const isPending = pendingIds.has(t.id);
              const handleActivate = () => {
                if (!authenticated || isPending) return;
                void (t.bonds ? toggleBonds(t.id) : toggle(t.id));
              };
              return (
                <div
                  key={t.id}
                  role={authenticated ? "checkbox" : undefined}
                  aria-checked={authenticated ? t.done : undefined}
                  aria-disabled={authenticated ? isPending : undefined}
                  tabIndex={authenticated ? 0 : undefined}
                  className={`todo-item${t.done ? " done" : ""}${!authenticated ? " readonly" : ""}${isPending ? " is-pending" : ""}`}
                  onClick={handleActivate}
                  onKeyDown={(e) => {
                    if (!authenticated) return;
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleActivate();
                    }
                  }}
                  title={t.bonds ? "Bonds task: ticking it here ticks it in Bonds" : undefined}
                >
                  <div className="todo-check" aria-hidden="true">{t.done ? "✓" : ""}</div>
                  <span>{t.text}{t.people?.length ? ` (${t.people.join(", ")})` : ""}</span>
                  {t.bonds && <span className="todo-source">Bonds</span>}
                </div>
              );
            })
          )}
          {adding && (
            <div className="todo-add-row">
              <input
                ref={inputRef}
                className="todo-add-input"
                aria-label="New todo"
                placeholder="New todo…"
                maxLength={MAX_TODO_TEXT}
                disabled={savingAdd}
                value={newText}
                onChange={(e) => setNewText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void addTodo();
                  }
                  if (e.key === "Escape") {
                    cancelledAddRef.current = true;
                    setAdding(false);
                    setNewText("");
                  }
                }}
                onBlur={() => { void addTodo(); }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
