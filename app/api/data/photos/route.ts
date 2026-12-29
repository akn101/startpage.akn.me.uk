import { db } from "@/lib/supabase-server";
import { isAuthenticated, NO_STORE } from "@/lib/auth";
import { normalizeStoragePath, resolvePhotoRows, safePhotoUrl } from "@/lib/photos";

export const dynamic = "force-dynamic";

export async function GET() {
  const authed = await isAuthenticated();
  let query = db
    .from("photos")
    .select("id, url, caption, is_public")
    .eq("active", true)
    .order("created_at", { ascending: false });
  if (!authed) query = query.eq("is_public", true);
  const { data, error } = await query;
  if (error) {
    return Response.json({ error: error.message }, { status: 500, headers: NO_STORE });
  }

  const photos = Array.isArray(data) ? data : [];

  // Generate signed URLs only for validated storage object paths (private bucket)
  const storagePathSet = new Set<string>();
  for (const p of photos) {
    if (!p || typeof p !== "object") continue;
    const rawUrl = (p as { url?: unknown }).url;
    if (safePhotoUrl(rawUrl)) continue;
    const storagePath = normalizeStoragePath(rawUrl);
    if (storagePath) storagePathSet.add(storagePath);
  }

  const storagePaths = [...storagePathSet];
  const signedMap: Record<string, string> = {};
  let signingError = false;

  if (storagePaths.length > 0) {
    try {
      const { data: signed, error: signErr } = await db.storage
        .from("photos")
        .createSignedUrls(storagePaths, 3600);
      if (signErr) {
        signingError = true;
      }
      if (Array.isArray(signed)) {
        for (const s of signed) {
          if (s && typeof s.path === "string") {
            const safeUrl = safePhotoUrl(s.signedUrl);
            if (safeUrl) signedMap[s.path] = safeUrl;
          }
        }
      }
      if (Object.keys(signedMap).length < storagePaths.length) {
        signingError = true;
      }
    } catch {
      signingError = true;
    }
  }

  const result = resolvePhotoRows(photos, signedMap);

  return Response.json(
    signingError ? { photos: result, signingError: true } : { photos: result },
    { headers: NO_STORE },
  );
}
