// e2e/visual/signed-gate.mjs — GRD-15 (lesson S296): a signed-in visual run that could not sign in, or opened no CRM page,
// must say so. The e2e studio user had no CRM membership, every CRM page skipped, the run stayed green and /aa-tariff
// answered 500 on Dev. Run by visual.yml (job `deployed`) from e2e/ after the signed-in captures:
//   node --experimental-strip-types --no-warnings visual/signed-gate.mjs
// Env: VISUAL_SLUGS (the run's pages), VISUAL_CRM_REQUIRED=1 (the e2e user has a CRM membership). Exit 1 =
//   - signed-in pages were selected and none has a report: the sign-in is missing (its secrets) or failed;
//   - every selected CRM page was sent elsewhere. Without VISUAL_CRM_REQUIRED=1 this one is a warning: the repository
//     variable is set once the e2e user can open the CRM, and from then on the skip is red.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PAGES, selectPages } from "./pages.ts";

/** A page of the CRM: signed in, outside the Content studio (/portal/...), not the 404 page. */
export const isCrmPage = (p) => p.auth === "signed" && !p.route.startsWith("/portal/") && p.route !== "(not-found)";

/** `selected`: the run's signed-in pages; `rows`: the report rows of the captures. */
export function signedGate(selected, rows, crmRequired) {
  const errors = [];
  const warnings = [];
  const opened = new Set(rows.filter((r) => !r.redirectedTo).map((r) => r.page));
  const reported = new Set(rows.map((r) => r.page));
  if (selected.length && !selected.some((p) => reported.has(p.slug))) {
    errors.push(`none of the ${selected.length} signed-in page(s) was captured: the e2e user's sign-in is missing or failed`);
    return { errors, warnings };
  }
  const crm = selected.filter(isCrmPage);
  if (crm.length && !crm.some((p) => opened.has(p.slug))) {
    const to = [...new Set(rows.filter((r) => r.redirectedTo).map((r) => r.redirectedTo))].sort().join(", ");
    const line = `none of the ${crm.length} CRM page(s) opened: the e2e user's session was sent to ${to || "nowhere"} (no CRM membership?)`;
    (crmRequired ? errors : warnings).push(line);
  }
  return { errors, warnings };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = "visual/results/report";
  const rows = existsSync(dir)
    ? readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(`${dir}/${f}`, "utf8")))
    : [];
  const selected = selectPages(PAGES, { auth: "signed", slugs: (process.env.VISUAL_SLUGS ?? "all").trim(), gallery: false, selftest: false });
  const { errors, warnings } = signedGate(selected, rows, process.env.VISUAL_CRM_REQUIRED === "1");
  for (const line of warnings) console.log(`::warning title=Signed-in visual run::${line}`);
  for (const line of errors) console.log(`::error title=Signed-in visual run::${line}`);
  if (!errors.length && !warnings.length) console.log(`Signed-in pages: ${selected.length} selected, the session opened them.`);
  process.exit(errors.length ? 1 : 0);
}
