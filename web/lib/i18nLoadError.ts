// web/lib/i18nLoadError.ts
// AA-1221 (S300 UI audit P0-11): what a card names when its read failed. Each value fills the kit LoadError sentence
// "Could not load {what}. Check your connection and try again." (kit.messages `loadErrorWhat`), so it is a noun phrase
// in the reader's words, lower case, no full stop. Plus the visible fallback of a code the API added before its copy.

export const loadErrorEn = {
  "loadError.agenda": "today's numbers",
  "loadError.needsYou": "what needs you",
  "loadError.homeTiles": "the 12-month figures",
  "loadError.coverage": "the trips missing an automation",
  "loadError.preview": "the preview",
  "loadError.profit": "the profit report",
  "loadError.members": "the team names",
  "loadError.senders": "the list of who sends what",
  "loadError.forward": "the forward-in address",
  "loadError.reassign": "the reassign list",
  "loadError.imports": "your past imports",
  "loadError.voices": "the AI voices",
  "loadError.trash": "the trash",
  "loadError.support": "the support access",
  "loadError.roster": "the roster and the passport checks",
  "loadError.refunds": "the refund requests",
  "loadError.noTripInbox": "the messages with no trip",
  "loadError.incidents": "the incidents of this trip",
  "loadError.opsRelease": "the release to ground operations",
  "loadError.signed": "the signed documents",
  "mail.senders.other": "Other notice",
};

export const loadErrorVi: Record<keyof typeof loadErrorEn, string> = {
  "loadError.agenda": "số liệu hôm nay",
  "loadError.needsYou": "các việc cần bạn xử lý",
  "loadError.homeTiles": "số liệu 12 tháng",
  "loadError.coverage": "các chuyến thiếu tự động hoá",
  "loadError.preview": "bản xem trước",
  "loadError.profit": "báo cáo lợi nhuận",
  "loadError.members": "tên thành viên trong nhóm",
  "loadError.senders": "danh sách ai gửi thư nào",
  "loadError.forward": "địa chỉ chuyển tiếp thư",
  "loadError.reassign": "danh sách việc cần giao lại",
  "loadError.imports": "các lần nhập trước",
  "loadError.voices": "các giọng AI",
  "loadError.trash": "thùng rác",
  "loadError.support": "quyền truy cập hỗ trợ",
  "loadError.roster": "danh sách khách và kiểm tra hộ chiếu",
  "loadError.refunds": "các yêu cầu hoàn tiền",
  "loadError.noTripInbox": "các tin nhắn chưa gắn chuyến",
  "loadError.incidents": "các sự cố của chuyến này",
  "loadError.opsRelease": "phần chuyển cho điều hành mặt đất",
  "loadError.signed": "các tài liệu đã ký",
  "mail.senders.other": "Thông báo khác",
};
