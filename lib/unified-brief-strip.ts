export type BriefingTab = "morning" | "midday" | "evening" | "weekly";

export interface BriefingDoc {
  id?: string;
  kind?: string;
  title?: string;
  summary?: string;
  highlights?: string[];
  body_md?: string;
  created_at?: string;
}

export interface BriefingApiResponse {
  configured: boolean;
  ok?: boolean;
  active_kind?: string | null;
  briefing?: Record<string, unknown> | null;
  recent?: unknown[];
  error?: string;
  fetchedAt?: string;
}

export interface TrackInfo {
  id?: string;
  title: string;
  artist: string | null;
  album: string | null;
  source: string;
  isPlaying: boolean;
  streamUrl?: string | null;
}

export interface AirPlayDevice {
  name: string;
  active: boolean;
}

export interface SubsonicTrack {
  id: string;
  title: string;
  artist: string | null;
  album: string | null;
  coverUrl: string | null;
  streamUrl: string;
  duration: number | null;
}

export interface MusicApiResponse {
  configured: boolean;
  lifeConfigured?: boolean;
  subsonicConfigured?: boolean;
  navidromeUrl?: string;
  life?: Record<string, unknown> | null;
  lifeError?: boolean;
  subsonic?: {
    configured: boolean;
    nowPlaying: SubsonicTrack[];
    random: SubsonicTrack[];
    error?: boolean;
  };
  fetchedAt?: string;
}

export type BriefingBlock =
  | { kind: "heading"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "p"; text: string };

export const DEFAULT_NAVIDROME_URL = "https://cloud.akn.me.uk/music";

export const BRIEF_TABS: readonly { id: BriefingTab; label: string }[] = [
  { id: "morning", label: "Morning" },
  { id: "midday", label: "Midday" },
  { id: "evening", label: "Evening" },
  { id: "weekly", label: "Weekly" },
];

export function isBriefingTab(value: unknown): value is BriefingTab {
  return value === "morning" || value === "midday" || value === "evening" || value === "weekly";
}

export function localSlotKind(hour = new Date().getHours()): "morning" | "midday" | "evening" {
  if (hour >= 5 && hour < 13) return "morning";
  if (hour >= 13 && hour < 18) return "midday";
  return "evening";
}

export function briefingHeading(kind: string | null | undefined, hour?: number): string {
  const k = (kind ?? "").toLowerCase();
  if (k === "morning") return "Morning Briefing";
  if (k === "midday") return "Midday Pulse";
  if (k === "evening") return "Evening Recap";
  if (k === "weekly") return "Weekly Digest";
  const slot = localSlotKind(hour);
  if (slot === "morning") return "Morning Briefing";
  if (slot === "midday") return "Midday Pulse";
  return "Evening Recap";
}

export function formatFreshness(iso?: string, nowMs = Date.now()): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.max(0, Math.round((nowMs - ts) / 60_000));
  if (diffMin < 2) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

export function safeExternalUrl(url: unknown, fallback = DEFAULT_NAVIDROME_URL): string {
  if (typeof url !== "string") return fallback;
  const trimmed = url.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    /* fall through */
  }
  return fallback;
}

export function safeStreamUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/api/music/subsonic/stream/")) {
    if (trimmed.includes("..") || trimmed.includes("\\") || /\s/.test(trimmed)) return null;
    return trimmed;
  }
  if (trimmed.startsWith("//")) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    /* invalid URL */
  }
  return null;
}

export function isBriefingApiResponse(raw: unknown): raw is BriefingApiResponse {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  return typeof (raw as { configured?: unknown }).configured === "boolean";
}

export function isMusicApiResponse(raw: unknown): raw is MusicApiResponse {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  return typeof (raw as { configured?: unknown }).configured === "boolean";
}

