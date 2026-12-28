// web/lib/assistant/labels.ts
// AA-704 — the words for a link of an answer (api/app/assistant/links.py PAGES) and for a look-up. A page is called what
// the menu calls it, so the names are the menu's own message keys; a key added to the API before its words here reads
// "Open the page".
import type { StudioKey } from "@/app/_kit/local/studio/studio.messages";
import { ASSISTANT_MESSAGES, type AssistantText } from "@/lib/i18nAssistant";
import type { NavKey } from "@/lib/i18nNav";
import type { TurnLink } from "./turn";

export type LinkLabel =
  | { from: "nav"; key: NavKey }
  | { from: "studio"; key: StudioKey }
  | { from: "own"; key: AssistantText }
  | { from: "task"; n: number };

const CRM: Readonly<Record<string, NavKey>> = {
  "crm.home": "nav.home", "crm.pipeline": "nav.pipeline", "crm.clients": "nav.clients", "crm.inbox": "nav.inbox",
  "crm.tasks": "nav.tasks", "crm.travelling": "nav.travelling", "crm.calendar": "nav.calendar",
  "crm.departures": "nav.departures", "crm.payments": "nav.payments", "crm.bookings": "nav.bookings",
  "crm.aa_account": "nav.aaBookings", "crm.aa_prices": "nav.aaTariff", "crm.commissions": "nav.commissions",
  "crm.partners": "nav.partners", "crm.reports": "nav.reports", "crm.marketing": "nav.marketing",
  "crm.suppliers": "nav.suppliers", "crm.services": "nav.services", "crm.library": "nav.library",
  "crm.automations": "nav.automations", "crm.settings": "nav.settings", "crm.help": "nav.help",
};

const STUDIO: Readonly<Record<string, StudioKey>> = {
  "studio.dashboard": "navDashboard", "studio.marketplace": "navMarketplace", "studio.my_tours": "navMyTours",
  "studio.aa_prices": "navAaPrices", "studio.brand": "navBrand", "studio.facts": "navFacts",
  "studio.content": "navMyContent", "studio.integrations": "navIntegrations", "studio.billing": "navBilling",
  "studio.activity": "navActivity", "studio.members": "navMembers", "studio.add_ons": "navAddOns",
};

const OWN: Readonly<Record<string, AssistantText>> = {
  "studio.piece": "link.piece",
  "crm.settings_ai": "link.settingsAi",
};

/** Every link key the panel has words for (a test compares it with the API's list). */
export const LABELLED_KEYS: readonly string[] = [...Object.keys(CRM), ...Object.keys(STUDIO), ...Object.keys(OWN), "crm.trip"];

/**
 * The label of each link, in order. A trip that is not the page's own comes from the member's next tasks. `n` numbers those
 * trips, never the tasks: a task without a trip has no link and two tasks on one trip share one (links.py `build`).
 */
export function linkLabels(links: readonly TurnLink[], pageTripId: string | null): LinkLabel[] {
  let trips = 0;
  return links.map(({ key, href }): LinkLabel => {
    if (key === "crm.trip") {
      return pageTripId && href === `/pipeline/${pageTripId}` ? { from: "own", key: "link.trip" } : { from: "task", n: ++trips };
    }
    if (Object.hasOwn(CRM, key)) return { from: "nav", key: CRM[key] };
    if (Object.hasOwn(STUDIO, key)) return { from: "studio", key: STUDIO[key] };
    return { from: "own", key: Object.hasOwn(OWN, key) ? OWN[key] : "link.page" };
  });
}

export function toolLabel(tool: string): AssistantText {
  const key = `tool.${tool}`;
  return Object.hasOwn(ASSISTANT_MESSAGES.en, key) ? (key as AssistantText) : "tool.other";
}
