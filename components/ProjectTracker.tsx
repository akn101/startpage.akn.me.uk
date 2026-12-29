"use client";

import { useEffect, useState, useMemo, useRef, useCallback } from "react";
import { useAuth } from "@/context/AuthContext";
import { useTimeTracker } from "@/context/TimeTrackerContext";
import {
  COLORS,
  CREATE_CATEGORIES,
  FILTERS,
  buildWeeklyTimeMap,
  filterAndSortProjects,
  fmtTaskDeadline,
  getUnmatchedTasks,
  getUpstreamWarning,
  isTaskOverdue,
  normalizeKey,
  projectKey,
  safeExternalHref,
  taskKey,
  tasksForProject,
  type FilterKey,
  type ProjectItem,
  type TaskItem,
  type TimeMap,
  type TimeSessionLite,
  type UpstreamStatus,
} from "@/lib/project-tracker";

const COLOR_MAP: Record<string, string> = {
  purple: "#a78bfa",
  blue:   "#60a5fa",
  green:  "#4ade80",
  orange: "#fb923c",
  red:    "#f87171",
};

const TASK_STATUS_CYCLE: Record<string, string> = {
  "Todo":        "In Progress",
  "In Progress": "Done",
  "Done":        "Todo",
};
const TASK_STATUS_CYCLE_PREV: Record<string, string> = {
  "Todo":        "Done",
  "In Progress": "Todo",
  "Done":        "In Progress",
};

const TASK_STATUS_CLASS: Record<string, string> = {
  "Todo":        "task-status-todo",
  "In Progress": "task-status-progress",
  "Done":        "task-status-done",
};

const DONE_REMOVE_MS = 900;
const TODO_PREVIEW_LIMIT = 3;

