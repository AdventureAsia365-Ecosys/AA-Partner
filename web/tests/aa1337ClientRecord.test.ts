// @vitest-environment jsdom
// AA-1337 — the client record (A-07): Edit opens with what the member may see and never overwrites a hidden field,
// Reveal keeps the keyboard focus and tells a screen reader what happened, Archive goes at once with Undo, and the
// header + URL tabs. Invented client data only; the BFF is a fetch mock.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { identityChanges } from "@/lib/clientRecord";
import type { ClientProfile } from "@/lib/clients";
import type { Member } from "@/lib/pipeline";
import type { Role } from "@/lib/nav";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

Element.prototype.scrollIntoView = () => {}; // jsdom has none (the kit RowMenu calls it)

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: () => {} }) }));
const { ClientProfileView } = await import("@/components/clients/ClientProfileView");
const { ClientIdentity } = await import("@/components/clients/ClientIdentity");
const { RevealField } = await import("@/components/clients/RevealField");

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const MEMBERS: Member[] = [{ member_id: "m1", role: "owner", status: "active", is_me: true }];

function client(over: Partial<ClientProfile["traveler"]> = {}, more: Partial<ClientProfile> = {}): ClientProfile {
  return {
    traveler: {
      traveler_id: ID,
      display_name: "Mira Tolland",
      preferred_channel: null,
      owner_member_id: "m1",
      is_mine: true,
      lead_source: "form",
      referrer_traveler_id: null,
      archived: false,
      archive_reason: null,
      created_at: "2026-11-02T03:00:00Z",
      filled: {
        given_name: false, family_name: false, email: true, phone: true, dob: false, nationality: false,
        passport_no: true, passport_expiry: false, passport_country: false, emergency_contact: false,
      },
      has_health: false,
      ...over,
    },
    profile: null,
    consent: {},
    relations: [],
    trips: [],
    documents: [],
    ...more,
  };
}

type Sent = { method: string; path: string; body: unknown };
let sent: Sent[] = [];
let answers: Record<string, () => Response> = {};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const roots: Root[] = [];
beforeEach(() => {
  sent = [];
  answers = {};
  refresh.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url).replace(/^.*\/bff\//, "");
      const method = init?.method ?? "GET";
      sent.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const answer = answers[`${method} ${path.split("?")[0]}`];
      if (answer) return answer();
      return json(path.includes("tags") ? { tags: [] } : {});
    }),
  );
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

async function mount(element: ReturnType<typeof createElement>): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    const root = createRoot(container);
    roots.push(root);
    root.render(createElement(ToastProvider, null, element));
  });
  return container;
}
const record = (view: ClientProfile, role: Role = "owner", more: Record<string, unknown> = {}) =>
  createElement(ClientProfileView, { view, members: MEMBERS, role, lang: "en", locale: "en-AU", ...more });

