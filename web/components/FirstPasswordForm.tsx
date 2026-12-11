"use client";
// web/components/FirstPasswordForm.tsx — AA-1276 (root ADR 0006f amendment A1): "Choose your password" on the
// invitation page, for a new account. The password twice, posted as JSON to POST /join/password (same origin; from
// there to Cognito only, after the common-password check). On success (or a second submit of an already saved
// password) the page reloads and offers "Continue to sign in". The fields are cleared after every answer; the button
// sends once while an answer is pending. type=password, paste and password managers allowed (autocomplete
// new-password). AA-1276 slice 2: the strength meter under the password (display only).
import { useState } from "react";
import { Button, Field, Input, K, TYPE, space } from "@/app/_kit";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { PasswordStrengthMeter } from "./PasswordStrengthMeter";

/** "Continue to sign in" after the first password was chosen (app/join/sign-in/route.ts: a route handler that
 *  redirects to managed login, so links to it stay plain <a>). */
export const JOIN_SIGN_IN_PATH = "/join/sign-in";

/** The message for a refusal of /join/password (its `detail`), or the generic error. */
export function firstPasswordKey(detail: unknown): MessageKey {
  switch (detail) {
    case "password_mismatch":
      return "join.firstPassword.mismatch";
    case "password_short":
      return "join.firstPassword.short";
    case "password_common":
      return "password.common";
    case "password_rejected":
      return "password.rejected";
    case "temporary_expired":
      return "join.firstPassword.expired";
    case "try_later":
      return "password.tryLater";
    case "no_invitation":
      return "join.error.no_invitation";
    default:
      return "join.firstPassword.unavailable";
  }
}

/** A check made before anything is sent (the server checks again). */
export function firstPasswordProblem(password: string, repeat: string, minLength: number): MessageKey | null {
  if (password !== repeat) return "join.firstPassword.mismatch";
  if (password.length < minLength) return "join.firstPassword.short";
  return null;
}

export function FirstPasswordForm({ lang, minLength }: { lang: Lang; minLength: number }) {
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<MessageKey | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const problem = firstPasswordProblem(password, repeat, minLength);
    if (problem) {
      setNote(problem);
      return;
    }
    setBusy(true);
    setNote(null);
    let key: MessageKey | null = "join.firstPassword.unavailable";
    try {
      const res = await fetch("/join/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, repeat }),
        cache: "no-store",
      });
      key = res.ok ? null : firstPasswordKey(((await res.json().catch(() => null)) as { detail?: unknown } | null)?.detail);
    } catch {
      key = "join.firstPassword.unavailable";
    }
    setPassword("");
    setRepeat("");
    if (key === null) {
      // Saved: the page now reads the "password set" answer and offers "Continue to sign in".
      window.location.assign("/join/invite");
      return;
    }
    setBusy(false);
    setNote(key);
  }

  const filled = password !== "" && repeat !== "";
  return (
    <form onSubmit={submit} style={{ display: "grid", gap: space(3), width: "100%" }} data-testid="join-password-form">
      <p style={{ margin: 0, fontSize: TYPE.small, fontWeight: 600, color: K.ink }}>{t(lang, "join.firstPassword.title")}</p>
      <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "join.firstPassword.help")}</p>
      <Field label={t(lang, "join.firstPassword.new")} required hint={fmt(t(lang, "password.rules"), { n: minLength })}>
        <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} data-testid="join-password-new" />
      </Field>
      <PasswordStrengthMeter lang={lang} password={password} minLength={minLength} />
      <Field label={t(lang, "join.firstPassword.repeat")} required>
        <Input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} data-testid="join-password-repeat" />
      </Field>
      <div>
        <Button type="submit" variant="primary" disabled={busy || !filled} aria-busy={busy} testId="join-password-save">
          {t(lang, busy ? "join.firstPassword.saving" : "join.firstPassword.save")}
        </Button>
      </div>
      {note ? (
        <p role="alert" style={{ margin: 0, fontSize: TYPE.small, color: K.danger }} data-testid="join-password-note">
          {fmt(t(lang, note), { n: minLength })}
        </p>
      ) : null}
      {note === "join.firstPassword.expired" ? (
        <a href={JOIN_SIGN_IN_PATH} style={{ fontSize: TYPE.small, color: K.ink }} data-testid="join-password-sign-in">
          {t(lang, "join.continue")}
        </a>
      ) : null}
    </form>
  );
}
