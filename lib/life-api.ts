const DEFAULT_LIFE_API_URL = "https://life.akn.me.uk";
const LIFE_TIMEOUT_MS = 6000;

function lifeCfg() {
  const rawUrl = (process.env.LIFE_API_URL ?? "").trim() || DEFAULT_LIFE_API_URL;
  const token = (process.env.LIFE_API_TOKEN ?? "").trim();
  return {
    baseUrl: rawUrl.replace(/\/+$/, ""),
    token,
  };
}

export function isLifeConfigured(): boolean {
  return lifeCfg().token.length > 0;
}

export interface LifeResult<T = unknown> {
  configured: boolean;
  ok: boolean;
  status?: number;
  data?: T;
  error?: string;
}

export async function lifeGet<T = unknown>(path: string): Promise<LifeResult<T>> {
  const { baseUrl, token } = lifeCfg();
  if (!token) return { configured: false, ok: false };

  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(LIFE_TIMEOUT_MS),
    });
    if (!res.ok) {
      return { configured: true, ok: false, status: res.status, error: `Upstream returned ${res.status}` };
    }
    const data = (await res.json()) as T;
    return { configured: true, ok: true, status: res.status, data };
  } catch {
    return { configured: true, ok: false, error: "Life API request failed" };
  }
}

export async function lifePost<T = unknown>(path: string, body: unknown): Promise<LifeResult<T>> {
  const { baseUrl, token } = lifeCfg();
  if (!token) return { configured: false, ok: false, error: "LIFE_API_TOKEN not configured" };

  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(LIFE_TIMEOUT_MS),
    });
    if (!res.ok) {
      return { configured: true, ok: false, status: res.status, error: `Upstream returned ${res.status}` };
    }
    const data = (await res.json().catch(() => ({ ok: true }))) as T;
    return { configured: true, ok: true, status: res.status, data };
  } catch {
    return { configured: true, ok: false, error: "Life API request failed" };
  }
}

export async function lifePatch<T = unknown>(path: string, body: unknown): Promise<LifeResult<T>> {
  const { baseUrl, token } = lifeCfg();
  if (!token) return { configured: false, ok: false, error: "LIFE_API_TOKEN not configured" };

  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(LIFE_TIMEOUT_MS),
    });
    if (!res.ok) {
      return { configured: true, ok: false, status: res.status, error: `Upstream returned ${res.status}` };
    }
    const data = (await res.json().catch(() => ({ ok: true }))) as T;
    return { configured: true, ok: true, status: res.status, data };
  } catch {
    return { configured: true, ok: false, error: "Life API request failed" };
  }
}

export async function fetchLifeProjects(): Promise<LifeResult> {
  return lifeGet("/life/projects");
}

function unwrapSettled<T>(r: PromiseSettledResult<LifeResult<T>>): T | null {
  if (r.status !== "fulfilled") return null;
  if (!r.value.ok) return null;
  return r.value.data ?? null;
}

export async function fetchLifeSnapshot() {
  if (!isLifeConfigured()) {
    return { configured: false as const };
  }

  const [brief, pursuits, food, activities] = await Promise.allSettled([
    lifeGet("/aria/brief"),
    lifeGet("/life/pursuits?days=14"),
    lifeGet("/life/food?days=2"),
    lifeGet("/life/activities"),
  ]);

  return {
    configured: true as const,
    brief: unwrapSettled(brief),
    pursuits: unwrapSettled(pursuits),
    food: unwrapSettled(food),
    activities: unwrapSettled(activities),
    errors: {
      brief: brief.status === "fulfilled" && !brief.value.ok,
      pursuits: pursuits.status === "fulfilled" && !pursuits.value.ok,
      food: food.status === "fulfilled" && !food.value.ok,
      activities: activities.status === "fulfilled" && !activities.value.ok,
    },
    fetchedAt: new Date().toISOString(),
  };
}

export async function fetchLifeCatchup(days = 30): Promise<LifeResult> {
  const safeDays = Math.min(Math.max(Math.floor(days), 1), 365);
  return lifeGet(`/people/catchup?days=${safeDays}`);
}

export async function fetchLifeFriendsLocations(): Promise<LifeResult> {
  return lifeGet("/friends/locations");
}

export type BriefingKind = "auto" | "morning" | "midday" | "evening" | "weekly";

export async function fetchLifeBriefing(kind: BriefingKind = "auto"): Promise<LifeResult> {
  return lifeGet(`/life/briefings/latest?kind=${encodeURIComponent(kind)}&audience=dashboard`);
}

