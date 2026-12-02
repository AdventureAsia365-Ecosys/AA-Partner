// web/components/ReadSection.tsx — AA-1221 (S300 UI audit P0-11): one section of a server page from one read. The
// read succeeded: the section (`children(data)`). It failed (lib/loadState.ts readFailed: unreachable, 5xx, 429, ...):
// the kit LoadError with Retry (LoadErrorRefresh). It was refused or the record is not there (403, 404), or it was
// never made (null): nothing, as before. Replaces rendering a section only on success, which hid a failed read.
import type { ReactNode } from "react";
import { LoadErrorRefresh } from "@/components/LoadErrorRefresh";
import type { ApiResult } from "@/lib/crmApi";
import { readFailed } from "@/lib/loadState";

export function ReadSection<T>({
  result,
  what,
  testId,
  bare,
  children,
}: {
  result: ApiResult<T> | null | undefined;
  /** What could not load, in the reader's words (lib/i18nLoadError.ts). */
  what: string;
  testId?: string;
  bare?: boolean;
  children: (data: T) => ReactNode;
}) {
  if (result?.ok) return <>{children(result.data)}</>;
  return readFailed(result) ? <LoadErrorRefresh what={what} testId={testId} bare={bare} /> : null;
}
