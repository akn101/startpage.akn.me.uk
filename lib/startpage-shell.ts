export type DimLevel = 0 | 25 | 50 | 75 | 90;

export const DIM_LEVELS: readonly DimLevel[] = [0, 25, 50, 75, 90];
export const DEFAULT_BG_BRIGHTNESS = 100;
export const MIN_BG_BRIGHTNESS = 10;
export const MAX_BG_BRIGHTNESS = 200;
export const DEFAULT_DISPLAY_IDLE_MS = 10 * 60 * 1000;
export const MIN_DISPLAY_IDLE_MINUTES = 1;
export const MAX_DISPLAY_IDLE_MINUTES = 1440;
export const MIN_BUBBLES = 8;
export const MAX_BUBBLES = 48;

const NON_PALETTE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT", "OPTION"]);
const SPACE_ACTIVATED_TAGS = new Set(["BUTTON", "A", "SUMMARY"]);
const SPACE_ACTIVATED_ROLES = new Set([
  "button",
  "tab",
  "checkbox",
  "radio",
  "switch",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "link",
]);

function parseStrictNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

export function parseDimLevel(raw: unknown): DimLevel | null {
  const n = parseStrictNumber(raw);
  if (n === null) return null;
  return (DIM_LEVELS as readonly number[]).includes(n) ? (n as DimLevel) : null;
}

export function parseBgBrightness(raw: unknown): number {
  const n = parseStrictNumber(raw);
  if (n === null) return DEFAULT_BG_BRIGHTNESS;
  return Math.min(MAX_BG_BRIGHTNESS, Math.max(MIN_BG_BRIGHTNESS, Math.round(n)));
}

export function parseDisplayIdleMs(raw: unknown, fallbackMs = DEFAULT_DISPLAY_IDLE_MS): number {
  const mins = parseStrictNumber(raw);
  if (mins === null || mins <= 0) return fallbackMs;
  const clamped = Math.min(MAX_DISPLAY_IDLE_MINUTES, Math.max(MIN_DISPLAY_IDLE_MINUTES, mins));
  return clamped * 60_000;
}

function getDefaultStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function safeReadStorage(
  key: string,
  storage?: Pick<Storage, "getItem"> | null,
): string | null {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return null;
  try {
    return target.getItem(key);
  } catch {
    return null;
  }
}

export function safeWriteStorage(
  key: string,
  value: string,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return;
  try {
    target.setItem(key, value);
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
}

export function extractVersionId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const id = (payload as { id?: unknown }).id;
  if (typeof id !== "string") return null;
  const trimmed = id.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function shouldReloadForVersion(
  currentId: string | null,
  latestId: string | null,
  idleMs: number,
  thresholdMs: number,
): boolean {
  if (!currentId || !latestId) return false;
  if (currentId === latestId) return false;
  return Number.isFinite(idleMs) && idleMs > thresholdMs;
}

export interface PaletteKeyEventLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  tagName?: string | null;
  role?: string | null;
  isContentEditable?: boolean;
  overlayOpen?: boolean;
}

export function shouldOpenPaletteOnKey(ev: PaletteKeyEventLike): boolean {
  if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.altKey) return false;
  if (ev.isComposing || ev.keyCode === 229) return false;
  if (ev.overlayOpen) return false;
  if (ev.key.length !== 1) return false;
  if (ev.isContentEditable) return false;

  const tag = (ev.tagName ?? "").toUpperCase();
  if (NON_PALETTE_TAGS.has(tag)) return false;

  if (ev.key === " ") {
    if (SPACE_ACTIVATED_TAGS.has(tag)) return false;
    const role = (ev.role ?? "").trim().toLowerCase();
    if (role && SPACE_ACTIVATED_ROLES.has(role)) return false;
  }

  return true;
}

export function nextBubbleScale(prevDim: number, nextDim: number): number {
  if (
    !Number.isFinite(prevDim) ||
    !Number.isFinite(nextDim) ||
    prevDim <= 0 ||
    nextDim <= 0
  ) {
    return 1;
  }
  return nextDim / prevDim;
}

export function computeBubbleCount(w: number, h: number): number {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return 0;
  return Math.min(MAX_BUBBLES, Math.max(MIN_BUBBLES, Math.floor((w * h) / 40_000)));
}
