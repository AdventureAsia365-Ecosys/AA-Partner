// web/lib/i18nNav.ts
// AA-1450 — the words of the agency menu: the CRM tab names, the group titles of the CRM part of the menu and the
// CRM role names. Spread into lib/i18n.ts (every key exists in both languages), and read on their own by the one agency
// sidebar (app/_kit/local/AgencySidebar.tsx) through the kit i18n (NAV_MESSAGES), so a Content studio page shows the
// CRM tabs in the person's language without loading the whole CRM dictionary.

import { defineMessages } from "@/app/_kit/core/i18n";

export const navEn = {
  "nav.home": "Home",
  "nav.group.crm": "CRM",
  "nav.group.money": "Money",
  "nav.group.grow": "Grow",
  "nav.group.studio": "Apps",
  "nav.pipeline": "Pipeline",
  "nav.clients": "Clients",
  "nav.inbox": "Inbox",
  "nav.tasks": "Tasks",
  "nav.travelling": "Travelling now",
  "nav.calendar": "Calendar",
  "nav.departures": "Departures",
  "nav.payments": "Payments",
  "nav.bookings": "Bookings",
  "nav.aaBookings": "My account with AA",
  "nav.aaTariff": "AA prices",
  "nav.commissions": "Commissions",
  "nav.partners": "Partners",
  "nav.reports": "Reports",
  "nav.marketing": "Marketing",
  "nav.suppliers": "Suppliers",
  "nav.services": "Services",
  "nav.library": "Library",
  "nav.automations": "Automations",
  "nav.studio": "Open Content studio",
  "nav.planner.request": "Trip planner: request add-on",
  "nav.settings": "Settings",
  "nav.help": "Help & what's new",
  "role.owner": "Owner",
  "role.agent": "Agent",
  "role.assistant": "Assistant",
};

export const navVi: Record<keyof typeof navEn, string> = {
  "nav.home": "Trang chủ",
  "nav.group.crm": "CRM",
  "nav.group.money": "Tài chính",
  "nav.group.grow": "Phát triển",
  "nav.group.studio": "Ứng dụng",
  "nav.pipeline": "Quy trình bán",
  "nav.clients": "Khách hàng",
  "nav.inbox": "Hộp thư",
  "nav.tasks": "Công việc",
  "nav.travelling": "Đang đi",
  "nav.calendar": "Lịch",
  "nav.departures": "Đoàn khởi hành",
  "nav.payments": "Thanh toán",
  "nav.bookings": "Đặt chỗ",
  "nav.aaBookings": "Tài khoản với AA",
  "nav.aaTariff": "Giá AA",
  "nav.commissions": "Hoa hồng",
  "nav.partners": "Đối tác",
  "nav.reports": "Báo cáo",
  "nav.marketing": "Tiếp thị",
  "nav.suppliers": "Nhà cung cấp",
  "nav.services": "Dịch vụ",
  "nav.library": "Thư viện",
  "nav.automations": "Tự động hoá",
  "nav.studio": "Mở Content studio",
  "nav.planner.request": "Trip planner: yêu cầu thêm",
  "nav.settings": "Cài đặt",
  "nav.help": "Trợ giúp và tính năng mới",
  "role.owner": "Chủ đại lý",
  "role.agent": "Nhân viên tư vấn",
  "role.assistant": "Trợ lý",
};

/** A word of the agency menu. */
export type NavKey = keyof typeof navEn;

/** The kit catalogue of the menu words (useT(NAV_MESSAGES) inside the I18nProvider of both route groups). */
export const NAV_MESSAGES = defineMessages(navEn, navVi);
