// web/lib/assistant/page.ts
// AA-704 — the page a question is asked on, read from the address: the key the API knows (api/app/assistant/service.py
// PAGE_KEYS; anything else is "other") and the id of the open trip or piece. No id is taken from anywhere else.
import { ROUTES } from "@/app/_kit/local/studio/portalNav";
import { activeSection } from "@/lib/nav";
import type { Ask } from "./ask";
import { uuid } from "./shapes";

export type AssistantArea = Ask["page"]["area"];
export type AskPage = Ask["page"];

const OTHER = "other";

/** The studio pages by address, the most specific first. */
const STUDIO_KEYS: readonly (readonly [string, string])[] = [
  [ROUTES.dashboard, "dashboard"],
  [ROUTES.myTours, "my-tours"],
  [ROUTES.tours, "marketplace"],
  [ROUTES.aaPrices, "aa-prices"],
  [ROUTES.brand, "brand"],
  [ROUTES.facts, "facts"],
  [ROUTES.create, "create"],
  ["/portal/create", "create"],
  [ROUTES.content, "content"],
  [ROUTES.billing, "billing"],
  [ROUTES.activity, "activity"],
  [ROUTES.settings, "settings"],
  [ROUTES.members, "members"],
  [ROUTES.addOns, "add-ons"],
  [ROUTES.integrations, "integrations"],
  ["/portal/account/trip-planner", "trip-planner"],
  ["/portal/help", "help"],
];

const idOf = (value: string | null | undefined) => (uuid(value?.toLowerCase()) as string | undefined) ?? null;

function crmPage(pathname: string): AskPage {
  const [, first, second] = pathname.split("/");
  const tripId = first === "pipeline" ? idOf(second) : null;
  const key = tripId ? "trip" : first === "onboarding" ? "onboarding" : (activeSection(pathname)?.key ?? OTHER);
  return { area: "crm", key, trip_id: tripId, piece_id: null };
}

function studioPage(pathname: string, search: string): AskPage {
  const key = STUDIO_KEYS.find(([path]) => pathname === path || pathname.startsWith(`${path}/`))?.[1] ?? OTHER;
  const pieceId = pathname === ROUTES.content ? idOf(new URLSearchParams(search).get("piece")) : null;
  return { area: "studio", key, trip_id: null, piece_id: pieceId };
}

export function askPage(area: AssistantArea, pathname: string, search: string): AskPage {
  return area === "crm" ? crmPage(pathname) : studioPage(pathname, search);
}
