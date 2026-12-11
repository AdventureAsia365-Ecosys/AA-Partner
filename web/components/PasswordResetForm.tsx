"use client";
// web/components/PasswordResetForm.tsx — AA-1276 slice 2 (root ADR 0006f amendment A2): the CRM web's own "Forgot
// password" page, in three stages, like a commercial site:
//   email -> "Send code" (POST /auth/forgot/code): the same "if an account uses this address, a code is on its way"
//            whether or not it has one;
//   code  -> the code, the new password twice with a strength meter, "Reset password" (POST /auth/forgot/confirm);
//            "Send a new code" (an expired code says so) and "Use another e-mail address";
//   done  -> "Sign in" (managed login: the new password, then the authenticator app).
// Checks before sending (two different fields, too short) and words every refusal of the server (wrong / expired code,
// common password, too many tries). The passwords are cleared after a refusal about them and after success; the
// button sends once while an answer is pending. type=password, paste and password managers allowed.
import { useState } from "react";
import { Button, Field, Input, K, LinkButton, TYPE, space } from "@/app/_kit";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { PasswordStrengthMeter } from "./PasswordStrengthMeter";

export type ResetStage = "email" | "code" | "done";

/** The message for a refusal of /auth/forgot/* (its `detail`), or the generic error. */
export function resetKey(detail: unknown): MessageKey {
  switch (detail) {
    case "email_invalid":
    case "invalid_body":
      return "reset.emailInvalid";
    case "code_wrong":
      return "reset.codeWrong";
    case "code_expired":
      return "reset.codeExpired";
    case "password_mismatch":
      return "join.firstPassword.mismatch";
    case "password_short":
      return "join.firstPassword.short";
    case "password_common":
      return "password.common";
    case "password_rejected":
      return "password.rejected";
    case "try_later":
      return "reset.tryLater";
    default:
      return "reset.unavailable";
  }
}

/** A refusal about the passwords themselves: the two fields are cleared so the person types a new one. */
const ABOUT_PASSWORD = new Set<MessageKey>(["join.firstPassword.mismatch", "join.firstPassword.short", "password.common", "password.rejected"]);

/** After an answer to "Reset password": the two password fields are cleared on success and after a refusal about the
 *  password itself; a wrong or expired code keeps them, so only the code is typed again. */
function clearsPasswords(refused: MessageKey | null): boolean {
  return refused === null || ABOUT_PASSWORD.has(refused);
}

/** A check made before anything is sent (the server checks again). */
export function resetProblem(password: string, repeat: string, minLength: number): MessageKey | null {
  if (password !== repeat) return "join.firstPassword.mismatch";
  if (password.length < minLength) return "join.firstPassword.short";
  return null;
}

async function post(path: string, body: Record<string, string>): Promise<MessageKey | null> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    if (res.ok) return null;
    return resetKey(((await res.json().catch(() => null)) as { detail?: unknown } | null)?.detail);
  } catch {
    return "reset.unavailable";
  }
}

export function PasswordResetForm({ lang, minLength, signInHref }: { lang: Lang; minLength: number; signInHref: string }) {
  const [stage, setStage] = useState<ResetStage>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<MessageKey | null>(null);
  const [info, setInfo] = useState<MessageKey | null>(null);

  async function sendCode(again: boolean) {
    if (busy) return;
    setBusy(true);
    setNote(null);
    setInfo(null);
    const refused = await post("/auth/forgot/code", { email });
    setBusy(false);
    if (refused) {
      setNote(refused);
      return;
    }
    setCode("");
    setStage("code");
    setInfo(again ? "reset.resent" : null);
  }

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const problem = resetProblem(password, repeat, minLength);
    if (problem) {
      setNote(problem);
      return;
    }
    setBusy(true);
    setNote(null);
    setInfo(null);
    const refused = await post("/auth/forgot/confirm", { email, code, password, repeat });
    setBusy(false);
    if (clearsPasswords(refused)) {
      setPassword("");
      setRepeat("");
    }
    if (refused) {
      setNote(refused);
      return;
    }
    setStage("done");
  }

  function otherAddress() {
    setStage("email");
    setCode("");
    setPassword("");
    setRepeat("");
    setNote(null);
    setInfo(null);
  }

  const noteLine = <Note lang={lang} note={note} minLength={minLength} />;
  if (stage === "done") return <DoneStage lang={lang} signInHref={signInHref} />;
  if (stage === "email") {
    return <EmailStage lang={lang} email={email} setEmail={setEmail} busy={busy} onSend={() => void sendCode(false)} note={noteLine} />;
  }
  return (
    <CodeStage
      lang={lang}
      minLength={minLength}
      email={email}
      fields={{ code, password, repeat }}
      setters={{ code: setCode, password: setPassword, repeat: setRepeat }}
      busy={busy}
      info={info}
      note={noteLine}
      onConfirm={confirm}
      onResend={() => void sendCode(true)}
      onOtherAddress={otherAddress}
    />
  );
}

