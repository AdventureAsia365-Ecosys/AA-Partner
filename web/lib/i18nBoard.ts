// web/lib/i18nBoard.ts
// AA-1331 — the EN / VI words of the pipeline board without a mouse: the Move menu of a card, the List view, the USD
// stage totals and the Completed rail. Spread into lib/i18n.ts (every key exists in both languages: tests/i18n.test.ts).

export const boardEn = {
  "pipeline.dragHint": "Move a trip with the Move menu on its card, or drag the card to another column. A column's menu moves many trips at once.",
  "pipeline.moveHint": "Move a trip with the Move menu on its card. A column's menu moves many trips at once.",
  "pipeline.moveTrip": "Move {title}",
  "pipeline.region": "Pipeline board",
  "pipeline.view": "View",
  "pipeline.view.board": "Board",
  "pipeline.view.list": "List",
  "pipeline.withoutPrice": "{n} without a USD price",
  "pipeline.showCompleted": "Show completed trips",
  "pipeline.noneMatch": "No open trips match these filters.",
  "pipeline.showing": "Showing {shown} of {count}",
  "pipeline.list.caption": "Open trips",
  "pipeline.list.trip": "Trip",
  "pipeline.list.client": "Client",
  "pipeline.list.stage": "Stage",
  "pipeline.list.due": "Due",
  "pipeline.list.departure": "Departure",
  "pipeline.list.value": "Value",
  "pipeline.list.move": "Move",
};

export const boardVi: Record<keyof typeof boardEn, string> = {
  "pipeline.dragHint": "Chuyển một chuyến bằng menu Chuyển trên thẻ, hoặc kéo thẻ sang cột khác. Menu của mỗi cột chuyển nhiều chuyến cùng lúc.",
  "pipeline.moveHint": "Chuyển một chuyến bằng menu Chuyển trên thẻ. Menu của mỗi cột chuyển nhiều chuyến cùng lúc.",
  "pipeline.moveTrip": "Chuyển {title}",
  "pipeline.region": "Bảng quy trình bán",
  "pipeline.view": "Kiểu xem",
  "pipeline.view.board": "Bảng",
  "pipeline.view.list": "Danh sách",
  "pipeline.withoutPrice": "{n} chuyến chưa có giá USD",
  "pipeline.showCompleted": "Xem các chuyến đã hoàn tất",
  "pipeline.noneMatch": "Không có chuyến đang mở nào khớp bộ lọc.",
  "pipeline.showing": "Hiển thị {shown} trên {count}",
  "pipeline.list.caption": "Các chuyến đang mở",
  "pipeline.list.trip": "Chuyến đi",
  "pipeline.list.client": "Khách",
  "pipeline.list.stage": "Giai đoạn",
  "pipeline.list.due": "Hạn",
  "pipeline.list.departure": "Khởi hành",
  "pipeline.list.value": "Giá trị",
  "pipeline.list.move": "Chuyển",
};
