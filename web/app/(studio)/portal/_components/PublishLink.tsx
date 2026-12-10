"use client";
// web/app/(studio)/portal/_components/PublishLink.tsx
// AA-1240 — My Content's header way to the Publish page. The orange Publish button is an owner / editor action; a
// viewer may still read the Publish page (its lists under the page's lock note), so a viewer gets a plain text link
// worded as reading ("See what is published"), the way the kit RoleGate offers a readable view, never a button that
// looks like a write. Nothing while the role is not known (no orange button flashes, then turns into a link).
import Link from "next/link";
import { Send } from "lucide-react";
import { K, SPACE, TYPE, sans, useT } from "@/app/_kit";
import { ROUTES } from "@/app/_kit/local/studio/portalNav";
import { PAGES_MESSAGES } from "../content/content.messages";
import { useStudioGate } from "./StudioRoleGate";

/** The header's way to the Publish page: the orange action for an owner or editor, a plain reading link for a viewer. */
export function PublishLink() {
  const t = useT(PAGES_MESSAGES);
  const { allowed } = useStudioGate();
  if (allowed === null) return null;
  if (!allowed) {
    return (
      <Link href={ROUTES.publish} data-testid="my-content-publish-view" style={{
        color: K.accentDeep, fontSize: TYPE.small, fontWeight: 600, textDecoration: "underline", fontFamily: sans,
      }}>
        {t("publishView")}
      </Link>
    );
  }
  return (
    <Link href={ROUTES.publish} data-testid="my-content-publish" style={{
      display: "inline-flex", alignItems: "center", gap: SPACE.sm, padding: `${SPACE.sm} ${SPACE.lg}`, borderRadius: 999,
      background: K.accent, color: K.onAccent, fontSize: TYPE.caption, fontWeight: 600,
      textDecoration: "none", fontFamily: sans, textTransform: "uppercase", letterSpacing: "0.06em",
    }}>
      <Send size={13} aria-hidden /> {t("publish")}
    </Link>
  );
}
