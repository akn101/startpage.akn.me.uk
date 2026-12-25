import { requireAuth } from "@/lib/auth";
import { fetchContactsPayload, toSafeContactSummary, upcomingBirthdays } from "@/lib/carddav";
import { fetchLifeCatchup, fetchLifeFriendsLocations, isLifeConfigured } from "@/lib/life-api";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;

  const params = new URL(req.url).searchParams;
  const rawDays = Number(params.get("days") ?? 30);
  const days = Number.isFinite(rawDays) ? Math.min(Math.max(Math.floor(rawDays), 1), 365) : 30;
  const q = (params.get("q") ?? "").trim().toLowerCase();

  const [contactsRes, catchupRes, friendsRes] = await Promise.allSettled([
    fetchContactsPayload(),
    fetchLifeCatchup(days),
    fetchLifeFriendsLocations(),
  ]);

  const cardData =
    contactsRes.status === "fulfilled"
      ? contactsRes.value
      : { contacts: [], status: "error" as const };

  const birthdays = upcomingBirthdays(cardData.contacts, days);

  // Strip raw phone numbers from contact list payloads
  let contacts = cardData.contacts.map(toSafeContactSummary);
  if (q) {
    contacts = contacts.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.org && c.org.toLowerCase().includes(q)) ||
        c.emails.some((e) => e.toLowerCase().includes(q))
    );
  }
  contacts = contacts.slice(0, 200);

  const catchups =
    catchupRes.status === "fulfilled" && catchupRes.value.ok ? catchupRes.value.data ?? null : null;
  const friends =
    friendsRes.status === "fulfilled" && friendsRes.value.ok ? friendsRes.value.data ?? null : null;

  return Response.json({
    birthdays,
    contacts,
    catchups,
    friends,
    carddavStatus: cardData.status,
    lifeConfigured: isLifeConfigured(),
    fetchedAt: new Date().toISOString(),
  });
}
