---
id: OPS-03-member-account-recovery
title: "Đăng nhập của thành viên đại lý: đổi, quên mật khẩu, điện thoại mới, mất điện thoại"
description: Cách thành viên đại lý đổi hoặc đặt lại mật khẩu, thay hoặc khôi phục ứng dụng xác thực, việc chủ đại lý làm cho một thành viên mất điện thoại, và quy trình của bộ phận hỗ trợ AA cho các trường hợp đại lý không tự giải quyết được.
type: how-to
status: draft
owner: nghiep
audience: [staff, agent, engineer]
applies_to: [aa-crm-api, aa-crm-web]
last_reviewed: 2026-12-10
review_every_days: 90
related: [SEC-01-crm-controls, OPS-01-crm-slo]
lang: vi
translation_of: docs/operations/member-account-recovery.md
---

# Đăng nhập của thành viên đại lý: đổi, quên mật khẩu, điện thoại mới, mất điện thoại

Mọi tài khoản AA Partner đăng nhập bằng mật khẩu và ứng dụng xác thực (bắt buộc đăng nhập hai bước). Trang này nói
thành viên, chủ đại lý và bộ phận hỗ trợ AA làm gì khi một trong hai thứ đó bị quên, cần đổi hoặc bị mất. Thiết kế
nằm ở ADR gốc 0006b sửa đổi A2 và ADR 0006f; ghi chú triển khai ở `docs/implementation-notes/AA-1397*.md` và
`AA-1399*.md` (đặt lại thì mọi phiên kết thúc; dấu vết quên mật khẩu; thành viên đã bị xoá).

## Cho mọi thành viên

| Tình huống | Cần làm gì |
|---|---|
| Bạn muốn đổi mật khẩu | Cài đặt > Mật khẩu của bạn > **Xác nhận đó là bạn** (nhập lại mật khẩu và mã xác thực), rồi nhập mật khẩu hiện tại và mật khẩu mới hai lần. Mật khẩu cũ hết hiệu lực ngay. |
| Bạn quên mật khẩu | Chọn liên kết **quên mật khẩu** (ở trang đã đăng xuất, trang lời mời hoặc trang đăng nhập). Trên trang đặt lại mật khẩu của chính AA Partner, nhập địa chỉ e-mail; AA Partner gửi mã tới địa chỉ đó (hiệu lực một giờ). Nhập mã và mật khẩu mới hai lần (ít nhất 14 ký tự; mật khẩu quá phổ biến bị từ chối; thanh đo cho biết mật khẩu mạnh tới đâu), rồi chọn **Đăng nhập** và dùng mật khẩu mới cùng ứng dụng xác thực như thường lệ. Trang trả lời giống nhau dù địa chỉ có tài khoản hay không. Không thấy e-mail? Hãy xem thư mục thư rác hoặc chọn **Gửi mã mới**. Thử quá nhiều lần: hãy chờ tối đa một giờ. |
| Điện thoại mới, vẫn còn điện thoại cũ | Cài đặt > Mật khẩu của bạn > **Xác nhận đó là bạn** bằng ứng dụng cũ, rồi **Thay ứng dụng xác thực**. Trong ứng dụng mới, thêm một tài khoản bằng khoá cài đặt mà trang hiện ra (hoặc, trên điện thoại, mở liên kết), nhập mã 6 số của ứng dụng mới rồi chọn **Chuyển sang ứng dụng mới**. Ứng dụng cũ vẫn dùng được tới lúc đó và hết dùng được sau đó. Bạn vẫn đăng nhập. |
| Mất điện thoại có ứng dụng xác thực | Nhờ chủ đại lý đặt lại (Cài đặt > Nhóm > **Đặt lại ứng dụng xác thực**). Nếu bạn là chủ đại lý duy nhất, hoặc đại lý đã xoá bạn khỏi nhóm, hãy nhờ bộ phận hỗ trợ của Adventure Asia. Mọi phiên AA Partner của bạn kết thúc ngay: mỗi trình duyệt bạn đang đăng nhập sẽ hiện trang đăng nhập ở thao tác tiếp theo. Hãy đăng nhập bằng mật khẩu của mình (địa chỉ e-mail đã được điền sẵn) và cài ứng dụng mới từ mã QR. Mật khẩu không đổi. |
| Bạn được mời lại sau khi đã rời một đại lý, hoặc bạn đang làm cho một đại lý khác trên AA Partner | Tài khoản của bạn vẫn còn: trang lời mời không hiện mật khẩu dùng một lần. Hãy đăng nhập bằng mật khẩu và ứng dụng xác thực của bạn; dùng liên kết quên mật khẩu hoặc nhờ đặt lại ứng dụng xác thực khi cần. |
| Trang lời mời báo lời mời đã được mở trước đó | Nếu bạn đã tự đặt mật khẩu, hãy đăng nhập bằng mật khẩu đó. Nếu bạn chưa từng chọn mật khẩu, hãy nhờ chủ đại lý gửi lời mời mới: đường link của lời mời mở lại trang lời mời, nơi bạn chọn mật khẩu (AA Partner không bao giờ gửi mật khẩu tạm qua e-mail cho bạn). |
| Trang lời mời báo lượt đăng nhập một lần đã hết hạn khi bạn chọn mật khẩu | Lượt đăng nhập một lần của lời mời chỉ có hiệu lực một ngày. Nếu bạn đã chọn mật khẩu (ví dụ ở một thẻ khác), hãy chọn **Tiếp tục đăng nhập** và dùng mật khẩu đó. Nếu chưa, hãy nhờ chủ đại lý gửi lời mời mới. |

