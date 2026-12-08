// web/lib/commonPasswords.ts — AA-1276 (OWASP ASVS 5.0 V6.2.4): is a new password one of the 3,000 most common
// passwords the partner pool's policy would accept? Settings > Your password refuses those before Cognito is called
// (lib/passwordChange.ts). The list is lib/commonPasswordsData.ts (generated, hash prefixes only); the comparison is
// lower-case, so "Qwertyuiop12345" counts as "qwertyuiop12345". Server only: the password never leaves the request.
import { createHash } from "node:crypto";
import { COMMON_PASSWORD_HASHES, COMMON_PASSWORD_PREFIX_HEX } from "./commonPasswordsData";

let hashes: Set<string> | null = null;

function list(): Set<string> {
  hashes ??= new Set(COMMON_PASSWORD_HASHES.split(/\s+/).filter(Boolean));
  return hashes;
}

/** How many entries the list holds (tests, and the page that states the rule). */
export function commonPasswordCount(): number {
  return list().size;
}

export function isCommonPassword(password: string): boolean {
  const prefix = createHash("sha256").update(password.toLowerCase(), "utf8").digest("hex").slice(0, COMMON_PASSWORD_PREFIX_HEX);
  return list().has(prefix);
}
