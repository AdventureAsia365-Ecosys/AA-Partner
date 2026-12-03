// web/app/(studio)/portal/_components/siteState.messages.ts
// AA-1372 — My Tours: where a tour version stands on the agency's TripPlanner site, and the approve / reject step
// (lib/studio/siteState.ts), in English and Vietnamese.
import { defineMessages } from "@/app/_kit";

export const SITE_STATE_MESSAGES = defineMessages(
  {
    stateLive: "Live on my site",
    stateWaiting: "Waiting for my approval",
    stateNotShown: "Not on my site",
    heading: "My TripPlanner site",
    explainLive: "Travellers see this text on your site.",
    explainWaiting: "Your site does not show this AI-written text until you approve it.",
    explainNoSite: "Your agency has no TripPlanner site yet, so no site shows this tour.",
    explainTourNotLive: "Adventure Asia has paused or retired this tour, so no site shows it.",
    explainRejected: "You kept this text off your site.",
    explainReplaced: "A newer approved or edited version of this tour is on your site.",
    explainNotReady: "This version is not ready for your site yet.",
    showOnSite: "Show on my site",
    showing: "Showing…",
    reject: "Reject",
    rejecting: "Rejecting…",
    saveFirst: "Save your edits first: approving shows the saved text.",
    viewerNote: "Only the account owner or an editor can approve text for your site.",
    shownToast: "Approved. Your site shows this text within 30 minutes.",
    rejectedToast: "Rejected. Your site stops showing this text within 30 minutes.",
    confirmShowTitle: (title: string) => `Show "${title}" on your site?`,
    confirmShowBody:
      "Travellers will see this version of the tour on your TripPlanner site within 30 minutes. You can reject it later to take it down.",
    confirmShowAction: "Show on my site",
  },
  {
    stateLive: "Đang hiện trên trang của tôi",
    stateWaiting: "Chờ tôi duyệt",
    stateNotShown: "Không hiện trên trang của tôi",
    heading: "Trang TripPlanner của tôi",
    explainLive: "Khách du lịch đang thấy nội dung này trên trang của bạn.",
    explainWaiting: "Trang của bạn chưa hiện nội dung do AI viết này cho tới khi bạn duyệt.",
    explainNoSite: "Đại lý của bạn chưa có trang TripPlanner, nên chưa trang nào hiện tour này.",
    explainTourNotLive: "Adventure Asia đã tạm dừng hoặc ngừng tour này, nên không trang nào hiện tour.",
    explainRejected: "Bạn đã giữ nội dung này khỏi trang của mình.",
    explainReplaced: "Trang của bạn đang hiện một phiên bản mới hơn đã duyệt hoặc đã chỉnh sửa của tour này.",
    explainNotReady: "Phiên bản này chưa sẵn sàng để lên trang của bạn.",
    showOnSite: "Hiện trên trang của tôi",
    showing: "Đang hiện…",
    reject: "Từ chối",
    rejecting: "Đang từ chối…",
    saveFirst: "Hãy lưu bản sửa trước: khi duyệt, trang sẽ hiện nội dung đã lưu.",
    viewerNote: "Chỉ chủ tài khoản hoặc biên tập viên mới duyệt được nội dung cho trang của bạn.",
    shownToast: "Đã duyệt. Trang của bạn sẽ hiện nội dung này trong vòng 30 phút.",
    rejectedToast: "Đã từ chối. Trang của bạn sẽ thôi hiện nội dung này trong vòng 30 phút.",
    confirmShowTitle: (title: string) => `Hiện "${title}" trên trang của bạn?`,
    confirmShowBody:
      "Khách du lịch sẽ thấy phiên bản này của tour trên trang TripPlanner của bạn trong vòng 30 phút. Bạn có thể từ chối sau để gỡ xuống.",
    confirmShowAction: "Hiện trên trang của tôi",
  },
);