Mã gửi qua e-mail không bao giờ thay cho ứng dụng xác thực: đặt lại mật khẩu vẫn cần ứng dụng ở lần đăng nhập sau, và
mất ứng dụng thì cần chủ đại lý hoặc bộ phận hỗ trợ AA.

## Cho chủ đại lý

- **Đặt lại ứng dụng xác thực bị mất của một thành viên**: Cài đặt > Nhóm, dòng của thành viên > **Đặt lại ứng dụng
  xác thực** > xác nhận. Chỉ làm khi bạn chắc chắn chính thành viên đang yêu cầu (ví dụ qua điện thoại). Điều xảy ra:
  - ứng dụng cũ của họ ngừng hoạt động ngay;
  - mọi phiên AA Partner của họ kết thúc, ở mọi đại lý họ tham gia: AA Partner từ chối các lần đăng nhập trước khi
    đặt lại, và mỗi trình duyệt họ đang đăng nhập chuyển tới trang đăng nhập ở thao tác tiếp theo, trang này hỏi mật
    khẩu rồi ứng dụng mới (kể cả khi trình duyệt vẫn còn nhớ trang đăng nhập);
  - họ nhận e-mail báo chủ đại lý đã đặt lại;
  - Cài đặt > Nhật ký truy cập có hai dòng: "đã đặt lại ứng dụng xác thực của ..." và "đã kết thúc mọi phiên đăng nhập
    của ... (đã đăng xuất khỏi mọi nơi)". Dòng "AA Partner từ chối các phiên cũ; dịch vụ đăng nhập không phản hồi"
    nghĩa là các phiên vẫn kết thúc trong AA Partner nhưng không báo được cho dịch vụ đăng nhập: không cần làm gì, vẫn
    an toàn.
- Bạn không tự đặt lại ứng dụng xác thực của mình ở trang Nhóm: dùng Cài đặt > Mật khẩu của bạn (điện thoại mới), hoặc
  nhờ bộ phận hỗ trợ của Adventure Asia (mất điện thoại).
- Chủ đại lý không bao giờ thấy hay đặt mật khẩu của thành viên. Thành viên quên mật khẩu thì dùng liên kết quên mật
  khẩu.

## Cho bộ phận hỗ trợ AA (quy trình)

Dùng khi đại lý không tự giải quyết được: chủ đại lý duy nhất mất điện thoại, hoặc không liên hệ được chủ đại lý.

1. Xác nhận người yêu cầu với chủ đại lý hoặc, nếu chính là chủ đại lý, qua thông tin liên hệ trong hồ sơ đại lý ở
   CIS. Mở một ticket hỗ trợ; mã ticket được ghi vào dòng nhật ký.