export async function fetchLifeMusic(): Promise<LifeResult> {
  return lifeGet("/life/music");
}

export type MusicControlAction = "play_pause" | "next" | "prev" | "volume_set" | "airplay_select";

export interface MusicControlInput {
  action: MusicControlAction;
  value?: number;
  target_device?: string;
}

export async function controlLifeMusic(input: MusicControlInput): Promise<LifeResult> {
  return lifePost("/life/music/control", input);
}

export type LifePostInput =
  | {
      kind: "pursuit";
      pursuit: string;
      duration_min?: number;
      category?: string;
      note?: string;
    }
  | {
      kind: "food";
      description: string;
      meal_type?: string;
      calories?: number;
      protein_g?: number;
      carbs_g?: number;
      fat_g?: number;
      water_ml?: number;
    }
  | {
      kind: "water";
      water_ml: number;
    };

function cleanOptionalNumber(val: unknown, max: number): number | undefined | null {
  if (val === undefined || val === null || val === "") return undefined;
  if (typeof val !== "number" || !Number.isFinite(val) || val < 0 || val > max) return null;
  return val;
}

export function validateLifePost(raw: unknown): { ok: true; value: LifePostInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Invalid JSON body" };
  const obj = raw as Record<string, unknown>;

  if (obj.kind === "pursuit") {
    const pursuit = typeof obj.pursuit === "string" ? obj.pursuit.trim() : "";
    if (!pursuit || pursuit.length > 200) return { ok: false, error: "pursuit is required (1-200 chars)" };
    const duration_min = cleanOptionalNumber(obj.duration_min, 1440);
    if (duration_min === null) return { ok: false, error: "Invalid duration_min" };
    const category = typeof obj.category === "string" && obj.category.trim() ? obj.category.trim().slice(0, 64) : undefined;
    const note = typeof obj.note === "string" && obj.note.trim() ? obj.note.trim().slice(0, 500) : undefined;
    return {
      ok: true,
      value: { kind: "pursuit", pursuit, duration_min, category, note },
    };
  }

  if (obj.kind === "food") {
    const description = typeof obj.description === "string" ? obj.description.trim() : "";
    if (!description || description.length > 300) return { ok: false, error: "description is required (1-300 chars)" };
    const meal_type = typeof obj.meal_type === "string" && obj.meal_type.trim() ? obj.meal_type.trim().slice(0, 40) : undefined;
    const calories = cleanOptionalNumber(obj.calories, 20000);
    const protein_g = cleanOptionalNumber(obj.protein_g, 1000);
    const carbs_g = cleanOptionalNumber(obj.carbs_g, 2000);
    const fat_g = cleanOptionalNumber(obj.fat_g, 1000);
    const water_ml = cleanOptionalNumber(obj.water_ml, 10000);
    if (calories === null || protein_g === null || carbs_g === null || fat_g === null || water_ml === null) {
      return { ok: false, error: "Invalid nutrition number" };
    }
    return {
      ok: true,
      value: { kind: "food", description, meal_type, calories, protein_g, carbs_g, fat_g, water_ml },
    };
  }

  if (obj.kind === "water") {
    const water_ml = cleanOptionalNumber(obj.water_ml, 5000);
    if (water_ml === undefined || water_ml === null || water_ml <= 0) {
      return { ok: false, error: "water_ml must be a positive number (<= 5000)" };
    }
    return { ok: true, value: { kind: "water", water_ml } };
  }

  return { ok: false, error: "kind must be 'pursuit', 'food', or 'water'" };
}

export async function postLifeEntry(input: LifePostInput): Promise<LifeResult> {
  if (input.kind === "pursuit") {
    return lifePost("/life/pursuits", {
      pursuit: input.pursuit,
      ...(input.duration_min !== undefined ? { duration_min: input.duration_min } : {}),
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    });
  }

  if (input.kind === "food") {
    return lifePost("/life/food", {
      description: input.description,
      ...(input.meal_type !== undefined ? { meal_type: input.meal_type } : {}),
      ...(input.calories !== undefined ? { calories: input.calories } : {}),
      ...(input.protein_g !== undefined ? { protein_g: input.protein_g } : {}),
      ...(input.carbs_g !== undefined ? { carbs_g: input.carbs_g } : {}),
      ...(input.fat_g !== undefined ? { fat_g: input.fat_g } : {}),
      ...(input.water_ml !== undefined ? { water_ml: input.water_ml } : {}),
    });
  }

  return lifePost("/life/food", {
    description: "Water",
    meal_type: "drink",
    water_ml: input.water_ml,
  });
}
