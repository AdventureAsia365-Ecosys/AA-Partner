// web/lib/commonPasswords.ts — AA-1276 (OWASP ASVS 5.0 V6.2.4): is a new password one of the 3,000 most common
// passwords the partner pool's policy would accept? Settings > Your password refuses those before Cognito is called
// (lib/passwordChange.ts). The list is lib/commonPasswordsData.ts (generated, hash prefixes only); the comparison is
// lower-case, so "Qwertyuiop12345" counts as "qwertyuiop12345". Server only: the password never leaves the request.
import { scryptSync } from "node:crypto";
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

// Same salt and cost as scripts/build-common-passwords.mjs (the data file is generated with them).
const SALT = "aa-partner-common-passwords-v1";
const SCRYPT = { N: 4096, r: 8, p: 1 };

export function isCommonPassword(password: string): boolean {
  const key = scryptSync(password.toLowerCase(), SALT, COMMON_PASSWORD_PREFIX_HEX / 2, SCRYPT).toString("hex");
  return list().has(key);
}
