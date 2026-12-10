// web/lib/i18nAuthenticator.ts
// AA-1397 — the EN / VI strings of the authenticator reset: Settings > Your password "Replace my authenticator app"
// (a member who still has the old app) and the Team page's "Reset authenticator" (the owner, for a member who lost it).
// Spread into lib/i18n.ts (every key exists in both languages: tests/i18n.test.ts).

export const authenticatorEn = {
  "authenticator.title": "Your authenticator app",
  "authenticator.intro":
    "New phone? Replace your authenticator app here. First confirm it's you (above, with your current app). Your current app keeps working until the new one is set up.",
  "authenticator.lost":
    "Lost the phone with your authenticator app? You cannot confirm it's you then: ask your agency owner (Settings > Team) or Adventure Asia support to reset it.",
  "authenticator.needConfirm": "Confirm it's you first, with the button above.",
  "authenticator.replace": "Replace my authenticator app",
  "authenticator.enrolHelp":
    "In the new authenticator app, add an account and enter this setup key (or, on the phone, open the link below). Then type the 6-digit code the new app shows.",
  "authenticator.openApp": "Open in an authenticator app on this phone",
  "authenticator.code": "Code from the new app",
  "authenticator.verify": "Switch to the new app",
  "authenticator.done": "Done. Use the new authenticator app from your next sign-in; the old one no longer works for AA Partner.",
  "authenticator.wrongCode": "That code did not match. Check the setup key in the new app and type its current code.",
  "authenticator.confirmAgain": "Your confirmation ended. Confirm it's you again, then replace the app.",
  "authenticator.tryLater": "Too many attempts. Try again in a few minutes.",
  "authenticator.failed": "The authenticator app could not be replaced. Try again in a minute.",
  "mail.senders.path.authenticator_reset_notice": "Authenticator app reset notice",
  "team.mfaReset": "Reset authenticator",
  "team.confirm.mfaResetTitle": "Reset the authenticator app of {name}?",
  "team.confirm.mfaResetBody":
    "Do this only when they lost their authenticator app and you are sure it is them asking (call them). Their old app stops working at once and every AA Partner session of theirs ends: each browser where they are signed in, in any agency, goes to the sign-in page at its next step and asks for their password, then a QR code to set up a new app. Their password does not change. They get an e-mail about it, and the reset is in the access log.",
  "team.mfaResetDone": "Authenticator reset and every session of theirs ended. At their next sign-in they enter their password and set up a new app.",
  "team.error.self_reset": "You cannot reset your own authenticator here. Use Settings > Your password, or ask Adventure Asia support.",
  "team.error.member_not_active": "This member is not active.",
  "team.error.not_partner_account": "This member does not sign in with an AA Partner account.",
  "team.error.account_not_found": "Their sign-in account no longer exists. Remove the member and invite them again.",
  "team.error.reset_not_configured": "Authenticator reset is not set up yet on this environment.",
  "team.error.reset_failed": "The authenticator could not be reset. Try again in a minute.",
};

export const authenticatorVi: Record<keyof typeof authenticatorEn, string> = {
  "authenticator.title": "Ứng dụng xác thực của bạn",
  "authenticator.intro":
    "Đổi điện thoại? Hãy thay ứng dụng xác thực tại đây. Trước hết xác nhận đó là bạn (ở trên, bằng ứng dụng hiện tại). Ứng dụng hiện tại vẫn dùng được cho tới khi ứng dụng mới được cài xong.",
  "authenticator.lost":
    "Mất điện thoại có ứng dụng xác thực? Khi đó bạn không thể xác nhận đó là bạn: hãy nhờ chủ đại lý (Cài đặt > Nhóm) hoặc bộ phận hỗ trợ của Adventure Asia đặt lại.",
  "authenticator.needConfirm": "Hãy xác nhận đó là bạn trước, bằng nút ở trên.",
  "authenticator.replace": "Thay ứng dụng xác thực",
  "authenticator.enrolHelp":
    "Trong ứng dụng xác thực mới, thêm một tài khoản và nhập khoá cài đặt này (hoặc, trên điện thoại, mở liên kết bên dưới). Sau đó nhập mã 6 số mà ứng dụng mới hiện ra.",
  "authenticator.openApp": "Mở bằng ứng dụng xác thực trên điện thoại này",
  "authenticator.code": "Mã từ ứng dụng mới",
  "authenticator.verify": "Chuyển sang ứng dụng mới",
  "authenticator.done": "Xong. Từ lần đăng nhập tiếp theo hãy dùng ứng dụng xác thực mới; ứng dụng cũ không còn dùng được cho AA Partner.",
  "authenticator.wrongCode": "Mã không khớp. Hãy kiểm tra khoá cài đặt trong ứng dụng mới và nhập mã hiện tại của nó.",
  "authenticator.confirmAgain": "Phiên xác nhận đã hết. Hãy xác nhận lại đó là bạn rồi thay ứng dụng.",
  "authenticator.tryLater": "Bạn đã thử quá nhiều lần. Hãy thử lại sau vài phút.",
  "authenticator.failed": "Không thay được ứng dụng xác thực. Hãy thử lại sau một phút.",
  "mail.senders.path.authenticator_reset_notice": "Thông báo đặt lại ứng dụng xác thực",
  "team.mfaReset": "Đặt lại ứng dụng xác thực",
  "team.confirm.mfaResetTitle": "Đặt lại ứng dụng xác thực của {name}?",
  "team.confirm.mfaResetBody":
    "Chỉ làm việc này khi họ mất ứng dụng xác thực và bạn chắc chắn chính họ đang yêu cầu (hãy gọi điện cho họ). Ứng dụng cũ ngừng hoạt động ngay và mọi phiên AA Partner của họ kết thúc: mỗi trình duyệt họ đang đăng nhập, ở bất kỳ đại lý nào, sẽ chuyển tới trang đăng nhập ở thao tác tiếp theo và hỏi mật khẩu của họ, rồi mã QR để cài ứng dụng mới. Mật khẩu của họ không đổi. Họ sẽ nhận e-mail báo việc này, và việc đặt lại có trong nhật ký truy cập.",
  "team.mfaResetDone": "Đã đặt lại và kết thúc mọi phiên của họ. Ở lần đăng nhập tiếp theo họ nhập mật khẩu và cài ứng dụng mới.",
  "team.error.self_reset": "Bạn không thể tự đặt lại ứng dụng xác thực của mình ở đây. Hãy dùng Cài đặt > Mật khẩu của bạn, hoặc nhờ bộ phận hỗ trợ của Adventure Asia.",
  "team.error.member_not_active": "Thành viên này không còn hoạt động.",
  "team.error.not_partner_account": "Thành viên này không đăng nhập bằng tài khoản AA Partner.",
  "team.error.account_not_found": "Tài khoản đăng nhập của họ không còn. Hãy xoá thành viên khỏi nhóm và mời lại.",
  "team.error.reset_not_configured": "Chức năng đặt lại ứng dụng xác thực chưa được thiết lập trên môi trường này.",
  "team.error.reset_failed": "Không đặt lại được ứng dụng xác thực. Hãy thử lại sau một phút.",
};
