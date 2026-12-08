"use client";
// web/components/settings/PasswordChangeForm.tsx — Settings > Your password (AA-1276, root ADR 0006f). Two states:
//   - not confirmed: "Confirm it's you" opens the step-up sign-in (GET /auth/password/start: password and
//     authenticator code again), which returns here;
//   - confirmed (GET /auth/password/status): current password + new password twice, posted to /auth/password/change
//     (same origin; the passwords go from there to Cognito only). A change ends the confirmation; "Done" ends it too.
// The fields are cleared after every answer. Password inputs are type=password with paste and password managers
// allowed (autocomplete current-password / new-password).
import { useEffect, useState } from "react";
import { Button, Field, Input, K, TYPE, space } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";

type Status = { kind: "loading" } | { kind: "unconfirmed" } | { kind: "confirmed"; expiresAt: number } | { kind: "error" };

/** The message for a refusal of /auth/password/change (its `detail`), or the generic API error. */
export function refusalKey(detail: unknown): MessageKey {
  switch (detail) {
    case "wrong_password":
      return "password.wrong";
    case "password_rejected":
      return "password.rejected";
    case "password_common":
      return "password.common";
    case "password_same":
      return "password.same";
    case "try_later":
      return "password.tryLater";
    case "confirm_again":
    case "sign_in_again":
      return "password.confirmAgain";
    case "unavailable":
      return "password.unavailable";
    default:
      return "error.api";
  }
}

/** A check made before anything is sent: the two new passwords match and differ from the current one. */
export function localProblem(current: string, next: string, repeat: string): MessageKey | null {
  if (next !== repeat) return "password.mismatch";
  if (next === current) return "password.same";
  return null;
}

/** Whole minutes left (at least 1) before the confirmation ends. */
export function minutesLeft(expiresAt: number, nowMs: number = Date.now()): number {
  return Math.max(1, Math.floor((expiresAt * 1000 - nowMs) / 60_000));
}

/** GET /auth/password/status: confirmed (with when it ends), not confirmed, or the service did not answer. */
async function readStatus(): Promise<Status> {
  try {
    const res = await fetch("/auth/password/status", { cache: "no-store" });
    const body = (await res.json().catch(() => null)) as { confirmed?: unknown; expiresAt?: unknown } | null;
    if (res.ok && body?.confirmed === true && typeof body.expiresAt === "number") return { kind: "confirmed", expiresAt: body.expiresAt };
    return res.ok || res.status === 401 ? { kind: "unconfirmed" } : { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

export function PasswordChangeForm({ lang, minLength, confirmFailed }: { lang: Lang; minLength: number; confirmFailed: boolean }) {
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "danger" | "success"; key: MessageKey } | null>(
    confirmFailed ? { tone: "danger", key: "password.confirmFailed" } : null,
  );

  useEffect(() => {
    let live = true;
    void readStatus().then((next) => {
      if (live) setStatus(next);
    });
    return () => {
      live = false;
    };
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const problem = localProblem(current, next, repeat);
    if (problem) {
      setNote({ tone: "danger", key: problem });
      return;
    }
    setBusy(true);
    setNote(null);
    let key: MessageKey = "error.api";
    let ok = false;
    let detail: unknown = null;
    try {
      const res = await fetch("/auth/password/change", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ current, next }),
        cache: "no-store",
      });
      ok = res.ok;
      if (!ok) {
        detail = ((await res.json().catch(() => null)) as { detail?: unknown } | null)?.detail;
        key = refusalKey(detail);
      }
    } catch {
      key = "error.api";
    }
    setBusy(false);
    setCurrent("");
    setNext("");
    setRepeat("");
    setNote(ok ? { tone: "success", key: "password.changed" } : { tone: "danger", key });
    // A change ends the confirmation; so does an expired or revoked one.
    if (ok || detail === "confirm_again") setStatus({ kind: "unconfirmed" });
  }

  async function done() {
    setBusy(true);
    try {
      await fetch("/auth/password/end", { method: "POST", cache: "no-store" });
    } catch {
      // the cookie expires on its own; the page shows the unconfirmed state either way
    }
    setBusy(false);
    setNote(null);
    setStatus({ kind: "unconfirmed" });
  }

  const filled = current !== "" && next !== "" && repeat !== "";
  return (
    <Panel title={t(lang, "password.title")} testId="settings-password">
      <div style={{ display: "grid", gap: space(3), maxWidth: 460 }}>
        {status.kind === "confirmed" ? (
          <form onSubmit={submit} style={{ display: "grid", gap: space(3) }} data-testid="password-form">
            <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }} data-testid="password-confirmed">
              {fmt(t(lang, "password.confirmedFor"), { n: minutesLeft(status.expiresAt) })}
            </p>
            <Field label={t(lang, "password.current")} required>
              <Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} data-testid="password-current" />
            </Field>
            <Field label={t(lang, "password.new")} required hint={fmt(t(lang, "password.rules"), { n: minLength })}>
              <Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} data-testid="password-new" />
            </Field>
            <Field label={t(lang, "password.repeat")} required>
              <Input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} data-testid="password-repeat" />
            </Field>
            <div style={{ display: "flex", gap: space(2) }}>
              <Button type="submit" variant="primary" disabled={busy || !filled} testId="password-save">
                {t(lang, "password.save")}
              </Button>
              <Button type="button" variant="ghost" disabled={busy} onClick={() => void done()} testId="password-done">
                {t(lang, "password.done")}
              </Button>
            </div>
          </form>
        ) : (
          <form method="get" action="/auth/password/start" style={{ display: "grid", gap: space(3) }} data-testid="password-confirm-form">
            <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "password.intro")}</p>
            <div>
              <Button type="submit" variant="primary" disabled={status.kind === "loading"} testId="password-confirm">
                {t(lang, "password.confirm")}
              </Button>
            </div>
          </form>
        )}
        {status.kind === "error" ? (
          <p role="status" style={{ margin: 0, fontSize: TYPE.small, color: K.danger }}>
            {t(lang, "password.unavailable")}
          </p>
        ) : null}
        {note ? (
          <p role="status" style={{ margin: 0, fontSize: TYPE.small, color: note.tone === "danger" ? K.danger : K.success }} data-testid="password-note">
            {t(lang, note.key)}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
