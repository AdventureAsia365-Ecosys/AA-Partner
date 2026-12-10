// web/app/(studio)/portal/_components/studioRole.messages.ts
// AA-1240 — who may change a studio page, in the reader's words, for the kit RoleGate sentence ("Only an owner or
// editor can change this.") of StudioRoleGate.tsx, in English and Vietnamese.
import { defineMessages } from "@/app/_kit";

export const STUDIO_ROLE_MESSAGES = defineMessages(
  {
    content: "an owner or editor",
    account: "the account owner",
  },
  {
    content: "chủ tài khoản hoặc biên tập viên",
    account: "chủ tài khoản",
  },
);
