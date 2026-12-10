"use client";
// web/components/settings/AuthenticatorResetPanel.tsx — Settings > Your password, "Your authenticator app" (AA-1397,
// root ADR 0006b amendment A2). A member who still has the old app (a new phone) replaces it: after "Confirm it's you"
// (the password panel's step-up, GET /auth/password/status says confirmed), "Replace my authenticator app" asks for a
// new secret (POST /auth/password/authenticator {action: "start"}), the page shows it as a setup key and an
// otpauth:// link, and a code of the new app confirms the switch ({action: "verify"}). The old app keeps working until
// then. A member who lost the old app is told to ask the agency owner or Adventure Asia support.
import { useEffect, useState } from "react";
import { Button, Field, Input, K, mono, TYPE, space } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { t, type Lang, type MessageKey } from "@/lib/i18n";

type State = { kind: "loading" } | { kind: "unconfirmed" } | { kind: "confirmed" } | { kind: "enrol"; secret: string; uri: string } | { kind: "done" };

const ENDPOINT = "/auth/password/authenticator";

/** The message for a refusal of /auth/password/authenticator (its `detail`). */
export function resetRefusalKey(detail: unknown): MessageKey {
  switch (detail) {
    case "wrong_code":
    case "invalid_body":
      return "authenticator.wrongCode";
    case "confirm_again":
    case "sign_in_again":
      return "authenticator.confirmAgain";
    case "try_later":
      return "authenticator.tryLater";
    default:
      return "authenticator.failed";
  }
}

/** The setup key in groups of four, easier to type into an app. */
export function groupedKey(secret: string): string {
  return secret.replace(/(.{4})/g, "$1 ").trim();
}

async function call(body: object): Promise<{ ok: boolean; data: Record<string, unknown> | null }> {
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    return { ok: res.ok, data: (await res.json().catch(() => null)) as Record<string, unknown> | null };
  } catch {
    return { ok: false, data: null };
  }
}

export function AuthenticatorResetPanel({ lang }: { lang: Lang }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<MessageKey | null>(null);

  useEffect(() => {
    let live = true;
    void fetch("/auth/password/status", { cache: "no-store" })
      .then(async (res) => ((await res.json().catch(() => null)) as { confirmed?: unknown } | null)?.confirmed === true)
      .catch(() => false)
      .then((confirmed) => {
        if (live) setState({ kind: confirmed ? "confirmed" : "unconfirmed" });
      });
    return () => {
      live = false;
    };
  }, []);

  function refused(detail: unknown) {
    setProblem(resetRefusalKey(detail));
    if (detail === "confirm_again" || detail === "sign_in_again") setState({ kind: "unconfirmed" });
  }

  async function start() {
    setBusy(true);
    setProblem(null);
    const r = await call({ action: "start" });
    const secret = r.data?.secret;
    const uri = r.data?.uri;
    if (r.ok && typeof secret === "string" && typeof uri === "string") setState({ kind: "enrol", secret, uri });
    else refused(r.data?.detail);
    setBusy(false);
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    const r = await call({ action: "verify", code });
    setCode("");
    if (r.ok) setState({ kind: "done" });
    else refused(r.data?.detail);
    setBusy(false);
  }

  return (
    <Panel title={t(lang, "authenticator.title")} testId="settings-authenticator">
      <div style={{ display: "grid", gap: space(3), maxWidth: 460 }}>
        {state.kind === "done" ? (
          <p role="status" style={{ margin: 0, fontSize: TYPE.small, color: K.success }} data-testid="authenticator-done">
            {t(lang, "authenticator.done")}
          </p>
        ) : state.kind === "enrol" ? (
          <form onSubmit={verify} style={{ display: "grid", gap: space(3) }} data-testid="authenticator-enrol">
            <p style={{ margin: 0, fontSize: TYPE.small, color: K.ink }}>{t(lang, "authenticator.enrolHelp")}</p>
            <div style={{ fontFamily: mono, fontSize: TYPE.body, color: K.ink, overflowWrap: "anywhere", userSelect: "all" }} data-testid="authenticator-key">
              {groupedKey(state.secret)}
            </div>
            <a href={state.uri} style={{ fontSize: TYPE.small, color: K.ink }} data-testid="authenticator-open-app">
              {t(lang, "authenticator.openApp")}
            </a>
            <Field label={t(lang, "authenticator.code")} required>
              <Input
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                data-testid="authenticator-code"
              />
            </Field>
            <div>
              <Button type="submit" variant="primary" disabled={busy || code.trim() === ""} testId="authenticator-verify">
                {t(lang, "authenticator.verify")}
              </Button>
            </div>
          </form>
        ) : (
          <>
            <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "authenticator.intro")}</p>
            {state.kind === "confirmed" ? (
              <div>
                <Button variant="secondary" disabled={busy} onClick={() => void start()} testId="authenticator-replace">
                  {t(lang, "authenticator.replace")}
                </Button>
              </div>
            ) : state.kind === "unconfirmed" ? (
              <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }} data-testid="authenticator-need-confirm">
                {t(lang, "authenticator.needConfirm")}
              </p>
            ) : null}
            <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "authenticator.lost")}</p>
          </>
        )}
        {problem ? (
          <p role="status" style={{ margin: 0, fontSize: TYPE.small, color: K.danger }} data-testid="authenticator-note">
            {t(lang, problem)}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