export function parseBriefingDoc(raw: Record<string, unknown> | null | undefined): BriefingDoc | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const title =
    (typeof raw.title === "string" && raw.title.trim()) ||
    (typeof raw.headline === "string" && raw.headline.trim()) ||
    undefined;
  const summary =
    (typeof raw.summary === "string" && raw.summary.trim()) ||
    (typeof raw.tldr === "string" && raw.tldr.trim()) ||
    (typeof raw.excerpt === "string" && raw.excerpt.trim()) ||
    undefined;
  const rawHighlights = Array.isArray(raw.highlights)
    ? raw.highlights
    : Array.isArray(raw.bullets)
      ? raw.bullets
      : [];
  const highlights = rawHighlights
    .map((h) => (typeof h === "string" ? h.trim() : ""))
    .filter(Boolean)
    .slice(0, 6);
  const body_md =
    (typeof raw.body_md === "string" && raw.body_md.trim()) ||
    (typeof raw.body === "string" && raw.body.trim()) ||
    (typeof raw.markdown === "string" && raw.markdown.trim()) ||
    (typeof raw.content === "string" && raw.content.trim()) ||
    undefined;
  const created_at =
    (typeof raw.created_at === "string" && raw.created_at) ||
    (typeof raw.generated_at === "string" && raw.generated_at) ||
    (typeof raw.updated_at === "string" && raw.updated_at) ||
    (typeof raw.date === "string" && raw.date) ||
    undefined;
  const kind = typeof raw.kind === "string" ? raw.kind : undefined;
  const id = typeof raw.id === "string" ? raw.id : undefined;

  if (!title && !summary && highlights.length === 0 && !body_md) return null;
  return { id, kind, title, summary, highlights, body_md, created_at };
}

export function extractSubsonicTracks(raw: unknown): SubsonicTrack[] {
  if (!Array.isArray(raw)) return [];
  const out: SubsonicTrack[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    const streamUrl = safeStreamUrl(obj.streamUrl);
    if (!id || !title || !streamUrl) continue;
    out.push({
      id,
      title,
      artist: typeof obj.artist === "string" && obj.artist.trim() ? obj.artist.trim() : null,
      album: typeof obj.album === "string" && obj.album.trim() ? obj.album.trim() : null,
      coverUrl: typeof obj.coverUrl === "string" && obj.coverUrl.trim() ? obj.coverUrl.trim() : null,
      streamUrl,
      duration: typeof obj.duration === "number" && Number.isFinite(obj.duration) ? obj.duration : null,
    });
  }
  return out;
}

export function extractTrack(
  life: Record<string, unknown> | null | undefined,
  subNp: SubsonicTrack[]
): TrackInfo | null {
  const candidates: { obj: Record<string, unknown>; source: string }[] = [];
  if (life && typeof life === "object" && !Array.isArray(life)) {
    if (life.now_playing && typeof life.now_playing === "object" && !Array.isArray(life.now_playing)) {
      candidates.push({ obj: life.now_playing as Record<string, unknown>, source: "Mac" });
    }
    if (life.nowPlaying && typeof life.nowPlaying === "object" && !Array.isArray(life.nowPlaying)) {
      candidates.push({ obj: life.nowPlaying as Record<string, unknown>, source: "Mac" });
    }
    const mac = life.mac && typeof life.mac === "object" && !Array.isArray(life.mac)
      ? (life.mac as Record<string, unknown>)
      : null;
    if (mac?.now_playing && typeof mac.now_playing === "object" && !Array.isArray(mac.now_playing)) {
      candidates.push({ obj: mac.now_playing as Record<string, unknown>, source: "Mac" });
    }
    if (mac?.title && typeof mac.title === "string") {
      candidates.push({ obj: mac, source: "Mac" });
    }
    const am = life.apple_music && typeof life.apple_music === "object" && !Array.isArray(life.apple_music)
      ? (life.apple_music as Record<string, unknown>)
      : null;
    if (am?.now_playing && typeof am.now_playing === "object" && !Array.isArray(am.now_playing)) {
      candidates.push({ obj: am.now_playing as Record<string, unknown>, source: "Apple Music" });
    }
    if (am?.title && typeof am.title === "string") {
      candidates.push({ obj: am, source: "Apple Music" });
    }
    const navi = life.navidrome && typeof life.navidrome === "object" && !Array.isArray(life.navidrome)
      ? (life.navidrome as Record<string, unknown>)
      : null;
    if (navi?.now_playing && typeof navi.now_playing === "object" && !Array.isArray(navi.now_playing)) {
      candidates.push({ obj: navi.now_playing as Record<string, unknown>, source: "Navidrome" });
    }
    if (navi?.title && typeof navi.title === "string") {
      candidates.push({ obj: navi, source: "Navidrome" });
    }
  }

  for (const { obj, source } of candidates) {
    const title =
      typeof obj.title === "string"
        ? obj.title.trim()
        : typeof obj.name === "string"
          ? obj.name.trim()
          : "";
    if (!title) continue;
    const artist = typeof obj.artist === "string" && obj.artist.trim() ? obj.artist.trim() : null;
    const album = typeof obj.album === "string" && obj.album.trim() ? obj.album.trim() : null;
    const src = typeof obj.source === "string" && obj.source.trim() ? obj.source.trim() : source;
    const isPlaying =
      obj.is_playing === true ||
      obj.playing === true ||
      (typeof obj.state === "string" && obj.state.toLowerCase() === "playing");
    return { title, artist, album, source: src, isPlaying };
  }

  if (Array.isArray(subNp)) {
    for (const t of subNp) {
      if (!t || typeof t.title !== "string" || !t.title.trim()) continue;
      return {
        id: t.id,
        title: t.title.trim(),
        artist: typeof t.artist === "string" && t.artist.trim() ? t.artist.trim() : null,
        album: typeof t.album === "string" && t.album.trim() ? t.album.trim() : null,
        source: "Navidrome",
        isPlaying: true,
        streamUrl: safeStreamUrl(t.streamUrl),
      };
    }
  }
  return null;
}

