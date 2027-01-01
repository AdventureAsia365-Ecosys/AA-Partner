"use client";
// web/components/settings/DataSend.tsx — AA-1336: what the panels of Settings > Data and privacy share since each has its
// own page: a write through the BFF allow-list (lib/bff.ts, which refuses cross-site writes first) with its busy state and
// its refusal in words, the line a refusal shows in, and the line that says deletion only counts here.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { K, TYPE } from "@/app/_kit";
import { type BffResult, bffSend } from "@/lib/bffClient";
import { t, type Lang } from "@/lib/i18n";
import { portabilityRefusal } from "@/lib/portability";

/** The writes of the rules, settings, holds and trash (AA-942): a success reads the page again. */
export function useLifecycleSend(lang: Lang) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown, refused: (text: string) => void = setError) {
    setError(null);
    setBusy(true);
    const res = await bffSend(method, path, body);
    setBusy(false);
    if (!res.ok) refused(res.detail === "deletion_dry_run" ? t(lang, "data.dryRun") : t(lang, "data.error"));
    else router.refresh();
    return res.ok;
  }
  return { send, busy, error };
}

export type PortabilitySend = <T>(method: "POST", path: string, body?: unknown, opts?: { renew?: boolean }) => Promise<T | null>;

/** The writes of the exports and the data-request log (AA-967): the answer, or null with the refusal in `error`. */
export function usePortabilitySend(lang: Lang): { send: PortabilitySend; busy: boolean; error: string | null; setError: (text: string | null) => void } {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send<T>(method: "POST", path: string, body?: unknown, opts: { renew?: boolean } = {}) {
    setError(null);
    setBusy(true);
    let res: BffResult<T>;
    try {
      res = await bffSend<T>(method, path, body ?? {}, opts);
    } finally {
      setBusy(false);
    }
    if (res.ok) return res.data;
    if (!res.redirecting) setError(t(lang, portabilityRefusal(res.detail))); // else: on its way to sign in again
    return null;
  }
  return { send, busy, error, setError };
}

export function SendError({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p role="alert" style={{ margin: 0, fontSize: TYPE.small, color: K.danger }}>
      {text}
    </p>
  );
}

/** Deletion only counts on this environment (Terraform floor or AA's switch): said on every page that deletes. */
export function DryRunLine({ on, lang }: { on: boolean; lang: Lang }) {
  if (!on) return null;
  return (
    <p data-testid="data-dry-run" style={{ margin: 0, fontSize: TYPE.small, color: K.amber }}>
      {t(lang, "data.dryRun")}
    </p>
  );
}
