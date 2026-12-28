"use client";
// web/app/(studio)/portal/_components/CreateLink.tsx
// AA-1338 — My Content's header way to the Create workspace. Role-aware like the Publish link it replaces (AA-1240): the
// orange action for an owner or editor; a viewer may read the topics, so a viewer gets a plain text link worded as
// reading, never a button that looks like a write. Nothing while the role is not known (no orange button flashes, then
// turns into a link).
import Link from "next/link";
import { Plus } from "lucide-react";
import { K, SPACE, TYPE, sans, useT } from "@/app/_kit";
import { ROUTES } from "@/app/_kit/local/studio/portalNav";
import { PAGES_MESSAGES } from "../content/content.messages";
import { useStudioGate } from "./StudioRoleGate";

export function CreateLink() {
  const t = useT(PAGES_MESSAGES);
  const { allowed } = useStudioGate();
  if (allowed === null) return null;
  if (!allowed) {
    return (
      <Link href={ROUTES.create} data-testid="my-content-create-view" style={{
        color: K.accentDeep, fontSize: TYPE.small, fontWeight: 600, textDecoration: "underline", fontFamily: sans,
      }}>
        {t("createView")}
      </Link>
    );
  }
  return (
    <Link href={ROUTES.create} data-testid="my-content-create" style={{
      display: "inline-flex", alignItems: "center", gap: SPACE.sm, padding: `${SPACE.sm} ${SPACE.lg}`, borderRadius: 999,
      background: K.accent, color: K.onAccent, fontSize: TYPE.caption, fontWeight: 600,
      textDecoration: "none", fontFamily: sans, textTransform: "uppercase", letterSpacing: "0.06em",
    }}>
      <Plus size={13} aria-hidden /> {t("create")}
    </Link>
  );
}
