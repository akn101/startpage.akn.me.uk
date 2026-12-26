"use client";

import { useEffect, useState, useMemo } from "react";
import { useAuth } from "@/context/AuthContext";
import { useTimeTracker } from "@/context/TimeTrackerContext";

interface Project {
  id: string;
  name: string;
  status: string;
  color: string;
  category: string;
  is_public: boolean;
  url: string;
  source?: "notion" | "dav";
}

interface Task {
  id: string;
  title: string;
  project: string;
  priority: string;
  status: string;
  deadline: string | null;
  is_public: boolean;
  url: string;
  source?: "notion" | "dav";
}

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

function isOverdue(deadline: string | null): boolean {
  if (!deadline) return false;
  return new Date(deadline) < new Date();
}

function fmtDeadline(deadline: string | null): string {
  if (!deadline) return "";
  const d = new Date(deadline);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function fmtTime(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m` : "";
}

type TimeMap = Record<string, number>;
type FilterKey = "All" | "Work" | "Dev" | "Personal";

const FILTERS: FilterKey[] = ["All", "Work", "Dev", "Personal"];
const CREATE_CATEGORIES = ["Work", "Dev", "Personal", "Faith", "Music"];
const COLORS = ["purple", "blue", "green", "orange", "red"];

export default function ProjectTracker() {
  const { authenticated } = useAuth();
  const { timers, start } = useTimeTracker();
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [timeMap, setTimeMap] = useState<TimeMap>({});
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterKey>("All");
  const [search, setSearch] = useState("");
  const [addingTask, setAddingTask] = useState<string | null>(null);
  const [newTask, setNewTask] = useState("");
  const [addingProject, setAddingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectCategory, setNewProjectCategory] = useState("Work");
  const [newProjectColor, setNewProjectColor] = useState("purple");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const load = () => {
      const endpoint = authenticated ? "/api/integrations/projects" : "/api/tasks";
      Promise.all([
        fetch(endpoint, { cache: "no-store" }).then((r) => (r.ok ? r.json() : { projects: [], tasks: [] })),
        fetch("/api/data/sessions").then((r) => (r.ok ? r.json() : { sessions: [] })),
      ])
        .then(([{ projects: p, tasks: t }, { sessions: s }]) => {
          setProjects(p ?? []);
          setTasks(t ?? []);
          const weekStart = new Date();
          weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
          weekStart.setHours(0, 0, 0, 0);
          const map: TimeMap = {};
          for (const sess of s ?? []) {
            if (sess.project && sess.started_at && new Date(sess.started_at) >= weekStart) {
              map[sess.project] = (map[sess.project] ?? 0) + sess.duration_s;
            }
          }
          setTimeMap(map);
          setLoading(false);
        })
        .catch(() => setLoading(false));
    };
    load();
    window.addEventListener("refreshData", load);
    return () => window.removeEventListener("refreshData", load);
  }, [authenticated]);

  const cycleTaskStatus = async (task: Task, reverse = false) => {
    const map = reverse ? TASK_STATUS_CYCLE_PREV : TASK_STATUS_CYCLE;
    const next = map[task.status] ?? "In Progress";
    setErrorMsg(null);
    setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, status: next } : t)));
    if (next === "Done" && !reverse) {
      setTimeout(() => setTasks((prev) => prev.filter((t) => t.id !== task.id)), 900);
    }
    const res = await fetch("/api/integrations/projects", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: task.id, status: next, source: task.source ?? "notion" }),
    }).catch(() => null);
    if (!res || !res.ok) {
      setErrorMsg("Could not update task status");
      setTasks((prev) => prev.map((t) => (t.id === task.id ? task : t)));
    }
  };

  const submitTask = async (projectName: string) => {
    const title = newTask.trim();
    if (!title) return;
    setErrorMsg(null);
    setNewTask("");
    setAddingTask(null);
    try {
      const res = await fetch("/api/integrations/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "task", data: { title, project: projectName, status: "Todo", priority: "Medium" } }),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; source?: "notion" | "dav"; error?: string };
      if (!res.ok) {
        setErrorMsg(body.error ?? "Could not add task");
        return;
      }
      if (body.id) {
        setTasks((prev) => [
          ...prev,
          { id: body.id!, title, project: projectName, priority: "Medium", status: "Todo", deadline: null, is_public: false, url: "", source: body.source ?? "notion" },
        ]);
      }
    } catch {
      setErrorMsg("Network error");
    }
  };

  const submitProject = async () => {
    const name = newProjectName.trim();
    if (!name) return;
    setErrorMsg(null);
    setNewProjectName("");
    setAddingProject(false);
    try {
      const res = await fetch("/api/integrations/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "project", data: { name, category: newProjectCategory, color: newProjectColor, status: "Active" } }),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; source?: "notion" | "dav"; error?: string };
      if (!res.ok) {
        setErrorMsg(body.error ?? "Could not create project");
        return;
      }
      if (body.id) {
        setProjects((prev) => [
          ...prev,
          { id: body.id!, name, status: "Active", color: newProjectColor, category: newProjectCategory, is_public: false, url: "", source: body.source ?? "notion" },
        ]);
      }
    } catch {
      setErrorMsg("Network error");
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...projects]
      .filter((proj) => {
        const cat = (proj.category ?? "").trim().toLowerCase();
        const isSchool = cat === "school";
        const projTasks = tasks.filter((t) => t.project === proj.name);
        if (q) {
          const matchProj = proj.name.toLowerCase().includes(q) || cat.includes(q);
          const matchTask = projTasks.some((t) => t.title.toLowerCase().includes(q));
          return matchProj || matchTask;
        }
        // Hide School items by default unless explicitly searched
        if (isSchool) return false;
        if (filter === "All") return true;
        return cat === filter.toLowerCase();
      })
      .sort((a, b) => {
        const ta = timeMap[a.name] ?? 0;
        const tb = timeMap[b.name] ?? 0;
        return ta !== tb ? tb - ta : a.name.localeCompare(b.name);
      });
  }, [projects, tasks, filter, search, timeMap]);

  if (loading) {
    return (
      <div className="project-tracker glass-sm feed-widget">
        <div className="feed-widget-header">Projects</div>
        <div className="feed-empty">Loading…</div>
      </div>
    );
  }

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
            placeholder="Project name…"
            value={newProjectName}
            onChange={(e) => setNewProjectName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") submitProject(); if (e.key === "Escape") setAddingProject(false); }}
          />
          <select aria-label="Category" className="project-add-select" value={newProjectCategory} onChange={(e) => setNewProjectCategory(e.target.value)}>
            {CREATE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select aria-label="Color" className="project-add-select" value={newProjectColor} onChange={(e) => setNewProjectColor(e.target.value)}>
            {COLORS.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <button type="button" className="task-add-btn" onClick={submitProject}>Add</button>
        </div>
      )}

      {errorMsg && <div className="feed-error">{errorMsg}</div>}

      <div className="feed-scroll project-list">
        {filtered.length === 0 && !addingProject && (
          <div className="feed-empty">
            {search.trim() ? `No projects matching "${search.trim()}"` : `No active ${filter === "All" ? "" : `${filter} `}projects`}
          </div>
        )}

        {filtered.map((proj) => {
          const projTasks = tasks.filter((t) => t.project === proj.name);
          const inProgress = projTasks.filter((t) => t.status === "In Progress");
          const todo = projTasks.filter((t) => t.status === "Todo");
          const accent = COLOR_MAP[proj.color] ?? COLOR_MAP.purple;
          const timeLogged = timeMap[proj.name] ?? 0;
          const isRunning = timers.some((t) => t.label.toLowerCase() === proj.name.toLowerCase());
          const srcLabel = proj.source === "dav" ? "DAV" : "Notion";

          return (
            <div key={`${proj.source ?? "notion"}-${proj.id}`} className="project-card" style={{ "--accent": accent } as React.CSSProperties}>
              <div className="project-card-header">
                <span className="project-dot" style={{ background: accent }} />
                {proj.url ? (
                  <a href={proj.url} target="_blank" rel="noreferrer" className="project-name">{proj.name}</a>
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
                  {inProgress.map((t) => (
                    <div key={`${t.source ?? "notion"}-${t.id}`} className="task-item in-progress">
                      <button
                        type="button"
                        className={`task-status-btn ${TASK_STATUS_CLASS[t.status] ?? ""}`}
                        title={`${t.status} — click to advance, shift+click to go back`}
                        onClick={(e) => authenticated && cycleTaskStatus(t, e.shiftKey)}
                      />
                      {t.url ? (
                        <a href={t.url} target="_blank" rel="noreferrer" className="task-title">{t.title}</a>
                      ) : (
                        <span className="task-title">{t.title}</span>
                      )}
                      {t.deadline && (
                        <span className={`task-deadline${isOverdue(t.deadline) ? " overdue" : ""}`}>
                          {fmtDeadline(t.deadline)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {todo.length > 0 && (
                <div className="project-tasks todo-tasks">
                  {todo.slice(0, 3).map((t) => (
                    <div key={`${t.source ?? "notion"}-${t.id}`} className="task-item">
                      <button
                        type="button"
                        className={`task-status-btn ${TASK_STATUS_CLASS[t.status] ?? ""}`}
                        title={`${t.status} — click to advance, shift+click to go back`}
                        onClick={(e) => authenticated && cycleTaskStatus(t, e.shiftKey)}
                      />
                      <span className="task-title muted">{t.title}</span>
                      {t.deadline && (
                        <span className={`task-deadline${isOverdue(t.deadline) ? " overdue" : ""}`}>
                          {fmtDeadline(t.deadline)}
                        </span>
                      )}
                    </div>
                  ))}
                  {todo.length > 3 && <div className="task-more">+{todo.length - 3} more</div>}
                </div>
              )}

              {authenticated && addingTask === proj.name ? (
                <div className="task-add-row">
                  <input
                    className="task-add-input"
                    autoFocus
                    placeholder="New task…"
                    value={newTask}
                    onChange={(e) => setNewTask(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") submitTask(proj.name);
                      if (e.key === "Escape") setAddingTask(null);
                    }}
                  />
                  <button type="button" className="task-add-btn" onClick={() => submitTask(proj.name)}>+</button>
                </div>
              ) : authenticated ? (
                <button type="button" className="task-add-trigger" onClick={() => setAddingTask(proj.name)}>
                  + add task
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
