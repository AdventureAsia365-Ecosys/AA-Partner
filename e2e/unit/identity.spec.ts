// e2e/unit/identity.spec.ts — AA-1470 part 2: helpers/identity.ts (no browser, no network).
import { expect, test } from "@playwright/test";
import { crmUser, missingFor } from "../helpers/identity";

const ENV = {
  E2ECRMEMAIL: "crew-owner@lantern-bay.example",
  E2ECRMPASSWORD: "owner-word",
  E2ECRMTOTP: "owner-seed",
  E2ECRMAGENTEMAIL: " crew-agent@lantern-bay.example ",
  E2ECRMAGENTPASSWORD: "agent-word",
  E2ECRMAGENTTOTP: "", // a GitHub secret that does not exist arrives as an empty string
};

test("each member reads its own values, trimmed; an empty one is not set", () => {
  expect(crmUser("owner", ENV)).toEqual({ email: "crew-owner@lantern-bay.example", password: "owner-word", totpSecret: "owner-seed" });
  expect(crmUser("agent", ENV)).toEqual({ email: "crew-agent@lantern-bay.example", password: "agent-word", totpSecret: undefined });
  expect(crmUser("assistant", ENV).email).toBe("");
});

test("missing values are named, never shown", () => {
  expect(missingFor("owner", ENV)).toEqual([]);
  expect(missingFor("agent", ENV)).toEqual(["E2ECRMAGENTTOTP"]);
  expect(missingFor("assistant", ENV)).toEqual(["E2ECRMASSISTANTEMAIL", "E2ECRMASSISTANTPASSWORD", "E2ECRMASSISTANTTOTP"]);
});
