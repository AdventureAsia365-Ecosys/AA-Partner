// web/app/(studio)/portal/_components/errors.messages.ts
// AA-1036 (R3) — the sentences of the errors the studio's own API helpers raise (reviewListApi.ts, catalogApi.ts,
// marketplaceApi.ts, the kit's api.ts). A helper throws a StudioError carrying one of these keys and the HTTP
// status (studioError.ts); the component shows it in the UI language through plainError(e, fallback, lang).
// A sentence the API wrote itself (its `detail`) is shown as it is.
import { defineMessages } from "@/app/_kit";

export const ERROR_MESSAGES = defineMessages(
  {
    requestFailed: (status: number) => `Request failed (${status})`,
    saveFailed: (status: number) => `Save failed (${status})`,
    publishFailed: (status: number) => `Publish failed (${status})`,
    postNotThrough: "The post didn't go through — try again in a moment.",
    // AA-1338: why the agency's own channel did not take a publish or an unpublish (studioError.ts channelFailure)
    channelUnreachable: "We could not reach your site or Page. Check that it opens in a browser, then try again.",
    channelRefused: "Your site or Page refused the connection. Connect the channel again under Where your posts go, then try again.",
    channelFailed: "Your site or Page did not accept the change. Try again in a moment.",
    // AA-1088 (M3): the piece needs a final read before it goes live (CIS 409 content_needs_final_check)
    needsFinalCheckOwner:
      "Read this piece through once more before it goes live: we could not confirm every detail in it against the trip (dates, places, what is included). If it reads right, choose Publish anyway.",
    needsFinalCheckEditor:
      "Read this piece through once more before it goes live: we could not confirm every detail in it against the trip (dates, places, what is included). An account owner can then publish it.",
    exportFailed: (status: number) => `Export failed (${status})`,
    ctaMissing: "Add a call to action first: open it from Create in My Content and write it there.",
    rewriteStartFailed: (status: number) => `Could not start the rewrite (${status})`,
    retryFailed: (status: number) => `Retry failed (${status})`,
    rewriteBusy: "A rewrite of this tour is already in progress.",
    rewriteRequestFailed: (status: number) => `Rewrite request failed (${status})`,
    // AA-1126 L1: the CIS 402 ai_quota_exhausted
    aiAllowanceUsed:
      "Your plan's AI writing allowance for this month is used up. Upgrade your plan to keep writing now, or wait until it resets next month.",
    // AA-1144 (D8): CIS 422 fact_locked on an edit of the agency's tour copy
    factLocked:
      "This edit changes a tour fact (days, places, figures or what is or is not included). Only the wording can change: the facts come from Adventure Asia.",
    // AA-1372: approve / reject of a tour version for the agency's site (CIS 403 studio_role_forbidden, 409 version_not_ready)
    decisionForbidden: "Only the account owner or an editor can approve or reject text for your site.",
    versionNotReady: "This version cannot go on your site yet.",
    decisionFailed: (status: number) => `Could not save your decision (${status})`,
    // AA-1240: CIS 403 studio_role_forbidden on any write the person's Content studio role may not make
    studioRoleForbidden: "Your role in this Content studio cannot make this change. Ask the account owner.",
    unknown: "Something went wrong — try again.",
  },
  {
    requestFailed: (status: number) => `Yêu cầu không thành công (${status})`,
    saveFailed: (status: number) => `Không lưu được (${status})`,
    publishFailed: (status: number) => `Đăng bài không thành công (${status})`,
    postNotThrough: "Bài chưa đăng được — vui lòng thử lại sau giây lát.",
    channelUnreachable: "Chúng tôi không kết nối được tới trang của bạn. Hãy kiểm tra trang có mở được trên trình duyệt không, rồi thử lại.",
    channelRefused: "Trang của bạn từ chối kết nối. Hãy kết nối lại kênh trong mục Nơi đăng bài của bạn, rồi thử lại.",
    channelFailed: "Trang của bạn chưa nhận thay đổi này. Vui lòng thử lại sau giây lát.",
    needsFinalCheckOwner:
      "Hãy đọc lại bài này một lần trước khi đăng: chúng tôi chưa xác nhận được mọi chi tiết trong bài so với tour (ngày, địa điểm, dịch vụ bao gồm). Nếu bài đã đúng, chọn Vẫn đăng.",
    needsFinalCheckEditor:
      "Hãy đọc lại bài này một lần trước khi đăng: chúng tôi chưa xác nhận được mọi chi tiết trong bài so với tour (ngày, địa điểm, dịch vụ bao gồm). Sau đó chủ tài khoản có thể đăng bài.",
    exportFailed: (status: number) => `Xuất không thành công (${status})`,
    ctaMissing: "Hãy thêm lời kêu gọi hành động trước: mở bài từ Tạo nội dung trong Nội dung của tôi và viết ở đó.",
    factLocked:
      "Bản sửa này đổi một dữ kiện của tour (số ngày, địa điểm, con số hoặc mục có hay không bao gồm). Chỉ được sửa câu chữ: dữ kiện do Adventure Asia cung cấp.",
    rewriteStartFailed: (status: number) => `Không bắt đầu viết lại được (${status})`,
    retryFailed: (status: number) => `Thử lại không thành công (${status})`,
    rewriteBusy: "Tour này đang được viết lại.",
    rewriteRequestFailed: (status: number) => `Yêu cầu viết lại không thành công (${status})`,
    aiAllowanceUsed:
      "Hạn mức viết bằng AI trong gói của bạn đã dùng hết cho tháng này. Nâng cấp gói để viết tiếp ngay, hoặc chờ đến khi hạn mức được làm mới vào tháng sau.",
    decisionForbidden: "Chỉ chủ tài khoản hoặc biên tập viên mới duyệt hoặc từ chối được nội dung cho trang của bạn.",
    versionNotReady: "Phiên bản này chưa thể lên trang của bạn.",
    decisionFailed: (status: number) => `Không lưu được quyết định của bạn (${status})`,
    studioRoleForbidden: "Vai trò của bạn trong Content studio này không thực hiện được thay đổi này. Hãy hỏi chủ tài khoản.",
    unknown: "Đã có lỗi — vui lòng thử lại.",
  },
);