2. Tìm mã thành viên: CIS admin > Agencies (CRM) > đại lý > Members (chỉ mã và vai trò).
   Thành viên mà đại lý đã xoá khỏi nhóm (trạng thái `disabled`) cũng đặt lại được, cho người mất điện thoại và được
   mời lại: nhận lời mời mới cần đăng nhập, mà đăng nhập cần ứng dụng xác thực. Dùng đại lý đã xoá họ (dòng thành
   viên ở đó vẫn trỏ tới người này). Chủ đại lý không làm được việc này.
3. Đặt lại: `POST /crm/ops/v1/tenants/{tenant_id}/members/{member_id}/authenticator-reset` với
   `{"ticket_ref": "<TICKET>"}`, bằng quyền `crm-platform-admin` (crm.ops.v1 1.19). Kết quả là
   `{member_id, authenticator: "reset", signed_out, notified}`. Trang CIS admin Agencies (CRM) chưa có nút cho việc
   này (việc tiếp theo, cạnh nút Deactivate member); trong lúc chờ, tech lead gọi bằng token WORKFORCE
   `crm-platform-admin`. Không cần bước nào trên AWS console.
4. Báo cho người dùng: mọi phiên đang mở của bạn đã kết thúc; đăng nhập bằng mật khẩu của mình, rồi quét mã QR mới.
   Họ cũng nhận e-mail của AA. Thành viên đã bị xoá sau đó nhận lời mời mới mà đại lý gửi.
5. Kiểm tra: nhật ký truy cập của đại lý có `member_mfa_reset` (`allowed`, lý do "bởi bộ phận hỗ trợ của Adventure
   Asia", kèm ticket) và `member_sessions_end` (`signed_out_everywhere`, hoặc `crm_sessions_only` khi Cognito không
   đăng xuất được: CRM vẫn từ chối các phiên cũ; refresh token Cognito của họ khi đó hết hạn theo thời hạn riêng,
   7 ngày).

Từ chối: 409 `member_not_active` (chưa từng tham gia: không có tài khoản để đặt lại; mời lại), 409
`not_partner_account`, 404 `member_not_found` (dòng thành viên đã bị xoá: dùng một đại lý khác nơi người này còn dòng,
hoặc mời lại), 404 `account_not_found` (tài khoản Cognito không còn: xoá khỏi nhóm và mời lại), 503
`reset_not_configured` (quyền Infra chưa được áp dụng), 502 `reset_failed` (thử lại; lệnh gọi lặp lại được).

Mỗi lần chủ đại lý hoặc bộ phận hỗ trợ đặt lại đều báo động (`aa-identity-<env>-partner-admin-bypass`, AdminDeleteSoftwareToken). Báo động đúng dự
kiến có dòng `member_mfa_reset` trong nhật ký truy cập của đại lý cùng phút. Không có dòng đó: xử lý như sự cố (làm
theo nội dung báo động: tìm người dùng, vô hiệu hoá, đăng xuất khỏi mọi nơi).

**Quên mật khẩu và mất ứng dụng xác thực cùng lúc**: thành viên dùng liên kết quên mật khẩu trước (mã qua e-mail), rồi
chủ đại lý hoặc bộ phận hỗ trợ AA đặt lại ứng dụng xác thực. Không cần bước nào trên AWS console.

## Những gì được ghi lại

- `password_change` (Cài đặt > Mật khẩu của bạn), `member_mfa_reset` (chủ đại lý, bộ phận hỗ trợ AA hoặc thành viên
  tự thay; lần bị từ chối ghi `denied` kèm lý do) và, sau khi chủ đại lý hoặc hỗ trợ AA đặt lại, `member_sessions_end`
  (các phiên kết thúc thế nào): nhật ký truy cập của đại lý, chỉ mã và id.
