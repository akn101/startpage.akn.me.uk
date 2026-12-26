import { NO_STORE, requireAuth } from "@/lib/auth";
import {
  controlLifeMusic,
  fetchLifeMusic,
  isLifeConfigured,
  MusicControlAction,
  MusicControlInput,
} from "@/lib/life-api";
import { nowPlaying as subsonicNowPlaying, random as subsonicRandom, subsonicConfigured, Track } from "@/lib/subsonic";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NAVIDROME_URL = "https://cloud.akn.me.uk/music";
const ALLOWED_ACTIONS = new Set<MusicControlAction>([
  "play_pause",
  "next",
  "prev",
  "volume_set",
  "airplay_select",
]);

function validateMusicControl(
  raw: unknown
): { ok: true; value: MusicControlInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Invalid JSON body" };
  }
  const obj = raw as Record<string, unknown>;
  const action = typeof obj.action === "string" ? obj.action.trim() : "";
  if (!ALLOWED_ACTIONS.has(action as MusicControlAction)) {
    return {
      ok: false,
      error: "action must be one of: play_pause, next, prev, volume_set, airplay_select",
    };
  }

  if (action === "volume_set") {
    const num = Number(obj.value);
    if (obj.value === undefined || obj.value === null || !Number.isFinite(num)) {
      return { ok: false, error: "volume_set requires a numeric value" };
    }
    const clamped = Math.min(100, Math.max(0, Math.round(num)));
    const target =
      typeof obj.target_device === "string" && obj.target_device.trim()
        ? obj.target_device.trim().slice(0, 120)
        : undefined;
    return {
      ok: true,
      value: {
        action: "volume_set",
        value: clamped,
        ...(target ? { target_device: target } : {}),
      },
    };
  }

  if (action === "airplay_select") {
    const target =
      typeof obj.target_device === "string" ? obj.target_device.trim().slice(0, 120) : "";
    if (!target) {
      return { ok: false, error: "airplay_select requires target_device" };
    }
    return {
      ok: true,
      value: { action: "airplay_select", target_device: target },
    };
  }

  const target =
    typeof obj.target_device === "string" && obj.target_device.trim()
      ? obj.target_device.trim().slice(0, 120)
      : undefined;
  return {
    ok: true,
    value: {
      action: action as MusicControlAction,
      ...(target ? { target_device: target } : {}),
    },
  };
}

/** Strip any unexpected sensitive keys before forwarding upstream music payloads. */
function pickSafeObject(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const blocked = /pass|secret|token|auth|credential|cookie|apikey|api_key/i;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (blocked.test(k)) continue;
    if (Array.isArray(v)) {
      out[k] = v.map((item) =>
        item && typeof item === "object" && !Array.isArray(item) ? pickSafeObject(item) : item
      );
    } else if (v && typeof v === "object") {
      out[k] = pickSafeObject(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  const lifeOn = isLifeConfigured();
  const subOn = subsonicConfigured();

  if (!lifeOn && !subOn) {
    return Response.json(
      {
        configured: false,
        lifeConfigured: false,
        subsonicConfigured: false,
        navidromeUrl: NAVIDROME_URL,
        life: null,
        subsonic: { configured: false, nowPlaying: [] as Track[], random: [] as Track[] },
        fetchedAt: new Date().toISOString(),
      },
      { status: 200, headers: NO_STORE }
    );
  }

  const [lifeRes, subNpRes, subRandRes] = await Promise.allSettled([
    lifeOn ? fetchLifeMusic() : Promise.resolve(null),
    subOn ? subsonicNowPlaying() : Promise.resolve([] as Track[]),
    subOn ? subsonicRandom(4) : Promise.resolve([] as Track[]),
  ]);

  const lifeData =
    lifeRes.status === "fulfilled" && lifeRes.value?.ok
      ? pickSafeObject(lifeRes.value.data)
      : null;

  const subNp =
    subNpRes.status === "fulfilled" && Array.isArray(subNpRes.value)
      ? subNpRes.value.slice(0, 4)
      : [];
  const subRand =
    subRandRes.status === "fulfilled" && Array.isArray(subRandRes.value)
      ? subRandRes.value.slice(0, 4)
      : [];

  return Response.json(
    {
      configured: true,
      lifeConfigured: lifeOn,
      subsonicConfigured: subOn,
      navidromeUrl: NAVIDROME_URL,
      life: lifeData,
      lifeError: lifeOn && !lifeData,
      subsonic: {
        configured: subOn,
        nowPlaying: subNp,
        random: subRand,
        error: subOn && subNpRes.status === "rejected" && subRandRes.status === "rejected",
      },
      fetchedAt: new Date().toISOString(),
    },
    { status: 200, headers: NO_STORE }
  );
}

export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }

  const parsed = validateMusicControl(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400, headers: NO_STORE });
  }

  if (!isLifeConfigured()) {
    return Response.json(
      { configured: false, error: "Set LIFE_API_URL and LIFE_API_TOKEN in Vercel" },
      { status: 503, headers: NO_STORE }
    );
  }

  const result = await controlLifeMusic(parsed.value);
  if (!result.ok) {
    const status = result.status && result.status >= 400 && result.status < 500 ? result.status : 502;
    return Response.json(
      { configured: true, ok: false, error: result.error ?? "Life API request failed" },
      { status, headers: NO_STORE }
    );
  }

  return Response.json(
    {
      ok: true,
      configured: true,
      action: parsed.value.action,
      result: pickSafeObject(result.data) ?? result.data ?? null,
    },
    { status: 200, headers: NO_STORE }
  );
}