const q = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T => {
  const el = root.querySelector<T>(sel);
  if (!el) throw new Error(`missing ${sel}`);
  return el;
};
const byText = (text: string, root: ParentNode = document) => {
  const el = [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);
  if (!el) throw new Error(`no button "${text}"`);
  return el;
};
async function click(el: HTMLElement) {
  await act(async () => {
    el.focus();
    el.click();
  });
}
async function type(el: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const labelled = (root: ParentNode, text: string) => {
  const label = [...root.querySelectorAll("label")].find((l) => l.textContent?.startsWith(text));
  if (!label) throw new Error(`no field "${text}"`);
  return q<HTMLInputElement>("input", label);
};
const submit = (form: HTMLFormElement) => act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
const identity = () => q("[data-testid=client-identity]");
const profileCardOf = () => q("[data-testid=client-profile]");
const writes = () => sent.filter((s) => s.method !== "GET");

async function reveal(field: string, value: unknown) {
  answers[`POST travelers/${ID}/reveal`] = () => json({ value });
  await click(q(`[data-testid=show-${field}] button`));
  await type(q<HTMLSelectElement>(`[data-testid=reveal-reason-${field}]`), "client_request");
  await click(q(`[data-testid=reveal-show-${field}] button`));
}

describe("Edit shows the current values", () => {
  it("opens with the name, says a hidden field is unchanged unless typed, and sends only what changed", async () => {
    await mount(record(client()));
    await click(byText("Edit", identity()));
    const form = q<HTMLFormElement>("form", identity());
    expect(labelled(form, "Name shown in lists").value).toBe("Mira Tolland");
    expect(labelled(form, "E-mail").value).toBe("");
    expect(labelled(form, "E-mail").closest("label")!.textContent).toContain("stays as it is unless you type");
    expect(labelled(form, "Nationality").closest("label")!.textContent).not.toContain("stays as it is");
    expect(document.activeElement).toBe(labelled(form, "Name shown in lists"));
    await type(labelled(form, "Name shown in lists"), "Mira Tolland-Reyes");
    await submit(form);
    expect(writes()).toEqual([{ method: "PATCH", path: `travelers/${ID}`, body: { display_name: "Mira Tolland-Reyes" } }]);
    expect(document.activeElement).toBe(byText("Edit", identity()));
  });

  it("never sends a hidden field left empty, or one that holds only mask characters", async () => {
    await mount(record(client()));
    await click(byText("Edit", identity()));
    const form = q<HTMLFormElement>("form", identity());
    await type(labelled(form, "Phone"), "••••••");
    await type(labelled(form, "Passport number"), "   ");
    await submit(form);
    expect(writes()).toEqual([]);
  });

  it("shows a value the member revealed, and a cancelled edit leaves nothing typed behind", async () => {
    await mount(record(client()));
    await reveal("email", "mira@example.test");
    await click(byText("Edit", identity()));
    expect(labelled(identity(), "E-mail").value).toBe("mira@example.test");
    await type(labelled(identity(), "Passport number"), "X0000000");
    await click(byText("Cancel", identity()));
    expect(document.querySelector("[data-testid=revealed-email]")).toBeNull();
    await click(byText("Edit", identity()));
    expect(labelled(identity(), "Passport number").value).toBe("");
    expect(labelled(identity(), "E-mail").value).toBe("");
  });

  it("says next to Save why a save was refused, and keeps the form", async () => {
    answers[`PATCH travelers/${ID}`] = () => json({ detail: "duplicate_traveler" }, 409);
    await mount(record(client()));
    await click(byText("Edit", identity()));
    await type(labelled(identity(), "E-mail"), "abel@example.test");
    await submit(q<HTMLFormElement>("form", identity()));
    expect(document.querySelectorAll("[role=alert]")).toHaveLength(1);
    expect(q("form [role=alert]", identity()).textContent).toContain("already exists");
    expect(labelled(identity(), "E-mail").value).toBe("abel@example.test");
  });

  it("refuses an empty name", async () => {
    await mount(record(client()));
    await click(byText("Edit", identity()));
    await type(labelled(identity(), "Name shown in lists"), " ");
    await submit(q<HTMLFormElement>("form", identity()));
    expect(writes()).toEqual([]);
    expect(identity().textContent).toContain("Enter a name");
  });

  it("health codes on file cannot be replaced unseen: they are revealed first, then ticked in the form", async () => {
    await mount(record(client({ has_health: true }), "owner", { initialTab: "travel" }));
    const health = q("[data-testid=client-health]");
    expect(byText("Edit", health).disabled).toBe(true);
    await reveal("health", { dietary: ["vegan"], mobility: [], medical: ["asthma"] });
    sent = [];
    await click(byText("Edit", health));
    const ticked = [...health.querySelectorAll<HTMLInputElement>("fieldset input:checked")].map((i) => i.closest("label")!.textContent);
    expect(ticked).toEqual(["Vegan", "Asthma"]);
    await submit(q<HTMLFormElement>("form", health));
    expect(writes()).toEqual([{ method: "PUT", path: `travelers/${ID}/health`, body: { dietary: ["vegan"], mobility: [], medical: ["asthma"], consent_recorded: false } }]);
    expect(document.activeElement).toBe(q("[data-testid=show-health] button"));
    expect(byText("Edit", health).disabled).toBe(true); // masked again
  });

  it("a client who withdrew the health consent can have a new consent recorded: Edit opens empty and says why", async () => {
    await mount(record(client({ has_health: true }), "owner", { initialTab: "travel" }));
    const health = q("[data-testid=client-health]");
    answers[`POST travelers/${ID}/reveal`] = () => json({ detail: "health_consent_withdrawn" }, 409);
    await click(q("[data-testid=show-health] button"));
    await type(q<HTMLSelectElement>("[data-testid=reveal-reason-health]"), "client_request");
    await click(q("[data-testid=reveal-show-health] button"));
    expect(q("[role=alert]", health).textContent).toContain("withdrew the consent");
    expect(health.textContent).not.toContain("Could not save");
    expect(byText("Edit", health).disabled).toBe(false);
    expect(document.activeElement).toBe(byText("Edit", health));
    await click(byText("Edit", health));
    expect(health.querySelectorAll("fieldset input:checked").length).toBe(0);
    await click(q("[data-testid=health-consent]", health));
    sent = [];
    await submit(q<HTMLFormElement>("form", health));
    expect(writes()).toEqual([{ method: "PUT", path: `travelers/${ID}/health`, body: { dietary: [], mobility: [], medical: [], consent_recorded: true } }]);
    expect(byText("Edit", health).disabled).toBe(true); // consent is back: the codes are revealed first again
  });

  it("any other refused reveal keeps the health codes locked", async () => {
    await mount(record(client({ has_health: true }), "owner", { initialTab: "travel" }));
    const health = q("[data-testid=client-health]");
    answers[`POST travelers/${ID}/reveal`] = () => json({ detail: "error" }, 500);
    await click(q("[data-testid=show-health] button"));
    await type(q<HTMLSelectElement>("[data-testid=reveal-reason-health]"), "client_request");
    await click(q("[data-testid=reveal-show-health] button"));
    expect(byText("Edit", health).disabled).toBe(true);
  });

  it("a pasted masked value is never sent, also with its last digits", () => {
    expect(identityChanges({}, { passport_no: "•••• 123", phone: "●●●", email: "****" })).toEqual({});
  });

  it("a real contact that contains a bullet is sent", () => {
    const contact = "Ana Pham • sister • 0901 234 567";
    expect(identityChanges({}, { emergency_contact: contact })).toEqual({ emergency_contact: contact });
    expect(identityChanges({ emergency_contact: contact }, { emergency_contact: "Ana • 0909" })).toEqual({ emergency_contact: "Ana • 0909" });
  });

  it("a refused health reveal does not take the focus from another card, and a newer consent locks the codes again", async () => {
    const at = (value: boolean, day: string) => ({ health_data: { value, at: `2026-12-${day}T00:00:00Z`, source: "agent_recorded" } });
    const view = client({ has_health: true });
    const el = await mount(record({ ...view, consent: at(false, "01") }, "owner", { initialTab: "travel" }));
    const health = q("[data-testid=client-health]");
    let answer = null as unknown as (r: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((r) => (answer = r)));
    await click(q("[data-testid=show-health] button"));
    await type(q<HTMLSelectElement>("[data-testid=reveal-reason-health]"), "client_request");
    await click(q("[data-testid=reveal-show-health] button"));
    const other = byText("Edit", profileCardOf());
    act(() => other.focus());
    await act(async () => answer(json({ detail: "health_consent_withdrawn" }, 409)));
    expect(document.activeElement).toBe(other);
    const edit = byText("Edit", health);
    expect(document.getElementById(edit.getAttribute("aria-describedby")!)!.textContent).toContain("withdrew the consent");
    await act(async () => roots[roots.length - 1].render(createElement(ToastProvider, null, record({ ...view, consent: at(true, "02") }, "owner", { initialTab: "travel" }))));
    expect(byText("Edit", health).disabled).toBe(true);
    expect(el.textContent).not.toContain("withdrew the consent");
  });
});

describe("the forms are independent of each other", () => {
  const profileCard = () => q("[data-testid=client-profile]");
  const menuItem = async (item: string) => {
    await click(q("[data-testid=client-menu] button"));
    await click([...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((b) => b.textContent === item)!);
  };

  it("opening the travel profile form, from its card or the menu, keeps what was typed in the identity form", async () => {
    await mount(record(client()));
    await click(byText("Edit", identity()));
    await type(labelled(identity(), "Passport number"), "X0000000");
    await click(q("[data-testid=client-tab-travel]"));
    await click(byText("Edit", profileCard()));
    await type(labelled(profileCard(), "Interests"), "food");
    await menuItem("Edit identity and contact");
    expect(labelled(identity(), "Passport number").value).toBe("X0000000");
    await menuItem("Edit travel profile");
    expect(labelled(profileCard(), "Interests").value).toBe("food");
    // Closing one leaves the other open.
    await click(byText("Cancel", profileCard()));
    expect(labelled(identity(), "Passport number").value).toBe("X0000000");
  });

  it("a value shown as masked is never prefilled, whatever was opened in between", async () => {
    await mount(record(client()));
    await reveal("email", "mira@example.test");
    await click(byText("Edit", identity()));
    await menuItem("Edit travel profile");
    await click(byText("Cancel", identity()));
    expect(document.querySelector("[data-testid=revealed-email]")).toBeNull();
    await click(byText("Edit", identity()));
    expect(labelled(identity(), "E-mail").value).toBe("");
  });

  it("masks a revealed value again when the parent closes the form without its Cancel", async () => {
    const card = (editing: boolean) =>
      createElement(ToastProvider, null, createElement(ClientIdentity, { traveler: client().traveler, editing, onEditing: () => {}, send: async () => ({ ok: true, error: null }), busy: false, lang: "en" }));
    const box = document.createElement("div");
    document.body.appendChild(box);
    const root = createRoot(box);
    roots.push(root);
    await act(async () => root.render(card(false)));
    await reveal("email", "mira@example.test");
    await act(async () => root.render(card(true)));
    expect(labelled(identity(), "E-mail").value).toBe("mira@example.test");
    await act(async () => root.render(card(false)));
    await act(async () => root.render(card(true)));
    expect(labelled(identity(), "E-mail").value).toBe("");
  });

  it("a reveal answered after the form opened is not handed to a later Edit", async () => {
    await mount(record(client()));
    let answer!: (r: Response) => void;
    answers[`POST travelers/${ID}/reveal`] = () => new Promise<Response>((r) => (answer = r)) as unknown as Response;
    await click(q("[data-testid=show-email] button"));
    await type(q<HTMLSelectElement>("[data-testid=reveal-reason-email]"), "client_request");
    await click(q("[data-testid=reveal-show-email] button"));
    await click(byText("Edit", identity()));
    await click(byText("Cancel", identity()));
    await act(async () => answer(json({ value: "mira@example.test" })));
    await click(byText("Edit", identity()));
    expect(labelled(identity(), "E-mail").value).toBe("");
  });

  it("a refused then cancelled identity save leaves no alert in any other form or in a reopened one", async () => {
    answers[`PATCH travelers/${ID}`] = () => json({ detail: "duplicate_traveler" }, 409);
    await mount(record(client()));
    await menuItem("Edit travel profile");
    await click(byText("Edit", q("[data-testid=client-health]")));
    await click(byText("Edit", identity()));
    await type(labelled(identity(), "E-mail"), "abel@example.test");
    await submit(q<HTMLFormElement>("form", identity()));
    // Every form is open: only the refused one says so.
    expect(document.querySelectorAll("[role=alert]")).toHaveLength(1);
    expect(identity().querySelectorAll("[role=alert]")).toHaveLength(1);
    await click(byText("Cancel", identity()));
    expect(document.querySelectorAll("[role=alert]")).toHaveLength(0);
    await click(byText("Edit", identity()));
    expect(document.querySelectorAll("[role=alert]")).toHaveLength(0);
  });
});

describe("travel profile", () => {
  it("starts from the saved answers each time it opens and sends only the touched ones", async () => {
    const profile = {
      pace: "relaxed", residence_country: "NZ", altitude_ok: true, competing_quotes: null, interests: ["food", "hiking"], must_do_codes: [],
      must_avoid_codes: [], dietary_flags: [], mobility_flags: [], repeat_count: 0, stage2_completeness: 0, marketing_ok: false,
    } as ClientProfile["profile"];
    await mount(record(client({}, { profile }), "owner", { initialTab: "travel" }));
    const card = q("[data-testid=client-profile]");
    await click(byText("Edit", card));
    const pace = () => [...card.querySelectorAll<HTMLSelectElement>("select")][1];
    expect(pace().value).toBe("relaxed");
    await type(pace(), "adventure");
    await click(byText("Cancel", card));
    await click(byText("Edit", card));
    expect(pace().value).toBe("relaxed");
    await type(pace(), "balanced");
    await submit(q<HTMLFormElement>("form", card));
    expect(writes()).toEqual([{ method: "PATCH", path: `travelers/${ID}/profile`, body: { pace: "balanced" } }]);
  });
});

describe("Reveal keeps the focus and says what happened", () => {
  const field = () => createElement(RevealField, { travelerId: ID, field: "email", filled: true, lang: "en", label: "E-mail" });
  const status = () => q("[data-testid=reveal-email] [role=status]").textContent;

  it("moves to the reason, back to Reveal on Cancel, to Hide once shown, and back to Reveal on Hide", async () => {
    await mount(field());
    await click(q("[data-testid=show-email] button"));
    expect(document.activeElement).toBe(q("[data-testid=reveal-reason-email]"));
    await click(byText("Cancel"));
    expect(document.activeElement).toBe(q("[data-testid=show-email] button"));
    expect(sent).toEqual([]);
    expect(status()).toBe("");

    await reveal("email", "mira@example.test");
    expect(sent.at(-1)).toEqual({ method: "POST", path: `travelers/${ID}/reveal`, body: { field: "email", reason: "client_request" } });
    expect(status()).toBe("E-mail: now shown");
    const hide = q("[data-testid=reveal-hide-email] button");
    expect(document.activeElement).toBe(hide);
    expect(document.getElementById(hide.getAttribute("aria-describedby")!)!.textContent).toBe("mira@example.test");

    await click(hide);
    expect(document.querySelector("[data-testid=revealed-email]")).toBeNull();
    expect(document.body.textContent).not.toContain("mira@example.test");
    expect(document.activeElement).toBe(q("[data-testid=show-email] button"));
    expect(status()).toBe("E-mail: hidden");
    // Showing it again needs a reason again (one logged reveal each time).
    await click(q("[data-testid=show-email] button"));
    expect(q<HTMLSelectElement>("[data-testid=reveal-reason-email]").value).toBe("");
    expect(q<HTMLButtonElement>("[data-testid=reveal-show-email] button").disabled).toBe(true);
  });

  it("a refused reveal keeps the focus on Show and says so", async () => {
    answers[`POST travelers/${ID}/reveal`] = () => json({ detail: "x" }, 500);
    await mount(field());
    await click(q("[data-testid=show-email] button"));
    await type(q<HTMLSelectElement>("[data-testid=reveal-reason-email]"), "other");
    await click(q("[data-testid=reveal-show-email] button"));
    expect(document.activeElement).toBe(q("[data-testid=reveal-show-email] button"));
    expect(document.querySelector("[role=alert]")).not.toBeNull();
  });
});

describe("header, tabs and Archive", () => {
  const menu = async (item: string) => {
    await click(q("[data-testid=client-menu] button"));
    await click([...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((b) => b.textContent === item)!);
  };

  it("one header: name, owner, tags and one primary action", async () => {
    answers[`GET travelers/${ID}/tags`] = () =>
      json({ tags: [{ tag_link_id: "l1", tag_id: "t1", kind: "agency", code: "walkers", name: "Walkers", tone: "info", archived: false, source: "member", reasons: [], since: null }] });
    await mount(record(client()));
    expect(document.querySelectorAll("h1")).toHaveLength(1);
    expect(q("[data-testid=client-name]").textContent).toBe("Mira Tolland");
    expect(q("[data-testid=client-header-tags]").textContent).toContain("Walkers");
    expect(q("[data-testid=client-primary]").querySelectorAll("button")).toHaveLength(1);
    expect(q("[data-testid=client-primary]").textContent).toContain("New trip");
    // The browser tab (and its history) never carries the client's name.
    expect(q("h1").getAttribute("data-kit-page-title")).toBe("Client");
  });

  it("opens the tab the URL names; a tab change keeps every panel and asks the server for nothing", async () => {
    await mount(record(client(), "owner", { initialTab: "documents" }));
    expect(q("[data-testid=client-panel-documents]").hidden).toBe(false);
    expect(q("[data-testid=client-panel-overview]").hidden).toBe(true);
    const before = sent.length;
    await click(q("[data-testid=client-tab-relations]"));
    expect(q("[data-testid=client-panel-relations]").hidden).toBe(false);
    expect(window.location.search).toBe("?tab=relations");
    expect(sent).toHaveLength(before);
    expect(refresh).not.toHaveBeenCalled();
    expect(q("[data-testid=client-panel-documents] [data-testid=documents]")).toBeTruthy();
  });

  it("Edit in the menu opens the form on its tab, with the focus in it", async () => {
    await mount(record(client(), "assistant", { initialTab: "documents" }));
    await menu("Edit identity and contact");
    expect(q("[data-testid=client-panel-overview]").hidden).toBe(false);
    expect(document.activeElement).toBe(labelled(identity(), "Name shown in lists"));
  });

  it("Archive goes at once; Undo brings the client back; a failed Undo says so", async () => {
    await mount(record(client()));
    await menu("Archive client");
    expect(writes()).toEqual([{ method: "POST", path: `travelers/${ID}/archive`, body: { reason: "agent" } }]);
    expect(document.body.textContent).toContain("Mira Tolland is archived");
    expect(document.activeElement).toBe(q("[data-testid=client-menu] button"));
    await click(byText("Undo"));
    expect(writes().at(-1)).toMatchObject({ method: "POST", path: `travelers/${ID}/unarchive` });
    expect(writes()).toHaveLength(2);
    expect(document.body.textContent).toContain("Mira Tolland is active again");

    answers[`POST travelers/${ID}/unarchive`] = () => json({ detail: "x" }, 500);
    await menu("Archive client");
    await click(byText("Undo"));
    expect(document.body.textContent).toContain("Mira Tolland is still archived");
  });

  it("a client someone else archived first is not reported as a duplicate e-mail", async () => {
    answers[`POST travelers/${ID}/archive`] = () => json({ detail: "already_archived" }, 409);
    await mount(record(client()));
    await menu("Archive client");
    expect(document.body.textContent).toContain("already archived");
    expect(document.body.textContent).not.toContain("e-mail or phone already exists");
    expect(refresh).toHaveBeenCalled();
  });

  it("an archived client's primary is Bring back; an assistant gets neither Archive nor Bring back", async () => {
    await mount(record(client({ archived: true })));
    await click(byText("Bring back", q("[data-testid=client-primary]")));
    expect(writes()).toEqual([{ method: "POST", path: `travelers/${ID}/unarchive`, body: undefined }]);
    for (const r of roots.splice(0)) act(() => r.unmount());
    document.body.innerHTML = "";
    await mount(record(client({ archived: true }), "assistant"));
    expect(q("[data-testid=client-primary]").textContent).toContain("New trip");
    await click(q("[data-testid=client-menu] button"));
    const items = [...document.querySelectorAll("[role=menuitem]")].map((b) => b.textContent);
    expect(items).toEqual(["Edit identity and contact", "Edit travel profile"]);
  });
});