- Web ghi `crm_web_password_step_up` (kèm kích thước cookie step-up), `crm_web_password_change`,
  `crm_web_authenticator_replace`, `crm_web_forgot_password_started` (trang của trang đăng nhập Cognito, khi tắt thiết
  lập), `crm_web_password_reset` (trang của chính AA Partner: bước và kết quả) và `crm_web_session_revoked` (một trình duyệt có
  phiên bị kết thúc: ở đâu, vì sao); API ghi `crm_member_authenticator_reset` và `crm_session_revoked`. Không bao giờ
  ghi mật khẩu, mã hay token.
- Việc đặt lại mật khẩu khi quên diễn ra trên trang của chính AA Partner (AA-1276, `WEB_OWN_PASSWORD_RESET` bật) hoặc,
  khi tắt thiết lập đó hay khi ai đó dùng liên kết riêng của trang đăng nhập Cognito, trên trang đăng nhập do Cognito
  quản lý. Cả hai cách, nhật ký truy cập của đại lý đều không có dòng cho việc này (người đó chưa đăng nhập vào đại lý
  nào). Web ghi `crm_web_password_reset` cho từng bước (chỉ kết quả) và `crm_web_password_reset_throttled` khi giới
  hạn theo người truy cập từ chối một bước; API ghi `crm_password_reset_throttled` khi giới hạn theo địa chỉ e-mail
  từ chối một bước. Dấu vết kiểm toán nằm ở AWS, ở hai nơi, đều giữ 365 ngày (AA-CIS-Infra
  `identity_partner.tf`, ADR gốc 0006b A2):
  - **yêu cầu mã**: CloudTrail ghi lệnh gọi API `ForgotPassword` của trang riêng, hoặc `forgotPassword_POST` của
    trang đăng nhập, và quy tắc chép nó vào log group
    `/aws/events/aa-identity-<env>-partner-password-reset`. Sự kiện có thời điểm, IP nguồn, trình duyệt và app client,
    nhưng **không có người nào** (không `sub`, không địa chỉ: lúc đó chưa biết là ai);
  - **đặt mật khẩu mới (bước xác nhận)**: trang đăng nhập **không** ghi sự kiện CloudTrail nào cho bước này (đã kiểm
    trên Dev, S310: không có gì giữa lúc yêu cầu mã và lần đăng nhập tiếp theo). Trigger post-confirmation của Cognito
    chạy cho bước này, và trigger của pool đối tác ghi một dòng `{"event": "password_reset_completed", "sub": ...,
    "client": ..., "source": "PostConfirmation_ConfirmForgotPassword"}` vào
    `/aws/lambda/aa-identity-<env>-partner-post-confirmation`. Đó là bản ghi ai đặt lại mật khẩu và khi nào.
  Không nơi nào báo động: đặt lại mật khẩu là việc bình thường.

### Thành viên nói "Tôi không đặt lại mật khẩu" (hỗ trợ AA)

1. Tìm `sub` của người đó: `aws cognito-idp list-users` trên pool đối tác với bộ lọc `email = "<địa chỉ>"` (chỉ đọc;
   ListUsers không tính là người dùng hoạt động trong tháng).
2. Đọc các bản ghi bước xác nhận (chỉ đọc, một dòng):
   `aws logs filter-log-events --log-group-name /aws/lambda/aa-identity-dev-partner-post-confirmation --filter-pattern '"password_reset_completed"' --start-time <epoch ms> --profile aa365-sso --region us-west-1`
   và giữ các dòng có `sub` đó. Các lần yêu cầu mã quanh thời điểm đó (IP, trình duyệt) nằm ở
   `/aws/events/aa-identity-dev-partner-password-reset` (CloudTrail chậm vài phút; chúng không nêu người nào, nên khớp
   theo thời gian).
3. Một lần đặt lại mà thành viên không yêu cầu nghĩa là có người đọc được hộp thư của họ. Ứng dụng xác thực vẫn bảo vệ
   tài khoản, nhưng xử lý như sự cố: thành viên đổi mật khẩu hộp thư rồi dùng lại liên kết quên mật khẩu, và chủ đại
   lý hoặc hỗ trợ AA đặt lại ứng dụng xác thực sau khi xác nhận đúng người (việc đặt lại cũng đăng xuất họ khỏi mọi
   nơi).
