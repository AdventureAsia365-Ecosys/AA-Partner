"use client";
// web/app/(studio)/portal/_components/usePublishing.tsx
// AA-1338 — publishing as an action of a piece in My Content (it was the Publish page's Ready to Publish and Published
// lists). Every rule of those lists is kept:
//   - AA-1218: Publish (and the owner's "Publish anyway") names the post and the channel and waits for a confirm;
//     Unpublish does too;
//   - AA-1088 (M3): a piece CIS could not fully confirm against the trip is refused (409 content_needs_final_check).
//     The reason stays on the piece in the UI language and only the account owner gets "Publish anyway", which asks
//     again before it sends the owner's choice (CIS audits it);
//   - AA-815: an Unpublish puts the piece back to Ready.
// CIS decides every publish; nothing here lets a click through that CIS would refuse.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError, K, SPACE, TYPE, useLang, useT, useToast } from "@/app/_kit";
import { useConfirm } from "@/components/useConfirm";
import { pieceTitle } from "@/lib/studio/myContent";
import { afterUnpublishSentence } from "./ServedBadge";
import { channelName } from "./channelLabels";
import { STUDIO_CONFIRM_MESSAGES } from "./confirm.messages";
import { PUBLISH_MESSAGES } from "./publish.messages";
import { PUBLISH_LOG_QUERY_KEY, publishPiece, unpublishPost, type ContentItem, type PublishedRow } from "./reviewListApi";
import { StudioError, plainError, removeFailure } from "./studioError";

/** The channel a post is published on, by the name the tenant knows it ("WordPress", not "Blog"). */
export function publishTarget(channel: string): string {
  return { blog: "WordPress", facebook: "Facebook" }[channel] ?? channelName(channel);
}

export interface PublishRefusal {
  text: string;
  /** Only for the account owner, only after the final-read refusal. */
  canPublishAnyway: boolean;
}

export function usePublishing() {
  const t = useT(PUBLISH_MESSAGES);
  const c = useT(STUDIO_CONFIRM_MESSAGES);
  const lang = useLang();
  const toast = useToast();
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [refusals, setRefusals] = useState<Record<string, PublishRefusal>>({});

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["content-reviews"] });
    void qc.invalidateQueries({ queryKey: PUBLISH_LOG_QUERY_KEY });
  };
  const setRefusal = (pieceId: string, refusal: PublishRefusal | null) => setRefusals((prev) => {
    const next = { ...prev };
    if (refusal) next[pieceId] = refusal;
    else delete next[pieceId];
    return next;
  });

  const publishM = useMutation({
    mutationFn: (v: { pieceId: string; anyway: boolean }) => publishPiece(v.pieceId, { publishAnyway: v.anyway }),
    onMutate: (v) => setRefusal(v.pieceId, null),
    onSuccess: () => {
      toast.success(t("published"));
      refresh();
    },
    onError: (e, v) => setRefusal(v.pieceId, {
      text: plainError(e, t("network"), lang),
      canPublishAnyway: e instanceof StudioError && e.code === "needsFinalCheckOwner",
    }),
  });

  const unpublishM = useMutation({
    mutationFn: (post: PublishedRow) => unpublishPost(post.publish_id),
    onSuccess: (_d, post) => {
      toast.success(t("removedFrom", publishTarget(post.channel)));
      refresh();
    },
    onError: (e, post) => {
      // 404 = already unpublished elsewhere (the refresh shows it); anything else = still live.
      toast.error(e instanceof ApiError && e.status === 404
        ? t("alreadyUnpublished")
        : t("stillPublished", publishTarget(post.channel), plainError(removeFailure(e), t("unpublishFailed"), lang)), 8000);
      refresh();
    },
  });

  async function askPublish(item: ContentItem, anyway = false) {
    const channel = channelName(item.channel, lang);
    const ok = await confirm({
      title: c("publishTitle", pieceTitle(item, lang), channel),
      body: anyway ? (
        <>
          <span style={{ display: "block" }}>{c("publishAnywayBody")}</span>
          <span style={{ display: "block", marginTop: SPACE.sm }}>{c("publishBody", channel)}</span>
        </>
      ) : c("publishBody", channel),
      confirmLabel: anyway ? t("publishAnyway") : c("publishAction"),
      destructive: anyway,
      testId: "publish-confirm",
    });
    if (ok !== null) publishM.mutate({ pieceId: item.piece_id, anyway });
  }

  async function askUnpublish(item: ContentItem) {
    const post = item.post;
    if (!post) return;
    const ok = await confirm({
      title: t("confirmTitle"),
      body: (
        <>
          <span style={{ display: "block", color: K.body }}>
            <strong>{pieceTitle(item, lang)}</strong> {t("willBeRemoved", publishTarget(post.channel))}
            {post.channel === "blog" ? t("wpTrash") : ""}.
          </span>
          <span style={{ display: "block", marginTop: SPACE.sm, color: K.muted, fontSize: TYPE.small }}>
            {afterUnpublishSentence(post, lang)}
          </span>
        </>
      ),
      confirmLabel: t("unpublish"),
      destructive: true,
      testId: "unpublish-confirm",
    });
    if (ok !== null) unpublishM.mutate(post);
  }

  return {
    refusals,
    /** The piece being published (every other Publish waits for it), else null. */
    publishingId: publishM.isPending ? publishM.variables.pieceId : null,
    unpublishingId: unpublishM.isPending ? unpublishM.variables.publish_id : null,
    askPublish: (item: ContentItem, anyway = false) => void askPublish(item, anyway),
    askUnpublish: (item: ContentItem) => void askUnpublish(item),
    dialog,
  };
}

export type Publishing = ReturnType<typeof usePublishing>;
