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
nằm ở ADR gốc 0006b sửa đổi A2 và ADR 0006f; ghi chú triển khai ở `docs/implementation-notes/AA-1397*.md`.

## Cho mọi thành viên

| Tình huống | Cần làm gì |
|---|---|
| Bạn muốn đổi mật khẩu | Cài đặt > Mật khẩu của bạn > **Xác nhận đó là bạn** (nhập lại mật khẩu và mã xác thực), rồi nhập mật khẩu hiện tại và mật khẩu mới hai lần. Mật khẩu cũ hết hiệu lực ngay. |
| Bạn quên mật khẩu | Ở trang đăng nhập chọn liên kết **quên mật khẩu**. AA Partner gửi mã tới e-mail của bạn (hiệu lực một giờ). Nhập mã cùng mật khẩu mới, rồi đăng nhập bằng mật khẩu mới và ứng dụng xác thực như thường lệ. |
| Điện thoại mới, vẫn còn điện thoại cũ | Cài đặt > Mật khẩu của bạn > **Xác nhận đó là bạn** bằng ứng dụng cũ, rồi **Thay ứng dụng xác thực**. Trong ứng dụng mới, thêm một tài khoản bằng khoá cài đặt mà trang hiện ra (hoặc, trên điện thoại, mở liên kết), nhập mã 6 số của ứng dụng mới rồi chọn **Chuyển sang ứng dụng mới**. Ứng dụng cũ vẫn dùng được tới lúc đó và hết dùng được sau đó. Bạn vẫn đăng nhập. |
| Mất điện thoại có ứng dụng xác thực | Nhờ chủ đại lý đặt lại (Cài đặt > Nhóm > **Đặt lại ứng dụng xác thực**). Nếu bạn là chủ đại lý duy nhất, hãy nhờ bộ phận hỗ trợ của Adventure Asia. Sau đó bạn đăng nhập bằng mật khẩu của mình và cài ứng dụng mới từ mã QR. Mật khẩu không đổi. |
| Bạn được mời lại sau khi đã rời một đại lý, hoặc bạn đang làm cho một đại lý khác trên AA Partner | Tài khoản của bạn vẫn còn: trang lời mời không hiện mật khẩu dùng một lần. Hãy đăng nhập bằng mật khẩu và ứng dụng xác thực của bạn; dùng liên kết quên mật khẩu hoặc nhờ đặt lại ứng dụng xác thực khi cần. |
| Trang lời mời báo lời mời đã được mở trước đó | Nếu bạn đã tự đặt mật khẩu, hãy đăng nhập bằng mật khẩu đó. Nếu bạn chưa từng thấy hoặc chưa dùng mật khẩu dùng một lần, hãy nhờ chủ đại lý gửi lời mời mới: lời mời mới hiện một mật khẩu dùng một lần mới. |

Mã gửi qua e-mail không bao giờ thay cho ứng dụng xác thực: đặt lại mật khẩu vẫn cần ứng dụng ở lần đăng nhập sau, và
mất ứng dụng thì cần chủ đại lý hoặc bộ phận hỗ trợ AA.

## Cho chủ đại lý

