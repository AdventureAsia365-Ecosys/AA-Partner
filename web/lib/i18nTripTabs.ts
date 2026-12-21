// web/lib/i18nTripTabs.ts
// AA-1329 — the EN / VI words of the trip page in five tabs: the tab names, the stage stepper, the header's More menu
// and the Quote tab's frame (its sections and empty states; the tour picker and the agency net come later). Spread
// into lib/i18n.ts (every key exists in both languages: tests/i18n.test.ts).

export const tripTabsEn = {
  "tripTabs.label": "Trip sections",
  "tripTabs.overview": "Overview",
  "tripTabs.quote": "Quote",
  "tripTabs.bookings": "Bookings",
  "tripTabs.money": "Money",
  "tripTabs.travellers": "Travellers & documents",
  "tripTabs.stepper": "Trip stage",
  "tripTabs.more": "More",
  "tripTabs.moreLabel": "More trip actions",
  "tripTabs.moveBack": "Move back to {stage}",
  "quoteFrame.tourTitle": "Tour",
  "quoteFrame.tourEmpty": "No tour on this quote yet",
  "quoteFrame.tourEmptyHint": "The tour this quote is built on shows here.",
  "quoteFrame.tourFromSource": "This trip came from an AA tour: it is named under the trip title.",
  "quoteFrame.priceTitle": "Price",
  "quoteFrame.priceEmpty": "No price yet",
  "quoteFrame.priceEmptyHint": "The agency net and the client price show here once the quote has a tour.",
};

export const tripTabsVi: Record<keyof typeof tripTabsEn, string> = {
  "tripTabs.label": "Các phần của chuyến",
  "tripTabs.overview": "Tổng quan",
  "tripTabs.quote": "Báo giá",
  "tripTabs.bookings": "Đặt dịch vụ",
  "tripTabs.money": "Tiền",
  "tripTabs.travellers": "Khách và giấy tờ",
  "tripTabs.stepper": "Giai đoạn của chuyến",
  "tripTabs.more": "Thêm",
  "tripTabs.moreLabel": "Thao tác khác của chuyến",
  "tripTabs.moveBack": "Chuyển về {stage}",
  "quoteFrame.tourTitle": "Tour",
  "quoteFrame.tourEmpty": "Báo giá này chưa có tour",
  "quoteFrame.tourEmptyHint": "Tour làm nền cho báo giá này hiện ở đây.",
  "quoteFrame.tourFromSource": "Chuyến này đến từ một tour AA: tên tour ở dưới tên chuyến.",
  "quoteFrame.priceTitle": "Giá",
  "quoteFrame.priceEmpty": "Chưa có giá",
  "quoteFrame.priceEmptyHint": "Giá net của đại lý và giá cho khách hiện ở đây khi báo giá đã có tour.",
};
