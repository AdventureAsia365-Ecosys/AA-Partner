// web/lib/i18nPassword.ts
// AA-1276 — the EN / VI strings of Settings > Your password (a member changes their own password after confirming
// it's them with a fresh sign-in, root ADR 0006f). Spread into lib/i18n.ts (every key exists in both languages:
// tests/i18n.test.ts).

export const passwordEn = {
  "password.title": "Your password",
  "password.link": "Change your password",
  "password.intro":
    "To change your password, first confirm it's you: you sign in again with your password and your authenticator code. Then enter your current password and the new one.",
  "password.confirm": "Confirm it's you",
  "password.confirmFailed": "That sign-in could not be confirmed. Try again, with your own account.",
  "password.confirmedFor": "Confirmed. You can change your password in the next {n} minutes.",
  "password.current": "Current password",
  "password.new": "New password",
  "password.repeat": "New password again",
  "password.rules":
    "At least {n} characters; any letters, numbers, spaces or symbols. A long passphrase you use nowhere else is best. Very common passwords are refused.",
  "password.save": "Change password",
  "password.done": "Done",
  "password.mismatch": "The two new passwords are not the same.",
  "password.same": "The new password must be different from the current one.",
  "password.changed": "Your password was changed. Use the new one at your next sign-in; your authenticator app stays the same.",
  "password.wrong": "The current password is not right.",
  "password.rejected": "The new password does not meet the password rules.",
  "password.common": "This password is one of the most common passwords. Choose another one.",
  "password.tryLater": "Too many attempts. Try again in a few minutes.",
  "password.confirmAgain": "Your confirmation ended. Confirm it's you again, then change your password.",
  "password.unavailable": "The sign-in service did not answer. Try again in a minute.",
};

export const passwordVi: Record<keyof typeof passwordEn, string> = {
  "password.title": "Mật khẩu của bạn",
  "password.link": "Đổi mật khẩu",
  "password.intro":
    "Để đổi mật khẩu, trước hết hãy xác nhận đó là bạn: bạn đăng nhập lại bằng mật khẩu và mã của ứng dụng xác thực. Sau đó nhập mật khẩu hiện tại và mật khẩu mới.",
  "password.confirm": "Xác nhận đó là bạn",
  "password.confirmFailed": "Không xác nhận được lần đăng nhập đó. Hãy thử lại bằng chính tài khoản của bạn.",
  "password.confirmedFor": "Đã xác nhận. Bạn có thể đổi mật khẩu trong {n} phút tới.",
  "password.current": "Mật khẩu hiện tại",
  "password.new": "Mật khẩu mới",
  "password.repeat": "Nhập lại mật khẩu mới",
  "password.rules":
    "Ít nhất {n} ký tự; chữ, số, dấu cách hay ký hiệu đều được. Tốt nhất là một cụm mật khẩu dài mà bạn không dùng ở nơi nào khác. Mật khẩu quá phổ biến sẽ bị từ chối.",
  "password.save": "Đổi mật khẩu",
  "password.done": "Xong",
  "password.mismatch": "Hai mật khẩu mới không giống nhau.",
  "password.same": "Mật khẩu mới phải khác mật khẩu hiện tại.",
  "password.changed": "Đã đổi mật khẩu. Hãy dùng mật khẩu mới ở lần đăng nhập sau; ứng dụng xác thực vẫn giữ nguyên.",
  "password.wrong": "Mật khẩu hiện tại không đúng.",
  "password.rejected": "Mật khẩu mới chưa đáp ứng quy tắc mật khẩu.",
  "password.common": "Mật khẩu này nằm trong số các mật khẩu phổ biến nhất. Hãy chọn mật khẩu khác.",
  "password.tryLater": "Bạn đã thử quá nhiều lần. Hãy thử lại sau vài phút.",
  "password.confirmAgain": "Phiên xác nhận đã hết. Hãy xác nhận lại đó là bạn rồi đổi mật khẩu.",
  "password.unavailable": "Dịch vụ đăng nhập không phản hồi. Hãy thử lại sau một phút.",
};
