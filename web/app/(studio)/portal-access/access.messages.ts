// web/app/(studio)/portal-access/access.messages.ts
// AA-1036 (R3) — the studio access pages (no access; AA-1261: the chooser is the shared /select-agency) in English and Vietnamese.
import { defineMessages } from "@/app/_kit";

export const ACCESS_MESSAGES = defineMessages(
  {
    logoAlt: "Adventure Asia",
    signOut: "Sign out",
    support: "Questions? Contact Adventure Asia:",
    unavailableTitle: "Content studio unavailable",
    noAccessTitle: "No Content studio access",
    unavailableBody: "The Content studio could not check your access right now. Try again in a minute.",
    noAccessBody:
      "This account has no access to a Content studio yet. If you expected one, ask Adventure Asia for an invitation, then sign in to AA Partner with the e-mail address the invitation was sent to.",
    tryAgain: "Try again",
  },
  {
    logoAlt: "Adventure Asia",
    signOut: "Đăng xuất",
    support: "Cần hỗ trợ? Liên hệ Adventure Asia:",
    unavailableTitle: "Content studio tạm thời không mở được",
    noAccessTitle: "Chưa có quyền vào Content studio",
    unavailableBody: "Content studio chưa kiểm tra được quyền truy cập của bạn lúc này. Vui lòng thử lại sau một phút.",
    noAccessBody:
      "Tài khoản này chưa được cấp quyền vào Content studio nào. Nếu bạn đang chờ quyền truy cập, hãy nhờ Adventure Asia gửi lời mời, rồi đăng nhập AA Partner bằng đúng địa chỉ e-mail đã nhận lời mời.",
    tryAgain: "Thử lại",
  },
);