- **Đặt lại ứng dụng xác thực bị mất của một thành viên**: Cài đặt > Nhóm, dòng của thành viên > **Đặt lại ứng dụng
  xác thực** > xác nhận. Chỉ làm khi bạn chắc chắn chính thành viên đang yêu cầu (ví dụ qua điện thoại). Ứng dụng cũ
  của họ hết dùng được, mọi phiên của họ kết thúc, và họ nhận e-mail báo chủ đại lý đã đặt lại. Ở lần đăng nhập tiếp
  theo họ cài ứng dụng mới sau mật khẩu của họ. Việc đặt lại có trong Cài đặt > Nhật ký truy cập ("đã đặt lại ứng dụng
  xác thực của ...").
- Bạn không tự đặt lại ứng dụng xác thực của mình ở trang Nhóm: dùng Cài đặt > Mật khẩu của bạn (điện thoại mới), hoặc
  nhờ bộ phận hỗ trợ của Adventure Asia (mất điện thoại).
- Chủ đại lý không bao giờ thấy hay đặt mật khẩu của thành viên. Thành viên quên mật khẩu thì dùng liên kết quên mật
  khẩu.

## Cho bộ phận hỗ trợ AA (quy trình)

Dùng khi đại lý không tự giải quyết được: chủ đại lý duy nhất mất điện thoại, hoặc không liên hệ được chủ đại lý.

1. Xác nhận người yêu cầu với chủ đại lý hoặc, nếu chính là chủ đại lý, qua thông tin liên hệ trong hồ sơ đại lý ở
   CIS. Mở một ticket hỗ trợ; mã ticket được ghi vào dòng nhật ký.
2. Tìm mã thành viên: CIS admin > Agencies (CRM) > đại lý > Members (chỉ mã và vai trò).
3. Đặt lại: `POST /crm/ops/v1/tenants/{tenant_id}/members/{member_id}/authenticator-reset` với
   `{"ticket_ref": "<TICKET>"}`, bằng quyền `crm-platform-admin` (crm.ops.v1 1.19). Kết quả là
   `{member_id, authenticator: "reset", signed_out, notified}`. Trang CIS admin Agencies (CRM) chưa có nút cho việc
   này (việc tiếp theo, cạnh nút Deactivate member); trong lúc chờ, tech lead gọi bằng token WORKFORCE
   `crm-platform-admin`. Không cần bước nào trên AWS console.
4. Báo cho người dùng: đăng nhập bằng mật khẩu của mình, rồi quét mã QR mới. Họ cũng nhận e-mail của AA.
5. Kiểm tra: nhật ký truy cập của đại lý có `member_mfa_reset` (`allowed`, lý do "bởi bộ phận hỗ trợ của Adventure
   Asia", kèm ticket).

Từ chối: 409 `member_not_active` (đã rời hoặc chưa tham gia: mời lại), 409 `not_partner_account`, 404
`account_not_found` (tài khoản Cognito không còn: xoá khỏi nhóm và mời lại), 503 `reset_not_configured` (quyền Infra
chưa được áp dụng), 502 `reset_failed` (thử lại; lệnh gọi lặp lại được).

Mỗi lần chủ đại lý hoặc bộ phận hỗ trợ đặt lại đều báo động (`aa-identity-<env>-partner-admin-bypass`, AdminDeleteSoftwareToken). Báo động đúng dự
kiến có dòng `member_mfa_reset` trong nhật ký truy cập của đại lý cùng phút. Không có dòng đó: xử lý như sự cố (làm
theo nội dung báo động: tìm người dùng, vô hiệu hoá, đăng xuất khỏi mọi nơi).

**Quên mật khẩu và mất ứng dụng xác thực cùng lúc**: thành viên dùng liên kết quên mật khẩu trước (mã qua e-mail), rồi
chủ đại lý hoặc bộ phận hỗ trợ AA đặt lại ứng dụng xác thực. Không cần bước nào trên AWS console.

## Những gì được ghi lại

- `password_change` (Cài đặt > Mật khẩu của bạn), `member_mfa_reset` (chủ đại lý, bộ phận hỗ trợ AA hoặc thành viên
  tự thay; lần bị từ chối ghi `denied` kèm lý do): nhật ký truy cập của đại lý, chỉ mã và id.
- Web ghi `crm_web_password_step_up` (kèm kích thước cookie step-up), `crm_web_password_change`,
  `crm_web_authenticator_replace` và `crm_web_forgot_password_started`; API ghi `crm_member_authenticator_reset`. Không
  bao giờ ghi mật khẩu, mã hay token.
- Việc đặt lại mật khẩu khi quên diễn ra trên trang đăng nhập do Cognito quản lý, nên CRM không thấy và nhật ký truy
  cập của đại lý không có dòng cho việc này. Dấu vết kiểm toán nằm ở AWS: mọi sự kiện quên mật khẩu của pool đối tác
  (yêu cầu mã, xác nhận mã, đặt mật khẩu mới; qua trang đăng nhập hay API) được chép từ CloudTrail vào log group
  `/aws/events/aa-identity-<env>-partner-password-reset`, giữ 365 ngày (AA-CIS-Infra `identity_partner.tf`, ADR gốc
  0006b A2). Mỗi sự kiện có thời điểm, IP nguồn, trình duyệt và `sub` Cognito của người đó (không có địa chỉ e-mail).
  Không báo động: đặt lại mật khẩu là việc bình thường.

### Thành viên nói "Tôi không đặt lại mật khẩu" (hỗ trợ AA)

1. Đọc dấu vết (chỉ đọc, một dòng):
   `aws logs filter-log-events --log-group-name /aws/events/aa-identity-dev-partner-password-reset --start-time <epoch ms> --profile aa365-sso --region us-west-1`
   (CloudTrail chậm vài phút; lịch sử sự kiện CloudTrail giữ cùng các sự kiện này 90 ngày).
2. Khớp người: `sub` của họ nằm ở `detail.additionalEventData.sub`; `aws cognito-idp list-users` với bộ lọc
   `sub = "<sub>"` trên pool đối tác cho biết tài khoản.
3. Một lần đặt lại mà thành viên không yêu cầu nghĩa là có người đọc được hộp thư của họ. Ứng dụng xác thực vẫn bảo vệ
   tài khoản, nhưng xử lý như sự cố: thành viên đổi mật khẩu hộp thư rồi dùng lại liên kết quên mật khẩu, và chủ đại
   lý hoặc hỗ trợ AA đặt lại ứng dụng xác thực sau khi xác nhận đúng người (việc đặt lại cũng đăng xuất họ khỏi mọi
   nơi).
