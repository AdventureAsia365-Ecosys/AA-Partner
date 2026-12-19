// web/lib/i18nRoleTabs.ts
// AA-1433 (owner meeting 17/12/2026) — the owner's "Tabs by role" card on Settings > Team and the page a member sees
// when a tab is not in their menu (components/team/TabGate.tsx). Spread into lib/i18n.ts (every key exists in both
// languages).

export const roleTabsEn = {
  "roleTabs.title": "Tabs by role",
  "roleTabs.help": "Each role sees only the tabs ticked here. You always see every tab, and Home, Settings and Help are always shown. Tabs change the menu only: what a role may do stays the same.",
  "roleTabs.tab": "Tab",
  "roleTabs.notForRole": "Not for this role",
  "roleTabs.standardNote": "Standard tabs",
  "roleTabs.customNote": "Your choice",
  "roleTabs.reset": "Use the standard tabs",
  "roleTabs.save": "Save",
  "roleTabs.saved": "Saved. Members see their new menu on their next page.",
  "roleTabs.error": "Could not save. Try again.",
  "roleTabs.hidden.title": "This page is not in your menu",
  "roleTabs.hidden.body": "Your agency owner chose the tabs your role sees, and this page is not one of them. Ask the owner if you need it.",
  "roleTabs.hidden.home": "Go to Home",
} as const;

export const roleTabsVi: Record<keyof typeof roleTabsEn, string> = {
  "roleTabs.title": "Thẻ theo vai trò",
  "roleTabs.help": "Mỗi vai trò chỉ thấy các thẻ được đánh dấu ở đây. Bạn luôn thấy mọi thẻ; Trang chủ, Cài đặt và Trợ giúp luôn hiện. Thẻ chỉ đổi menu: quyền của vai trò giữ nguyên.",
  "roleTabs.tab": "Thẻ",
  "roleTabs.notForRole": "Không dành cho vai trò này",
  "roleTabs.standardNote": "Thẻ chuẩn",
  "roleTabs.customNote": "Bạn đã chọn",
  "roleTabs.reset": "Dùng thẻ chuẩn",
  "roleTabs.save": "Lưu",
  "roleTabs.saved": "Đã lưu. Thành viên thấy menu mới ở trang tiếp theo.",
  "roleTabs.error": "Không lưu được. Hãy thử lại.",
  "roleTabs.hidden.title": "Trang này không có trong menu của bạn",
  "roleTabs.hidden.body": "Chủ đại lý đã chọn các thẻ cho vai trò của bạn, và trang này không nằm trong số đó. Hãy hỏi chủ đại lý nếu bạn cần.",
  "roleTabs.hidden.home": "Về Trang chủ",
};
