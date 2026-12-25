"use client";
// web/app/(studio)/portal/_components/PublishState.tsx
// AA-1338 — the publish state of one piece and what can be done about it, in the list's Status cell and at the top of the
// piece drawer: Ready + Publish, Published + Unpublish, "Connect WordPress" when the channel is not connected, the
// reason when a publish was refused. The buttons are kit WriteOnly: a viewer reads the state only (AA-1240). The state
// is in words; no score or check result of the piece is ever shown to an agency.
import type { ReactNode } from "react";
import { Badge, Button, K, LinkButton, SPACE, StatusBadge, TYPE, WriteOnly, useFormat, useLang, useT } from "@/app/_kit";
import {
  PUBLISH_CONNECTION, contentStatus, contentStatusLabel, publishBlock, type Connections, type ContentStatus,
} from "@/lib/studio/myContent";
import { publishClosedLabel, servedTitle, workClosed } from "./ServedBadge";
import { PUBLISH_MESSAGES } from "./publish.messages";
import type { ContentItem } from "./reviewListApi";
import { publishTarget, type Publishing } from "./usePublishing";

/** Kit Badge tone per status (writing uses the spinning StatusBadge instead). */
const STATUS_TONE: Record<Exclude<ContentStatus, "writing">, "accent" | "success" | "danger"> = {
  published: "accent",
  ready: "success",
  not_ready: "danger",
};

export interface PublishContext {
  publishing: Publishing;
  connections: Connections;
  /** False until both channels answered: no "Connect" is offered to a channel that is connected. */
  connectionsKnown: boolean;
  /** Opens the channels panel (the connect form). */
  onConnect: () => void;
}

/** `inline`: the drawer's line (state and action side by side); default: the list's narrow Status cell. */
export function PublishState({ item, ctx, inline = false }: { item: ContentItem; ctx: PublishContext; inline?: boolean }) {
  const t = useT(PUBLISH_MESSAGES);
  const lang = useLang();
  const { formatDate } = useFormat();
  const status = contentStatus(item);
  const label = contentStatusLabel(status, lang);
  return (
    <div data-testid="publish-state" data-state={status} style={{
      display: "flex", gap: SPACE.sm,
      ...(inline ? { flexWrap: "wrap", alignItems: "center" } : { flexDirection: "column", alignItems: "flex-start", maxWidth: 240 }),
    }}>
      {status === "writing" ? <StatusBadge status="running" label={label} /> : <Badge tone={STATUS_TONE[status]} dot>{label}</Badge>}
      {item.unpublished_at && <Small>{t("unpublishedOn", formatDate(item.unpublished_at))}</Small>}
      {item.post?.live_post_of_discontinued_tour && <Small tone={K.danger}>{t("discontinued")}</Small>}
      {status === "published" && <UnpublishAction item={item} ctx={ctx} />}
      {status === "ready" && <PublishAction item={item} ctx={ctx} />}
      {status === "ready" && <Refusal item={item} ctx={ctx} />}
    </div>
  );
}

function Small({ children, tone = K.muted, title }: { children: ReactNode; tone?: string; title?: string }) {
  return <span title={title} style={{ fontSize: TYPE.caption, color: tone, lineHeight: 1.45 }}>{children}</span>;
}

function UnpublishAction({ item, ctx }: { item: ContentItem; ctx: PublishContext }) {
  const t = useT(PUBLISH_MESSAGES);
  const { post } = item;
  if (!post) return null;
  const { unpublishingId } = ctx.publishing;
  const busy = unpublishingId === post.publish_id;
  return (
    <WriteOnly>
      <Button size="sm" variant="secondary" testId="piece-unpublish" disabled={unpublishingId !== null} onClick={() => ctx.publishing.askUnpublish(item)}>
        {busy ? t("removing") : post.live_post_of_discontinued_tour ? t("removePost") : t("unpublish")}
      </Button>
    </WriteOnly>
  );
}

function PublishAction({ item, ctx }: { item: ContentItem; ctx: PublishContext }) {
  const t = useT(PUBLISH_MESSAGES);
  const lang = useLang();
  if (workClosed(item)) return <Small title={servedTitle(item, lang)}>{publishClosedLabel(item, lang)}</Small>;
  const needs = PUBLISH_CONNECTION[item.channel];
  // A channel the studio does not post to: exported and posted by hand.
  if (!needs) return <Small>{publishBlock(item, ctx.connections, lang)}</Small>;
  if (ctx.connectionsKnown && !ctx.connections[needs]) {
    return (
      <WriteOnly>
        <LinkButton size="sm" testId="piece-connect" onClick={ctx.onConnect}>{t("connectChannel", publishTarget(item.channel))}</LinkButton>
      </WriteOnly>
    );
  }
  const { publishingId } = ctx.publishing;
  const busy = publishingId === item.piece_id;
  return (
    <WriteOnly>
      <Button size="sm" variant="secondary" testId="piece-publish" disabled={publishingId !== null || !ctx.connections[needs]}
        onClick={() => ctx.publishing.askPublish(item)}>
        {busy ? t("publishing") : t("publish")}
      </Button>
    </WriteOnly>
  );
}

function Refusal({ item, ctx }: { item: ContentItem; ctx: PublishContext }) {
  const t = useT(PUBLISH_MESSAGES);
  const refusal = ctx.publishing.refusals[item.piece_id];
  if (!refusal) return null;
  return (
    <div role="alert" data-testid="publish-refusal" style={{
      // A width of its own, so the reason does not stretch the row of a narrow Status column.
      minWidth: 150, textAlign: "left", display: "flex", flexDirection: "column", alignItems: "flex-start", gap: SPACE.sm,
    }}>
      <Small tone={K.danger}>{refusal.text}</Small>
      {refusal.canPublishAnyway && !workClosed(item) && (
        <WriteOnly>
          <Button size="sm" variant="secondary" testId="publish-anyway" disabled={ctx.publishing.publishingId !== null} onClick={() => ctx.publishing.askPublish(item, true)}>
            {t("publishAnyway")}
          </Button>
        </WriteOnly>
      )}
    </div>
  );
}
