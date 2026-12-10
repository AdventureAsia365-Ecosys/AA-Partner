// web/lib/seal.ts
// AA-935 — sealed (encrypted + authenticated) cookie values for the server-side session (card CRM-07 "server
// session"). AES-256-GCM from node:crypto; one key per purpose derived with HKDF-SHA256 from WEB_SESSION_SECRET, and
// the purpose is also the additional authenticated data, so a value sealed for one cookie never opens as another.
//
// Format (base64url): version byte 0x01 | 12-byte IV | ciphertext | 16-byte tag. The plaintext is JSON with an
// `exp` (epoch seconds); open() refuses an expired value, a wrong key, a wrong purpose or any changed byte, and
// returns null rather than throwing (a bad cookie is just "no session").

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

// "client-search": the clients directory search term (AA-937, lib/clientSearch.ts), kept out of URLs.
// "invite" / "invite-claim" / "invite-notice": the invitation token, the claim result and the "already claimed" notice
// of the join pages (AA-939, lib/invite.ts; the notice has its own purpose and cookie since S263).
// "staff-*": the AA staff console's own cookies (AA-1019, lib/staffSession.ts), sealed with STAFF_SESSION_SECRET.
// "academy-*": the AA Academy's own cookies (AA-1105, lib/academySession.ts), sealed with ACADEMY_SESSION_SECRET.
// "password-step-up": the "Your password" step-up sign-in's access token (AA-1276, lib/passwordStepUp.ts);
// "password-step-up-refresh": its refresh token, in a cookie of its own (AA-1397: both together passed 4 KB).
// "last-place": the agency and area a person last worked in, for the one entry (AA-1261, lib/lastPlace.ts).
export type Purpose =
  | "session"
  | "last-place"
  | "password-step-up"
  | "password-step-up-refresh"
  | "refresh"
  | "oauth-tx"
  | "client-search"
  | "invite"
  | "invite-claim"
  | "invite-notice"
  | "staff-session"
  | "staff-refresh"
  | "staff-oauth-tx"
  | "academy-session"
  | "academy-refresh"
  | "academy-oauth-tx"
  // AA-1399: "reauth" = this browser must sign in fully (password and authenticator) next time (lib/reauth.ts).
  | "reauth";

const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const SALT = Buffer.from("aa-crm-web/AA-935/v1");

function key(secret: string, purpose: Purpose): Buffer {
  return Buffer.from(hkdfSync("sha256", Buffer.from(secret, "utf8"), SALT, Buffer.from(purpose), 32));
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function seal(secret: string, purpose: Purpose, value: Record<string, unknown> & { exp: number }): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key(secret, purpose), iv);
  cipher.setAAD(Buffer.from(purpose));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, body, cipher.getAuthTag()]).toString("base64url");
}

export function open<T extends { exp: number }>(
  secret: string,
  purpose: Purpose,
  sealed: string | undefined | null,
  now: number = nowSeconds(),
): T | null {
  if (!sealed || sealed.length > 8192) return null;
  try {
    const raw = Buffer.from(sealed, "base64url");
    if (raw.length < 1 + IV_BYTES + TAG_BYTES + 2 || raw[0] !== VERSION) return null;
    const iv = raw.subarray(1, 1 + IV_BYTES);
    const tag = raw.subarray(raw.length - TAG_BYTES);
    const body = raw.subarray(1 + IV_BYTES, raw.length - TAG_BYTES);
    const decipher = createDecipheriv("aes-256-gcm", key(secret, purpose), iv);
    decipher.setAAD(Buffer.from(purpose));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
    const value = JSON.parse(plain) as T;
    if (typeof value?.exp !== "number" || value.exp <= now) return null;
    return value;
  } catch {
    return null;
  }
}