export function extractAirPlayDevices(life: Record<string, unknown> | null | undefined): AirPlayDevice[] {
  if (!life || typeof life !== "object" || Array.isArray(life)) return [];
  const rawList = Array.isArray(life.airplay_devices)
    ? life.airplay_devices
    : Array.isArray(life.airplayDevices)
      ? life.airplayDevices
      : Array.isArray(life.devices)
        ? life.devices
        : [];
  const seen = new Map<string, AirPlayDevice>();
  for (const item of rawList) {
    if (typeof item === "string" && item.trim()) {
      const name = item.trim();
      if (!seen.has(name)) seen.set(name, { name, active: false });
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      const o = item as Record<string, unknown>;
      const name = typeof o.name === "string" ? o.name.trim() : "";
      if (!name) continue;
      const active = o.active === true || o.selected === true;
      const existing = seen.get(name);
      if (!existing || (active && !existing.active)) {
        seen.set(name, { name, active });
      }
    }
  }
  return Array.from(seen.values());
}

export function parseBriefingBlocks(md: string): BriefingBlock[] {
  const lines = md.split(/\r?\n/);
  const blocks: BriefingBlock[] = [];
  let listBuf: string[] = [];

  const flushList = () => {
    if (listBuf.length > 0) {
      blocks.push({ kind: "list", items: listBuf });
      listBuf = [];
    }
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      flushList();
      continue;
    }
    if (/^#{1,4}\s+/.test(line)) {
      flushList();
      blocks.push({ kind: "heading", text: line.replace(/^#{1,4}\s+/, "") });
      continue;
    }
    if (/^[-*•]\s+/.test(line)) {
      listBuf.push(line.replace(/^[-*•]\s+/, ""));
      continue;
    }
    flushList();
    blocks.push({ kind: "p", text: line });
  }
  flushList();
  return blocks;
}

export function normalizeStripError(
  status: number,
  payload: unknown,
  fallback: string
): string {
  if (status === 401) return "Session expired — sign in again";
  if (status === 423) return "Unlock PIN to view";
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const err = (payload as { error?: unknown }).error;
    if (typeof err === "string") {
      const trimmed = err.trim();
      if (trimmed && trimmed.length <= 120) return trimmed;
    }
  }
  if (status === 502 || status === 503 || status === 504) {
    return `${fallback} (HTTP ${status})`;
  }
  return `HTTP ${status}`;
}

export function getMusicWarning(
  musicRes: MusicApiResponse | null,
  loadError: string | null,
  lifeConfigured: boolean,
  subsonicOn: boolean
): string | null {
  if (loadError) return loadError;
  if (!musicRes || !musicRes.configured) return null;
  const lifeErr = musicRes.lifeError === true && lifeConfigured;
  const subErr = musicRes.subsonic?.error === true && subsonicOn;
  if (lifeErr && subErr) return "Music sources unavailable";
  if (lifeErr) return "Mac Music unavailable";
  if (subErr) return "Navidrome unavailable";
  return null;
}
