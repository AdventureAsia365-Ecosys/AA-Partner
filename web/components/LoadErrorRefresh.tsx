"use client";
// web/components/LoadErrorRefresh.tsx — AA-1221 (S300 UI audit P0-11): the kit LoadError for a section a server page
// reads. A server component cannot pass a function, so this wrapper's Retry renders the route again
// (router.refresh()); the button is disabled while the refresh runs. Client components call the kit LoadError
// directly with their own retry.
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { LoadError } from "@/app/_kit";

export function LoadErrorRefresh({ what, bare, testId }: { what: string; bare?: boolean; testId?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return <LoadError what={what} bare={bare} testId={testId} retrying={pending} onRetry={() => start(() => router.refresh())} />;
}