/** The refusal line under a stage's button (nothing when there is none). */
function Note({ lang, note, minLength }: { lang: Lang; note: MessageKey | null; minLength: number }) {
  if (!note) return null;
  return (
    <p role="alert" style={{ margin: 0, fontSize: TYPE.small, color: K.danger }} data-testid="reset-note">
      {fmt(t(lang, note), { n: minLength })}
    </p>
  );
}

/** Stage 1: the address and "Send code". */
function EmailStage({ lang, email, setEmail, busy, onSend, note }: {
  lang: Lang; email: string; setEmail: (v: string) => void; busy: boolean; onSend: () => void; note: React.ReactNode;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSend();
      }}
      style={{ display: "grid", gap: space(3), width: "100%" }}
      data-testid="reset-email-form"
    >
      <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "reset.intro")}</p>
      <Field label={t(lang, "reset.email")} required>
        <Input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} data-testid="reset-email" />
      </Field>
      <div>
        <Button type="submit" variant="primary" disabled={busy || !email.trim()} aria-busy={busy} testId="reset-send">
          {t(lang, busy ? "reset.sending" : "reset.send")}
        </Button>
      </div>
      {note}
    </form>
  );
}

type CodeFields = { code: string; password: string; repeat: string };

/** Stage 2: the code, the new password twice with the meter, "Reset password", "Send a new code", another address. */
function CodeStage(props: {
  lang: Lang;
  minLength: number;
  email: string;
  fields: CodeFields;
  setters: Record<keyof CodeFields, (v: string) => void>;
  busy: boolean;
  info: MessageKey | null;
  note: React.ReactNode;
  onConfirm: (e: React.FormEvent) => void;
  onResend: () => void;
  onOtherAddress: () => void;
}) {
  const { lang, minLength, email, fields, setters, busy, info } = props;
  const filled = fields.code.trim() !== "" && fields.password !== "" && fields.repeat !== "";
  return (
    <form onSubmit={props.onConfirm} style={{ display: "grid", gap: space(3), width: "100%" }} data-testid="reset-code-form">
      <p style={{ margin: 0, fontSize: TYPE.small, color: K.ink }} data-testid="reset-sent">
        {fmt(t(lang, "reset.sent"), { email })}
      </p>
      {info ? (
        <p style={{ margin: 0, fontSize: TYPE.small, color: K.ink }} data-testid="reset-info">
          {t(lang, info)}
        </p>
      ) : null}
      <p style={{ margin: 0, fontSize: TYPE.caption, color: K.muted }}>{t(lang, "reset.notReceived")}</p>
      <Field label={t(lang, "reset.code")} required>
        <Input inputMode="numeric" autoComplete="one-time-code" value={fields.code} onChange={(e) => setters.code(e.target.value)} data-testid="reset-code" />
      </Field>
      <Field label={t(lang, "reset.new")} required hint={fmt(t(lang, "password.rules"), { n: minLength })}>
        <Input type="password" autoComplete="new-password" value={fields.password} onChange={(e) => setters.password(e.target.value)} data-testid="reset-new" />
      </Field>
      <PasswordStrengthMeter lang={lang} password={fields.password} minLength={minLength} />
      <Field label={t(lang, "reset.repeat")} required>
        <Input type="password" autoComplete="new-password" value={fields.repeat} onChange={(e) => setters.repeat(e.target.value)} data-testid="reset-repeat" />
      </Field>
      <div>
        <Button type="submit" variant="primary" disabled={busy || !filled} aria-busy={busy} testId="reset-save">
          {t(lang, busy ? "reset.saving" : "reset.save")}
        </Button>
      </div>
      {props.note}
      <div style={{ display: "flex", flexWrap: "wrap", gap: space(4) }}>
        <LinkButton type="button" onClick={props.onResend} disabled={busy} testId="reset-resend">
          {t(lang, "reset.resend")}
        </LinkButton>
        <LinkButton type="button" tone="muted" onClick={props.onOtherAddress} disabled={busy} testId="reset-other-address">
          {t(lang, "reset.otherAddress")}
        </LinkButton>
      </div>
    </form>
  );
}

/** Stage 3: the password was reset; "Sign in". */
function DoneStage({ lang, signInHref }: { lang: Lang; signInHref: string }) {
  return (
    <div style={{ display: "grid", gap: space(3), width: "100%" }} data-testid="reset-done">
      <p style={{ margin: 0, fontSize: TYPE.small, color: K.ink }}>{t(lang, "reset.done")}</p>
      <div>
        <a href={signInHref} data-testid="reset-sign-in" style={{ fontSize: TYPE.small, fontWeight: 600, color: K.accentDeep }}>
          {t(lang, "reset.signIn")}
        </a>
      </div>
    </div>
  );
}