function fmtTime(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m` : "";
}

interface ProjectsResponse {
  projects?: ProjectItem[];
  tasks?: TaskItem[];
  lifeStatus?: UpstreamStatus;
  notionStatus?: UpstreamStatus;
  error?: string;
}

export default function ProjectTracker() {
  const { authenticated } = useAuth();
  const { timers, start } = useTimeTracker();
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [timeMap, setTimeMap] = useState<TimeMap>({});
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterKey>("All");
  const [search, setSearch] = useState("");
  const [addingTask, setAddingTask] = useState<string | null>(null);
  const [newTask, setNewTask] = useState("");
  const [savingTask, setSavingTask] = useState(false);
  const [addingProject, setAddingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectCategory, setNewProjectCategory] = useState("Work");
  const [newProjectColor, setNewProjectColor] = useState("purple");
  const [savingProject, setSavingProject] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [upstreamWarning, setUpstreamWarning] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const taskSeqRef = useRef<Map<string, number>>(new Map());
  const removalTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const clearRemovalTimer = useCallback((key: string) => {
    const existing = removalTimersRef.current.get(key);
    if (existing !== undefined) {
      clearTimeout(existing);
      removalTimersRef.current.delete(key);
    }
  }, []);

  const clearPrivateState = useCallback(() => {
    removalTimersRef.current.forEach((timerId) => clearTimeout(timerId));
    removalTimersRef.current.clear();
    setProjects([]);
    setTasks([]);
    setTimeMap({});
    setUpstreamWarning(null);
    setAddingTask(null);
    setAddingProject(false);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const timersMap = removalTimersRef.current;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
      timersMap.forEach((timerId) => clearTimeout(timerId));
      timersMap.clear();
    };
  }, []);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const seq = ++loadSeqRef.current;

    if (!authenticated) {
      abortRef.current = null;
      clearPrivateState();
      setErrorMsg(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;

    const [projRes, sessRes] = await Promise.allSettled([
      fetch("/api/integrations/projects", { cache: "no-store", signal: controller.signal }),
      fetch("/api/data/sessions", { cache: "no-store", signal: controller.signal }),
    ]);

    if (!mountedRef.current || seq !== loadSeqRef.current) return;

    let loadedItems = false;
    if (projRes.status === "fulfilled" && projRes.value.ok) {
      const payload = (await projRes.value.json().catch(() => null)) as ProjectsResponse | null;
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      if (payload) {
        const nextProjects = Array.isArray(payload.projects) ? payload.projects : [];
        const nextTasks = Array.isArray(payload.tasks) ? payload.tasks : [];
        loadedItems = nextProjects.length > 0 || nextTasks.length > 0;
        setProjects(nextProjects);
        setTasks(nextTasks);
        setErrorMsg(null);
        setUpstreamWarning(
          getUpstreamWarning(payload.lifeStatus, payload.notionStatus, loadedItems)
        );
      } else {
        setErrorMsg("Could not read projects response");
      }
    } else if (projRes.status === "fulfilled" && (projRes.value.status === 401 || projRes.value.status === 423)) {
      clearPrivateState();
      setErrorMsg(
        projRes.value.status === 423
          ? "Unlock PIN to view projects"
          : "Sign in to view projects and tasks"
      );
    } else if (projRes.status === "rejected" && (projRes.reason as { name?: string })?.name === "AbortError") {
      return;
    } else {
      const statusCode = projRes.status === "fulfilled" ? projRes.value.status : null;
      setErrorMsg(
        statusCode ? `Could not load projects (HTTP ${statusCode})` : "Could not load projects"
      );
    }

    if (sessRes.status === "fulfilled" && sessRes.value.ok) {
      const sessPayload = (await sessRes.value.json().catch(() => null)) as { sessions?: TimeSessionLite[] } | null;
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      if (sessPayload && Array.isArray(sessPayload.sessions)) {
        setTimeMap(buildWeeklyTimeMap(sessPayload.sessions));
      }
    }

    setLoading(false);
  }, [authenticated, clearPrivateState]);

  useEffect(() => {
    if (!authenticated) {
      abortRef.current?.abort();
      abortRef.current = null;
      loadSeqRef.current += 1;
      clearPrivateState();
      setErrorMsg(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    load();
    window.addEventListener("refreshData", load);
    return () => window.removeEventListener("refreshData", load);
  }, [authenticated, clearPrivateState, load]);

  const cycleTaskStatus = async (task: TaskItem, reverse = false) => {
    const key = taskKey(task);
    const seq = (taskSeqRef.current.get(key) ?? 0) + 1;
    taskSeqRef.current.set(key, seq);
    clearRemovalTimer(key);

    const map = reverse ? TASK_STATUS_CYCLE_PREV : TASK_STATUS_CYCLE;
    const next = map[task.status] ?? "In Progress";

    setErrorMsg(null);
    setTasks((prev) => prev.map((t) => (taskKey(t) === key ? { ...t, status: next } : t)));

    const res = await fetch("/api/integrations/projects", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: task.id, status: next, source: task.source ?? "notion" }),
    }).catch(() => null);

    if (!mountedRef.current || taskSeqRef.current.get(key) !== seq) return;

    if (!res || !res.ok) {
      const errBody = (await res?.json().catch(() => ({}))) as { error?: string } | undefined;
      clearRemovalTimer(key);
      setErrorMsg(errBody?.error ?? "Could not update task status");
      setTasks((prev) => prev.map((t) => (taskKey(t) === key ? task : t)));
      return;
    }

    if (next === "Done" && !reverse) {
      const timerId = setTimeout(() => {
        removalTimersRef.current.delete(key);
        if (!mountedRef.current || taskSeqRef.current.get(key) !== seq) return;
        setTasks((prev) => prev.filter((t) => !(taskKey(t) === key && t.status === "Done")));
      }, DONE_REMOVE_MS);
      removalTimersRef.current.set(key, timerId);
    }
  };

  const submitTask = async (projectName: string) => {
    const title = newTask.trim();
    if (!title || savingTask) return;
    setSavingTask(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/integrations/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "task", data: { title, project: projectName, status: "Todo", priority: "Medium" } }),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; source?: "notion" | "dav"; error?: string };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setErrorMsg(body.error ?? "Could not add task");
        return;
      }
      setNewTask("");
      setAddingTask(null);
      if (body.id) {
        setTasks((prev) => [
          ...prev,
          { id: body.id!, title, project: projectName, priority: "Medium", status: "Todo", deadline: null, is_public: false, url: "", source: body.source ?? "notion" },
        ]);
      } else {
        await load();
      }
    } catch {
      if (mountedRef.current) setErrorMsg("Network error");
    } finally {
      if (mountedRef.current) setSavingTask(false);
    }
  };

  const submitProject = async () => {
    const name = newProjectName.trim();
    if (!name || savingProject) return;
    setSavingProject(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/integrations/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "project", data: { name, category: newProjectCategory, color: newProjectColor, status: "Active" } }),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; source?: "notion" | "dav"; error?: string };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setErrorMsg(body.error ?? "Could not create project");
        return;
      }
      setNewProjectName("");
      setAddingProject(false);
      if (body.id) {
        setProjects((prev) => [
          ...prev,
          { id: body.id!, name, status: "Active", color: newProjectColor, category: newProjectCategory, is_public: false, url: "", source: body.source ?? "notion" },
        ]);
      } else {
        await load();
      }
    } catch {
      if (mountedRef.current) setErrorMsg("Network error");
    } finally {
      if (mountedRef.current) setSavingProject(false);
    }
  };

  const toggleGroupExpanded = (groupKey: string) => {
    setExpandedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }));
  };

  const filtered = useMemo(
    () => filterAndSortProjects(projects, tasks, filter, search, timeMap),
    [projects, tasks, filter, search, timeMap]
  );

  const unmatchedTasks = useMemo(
    () => getUnmatchedTasks(projects, tasks, filter, search),
    [projects, tasks, filter, search]
  );

  const renderTaskRow = (t: TaskItem, muted: boolean, showProjectLabel = false) => {
    const href = safeExternalHref(t.url);
    const overdue = isTaskOverdue(t.deadline);
    const deadlineText = fmtTaskDeadline(t.deadline);
    const key = taskKey(t);
    return (
      <div key={key} className={`task-item${t.status === "In Progress" ? " in-progress" : ""}`}>
        <button
          type="button"
          className={`task-status-btn ${TASK_STATUS_CLASS[t.status] ?? ""}`}
          disabled={!authenticated}
          aria-label={
            authenticated
              ? `${t.title} — ${t.status}. Click to advance, Shift+click to go back`
              : `${t.title} — ${t.status}`
          }
          title={authenticated ? `${t.status} — click to advance, shift+click to go back` : t.status}
          onClick={(e) => authenticated && cycleTaskStatus(t, e.shiftKey)}
        />
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className={`task-title${muted ? " muted" : ""}`}>
            {t.title}
          </a>
        ) : (
          <span className={`task-title${muted ? " muted" : ""}`}>{t.title}</span>
        )}
        {showProjectLabel && t.project.trim() && (
          <span className="task-project-tag">{t.project.trim()}</span>
        )}
        {deadlineText && (
          <span className={`task-deadline${overdue ? " overdue" : ""}`}>
            {deadlineText}
          </span>
        )}
      </div>
    );
  };

  if (!authenticated) {
    return (
      <div className="project-tracker glass-sm feed-widget">
        <div className="feed-widget-header">Projects</div>
        <div className="feed-empty">Sign in to view projects and tasks</div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="project-tracker glass-sm feed-widget">
        <div className="feed-widget-header">Projects</div>
        <div className="feed-empty">Loading…</div>
      </div>
    );
  }

  const unmatchedInProgress = unmatchedTasks.filter((t) => t.status === "In Progress");
  const unmatchedTodo = unmatchedTasks.filter((t) => t.status === "Todo");
  const unmatchedExpanded = Boolean(expandedGroups["__unmatched__"]);
  const visibleUnmatchedTodo = unmatchedExpanded ? unmatchedTodo : unmatchedTodo.slice(0, TODO_PREVIEW_LIMIT);

  return (
    <div className="project-tracker glass-sm feed-widget">
      <div className="feed-widget-header">
        <span>Projects</span>
        <div className="project-filter-bar" role="tablist" aria-label="Filter projects by category">
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={filter === f && !search.trim()}
              className={`project-filter-pill${filter === f && !search.trim() ? " active" : ""}`}
              onClick={() => { setFilter(f); setSearch(""); }}
            >
              {f}
            </button>
          ))}
        </div>
        <input
          className="project-search-input"
          type="search"
          placeholder="Search…"
          aria-label="Search projects"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {authenticated && (
          <button
            type="button"
            className="feed-header-btn"
            onClick={() => setAddingProject((v) => !v)}
            title={addingProject ? "Cancel" : "Add project"}
            aria-label={addingProject ? "Cancel adding project" : "Add project"}
          >
            {addingProject ? "×" : "+"}
          </button>
        )}
      </div>

      {addingProject && (
        <div className="project-add-form">
          <input
            className="project-add-input"
            autoFocus
            disabled={savingProject}
            placeholder="Project name…"
            value={newProjectName}
            onChange={(e) => setNewProjectName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submitProject();
              if (e.key === "Escape" && !savingProject) setAddingProject(false);
            }}
          />
          <select
            aria-label="Category"
            className="project-add-select"
            disabled={savingProject}
            value={newProjectCategory}
            onChange={(e) => setNewProjectCategory(e.target.value)}
          >
            {CREATE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select
            aria-label="Color"
            className="project-add-select"
            disabled={savingProject}
            value={newProjectColor}
            onChange={(e) => setNewProjectColor(e.target.value)}
          >
            {COLORS.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <button
            type="button"
            className="task-add-btn"
            disabled={savingProject || !newProjectName.trim()}
            onClick={submitProject}
          >
            {savingProject ? "…" : "Add"}
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="project-status-row">
          <div className="feed-error">{errorMsg}</div>
          <button type="button" className="project-retry-btn" onClick={load}>
            Retry
          </button>
        </div>
      )}
      {upstreamWarning && (
        <div className="project-status-row">
          <div className="project-status-warn">{upstreamWarning}</div>
          <button type="button" className="project-retry-btn" onClick={load}>
            Retry
          </button>
        </div>
      )}

      <div className="feed-scroll project-list">
        {filtered.length === 0 && unmatchedTasks.length === 0 && !addingProject && (
          <div className="feed-empty">
            {search.trim()
              ? `No projects or tasks matching "${search.trim()}"`
              : `No active ${filter === "All" ? "" : `${filter} `}projects`}
          </div>
        )}

        {filtered.map((proj) => {
          const pKey = projectKey(proj);
          const projTasks = tasksForProject(tasks, proj.name);
          const inProgress = projTasks.filter((t) => t.status === "In Progress");
          const todo = projTasks.filter((t) => t.status === "Todo");
          const isExpanded = Boolean(expandedGroups[pKey]);
          const visibleTodo = isExpanded ? todo : todo.slice(0, TODO_PREVIEW_LIMIT);
          const accent = COLOR_MAP[proj.color] ?? COLOR_MAP.purple;
          const timeLogged = timeMap[normalizeKey(proj.name)] ?? 0;
          const isRunning = timers.some((t) => normalizeKey(t.label) === normalizeKey(proj.name));
          const srcLabel = proj.source === "dav" ? "DAV" : "Notion";
          const projHref = safeExternalHref(proj.url);

          return (
            <div key={pKey} className="project-card" style={{ "--accent": accent } as React.CSSProperties}>
              <div className="project-card-header">
                <span className="project-dot" style={{ background: accent }} />
                {projHref ? (
                  <a href={projHref} target="_blank" rel="noopener noreferrer" className="project-name">{proj.name}</a>
                ) : (
                  <span className="project-name">{proj.name}</span>
                )}
                <span className={`project-source-badge source-${proj.source ?? "notion"}`}>{srcLabel}</span>
                {proj.category && <span className="project-category">{proj.category}</span>}
                {timeLogged > 0 && <span className="project-time" title="Logged this week">{fmtTime(timeLogged)}</span>}
                <button
                  type="button"
                  className={`focus-trigger-btn${isRunning ? " running" : ""}`}
                  title={isRunning ? `Focusing on ${proj.name}` : `Start focus timer for ${proj.name}`}
                  onClick={() => start(proj.name)}
                >
                  {isRunning ? "● Live" : "▶ Focus"}
                </button>
              </div>

              {inProgress.length > 0 && (
                <div className="project-tasks">
                  {inProgress.map((t) => renderTaskRow(t, false))}
                </div>
              )}

              {todo.length > 0 && (
                <div className="project-tasks todo-tasks">
                  {visibleTodo.map((t) => renderTaskRow(t, true))}
                  {todo.length > TODO_PREVIEW_LIMIT && (
                    <button
                      type="button"
                      className="task-more-btn"
                      aria-expanded={isExpanded}
                      onClick={() => toggleGroupExpanded(pKey)}
                    >
                      {isExpanded ? "Show less" : `+${todo.length - TODO_PREVIEW_LIMIT} more`}
                    </button>
                  )}
                </div>
              )}

              {authenticated && addingTask === proj.name ? (
                <div className="task-add-row">
                  <input
                    className="task-add-input"
                    autoFocus
                    disabled={savingTask}
                    placeholder="New task…"
                    value={newTask}
                    onChange={(e) => setNewTask(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") submitTask(proj.name);
                      if (e.key === "Escape" && !savingTask) setAddingTask(null);
                    }}
                  />
                  <button
                    type="button"
                    className="task-add-btn"
                    disabled={savingTask || !newTask.trim()}
                    onClick={() => submitTask(proj.name)}
                  >
                    {savingTask ? "…" : "+"}
                  </button>
                </div>
              ) : authenticated ? (
                <button type="button" className="task-add-trigger" onClick={() => setAddingTask(proj.name)}>
                  + add task
                </button>
              ) : null}
            </div>
          );
        })}

        {unmatchedTasks.length > 0 && (
          <div className="project-card project-card-unmatched" style={{ "--accent": "rgba(148,163,184,0.75)" } as React.CSSProperties}>
            <div className="project-card-header">
              <span className="project-dot" style={{ background: "rgba(148,163,184,0.75)" }} />
              <span className="project-name">Other tasks</span>
              <span className="project-category">{unmatchedTasks.length}</span>
            </div>
            {unmatchedInProgress.length > 0 && (
              <div className="project-tasks">
                {unmatchedInProgress.map((t) => renderTaskRow(t, false, true))}
              </div>
            )}
            {unmatchedTodo.length > 0 && (
              <div className="project-tasks todo-tasks">
                {visibleUnmatchedTodo.map((t) => renderTaskRow(t, true, true))}
                {unmatchedTodo.length > TODO_PREVIEW_LIMIT && (
                  <button
                    type="button"
                    className="task-more-btn"
                    aria-expanded={unmatchedExpanded}
                    onClick={() => toggleGroupExpanded("__unmatched__")}
                  >
                    {unmatchedExpanded ? "Show less" : `+${unmatchedTodo.length - TODO_PREVIEW_LIMIT} more`}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
