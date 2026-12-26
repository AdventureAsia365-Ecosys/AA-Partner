// web/lib/legal/aiUse.messages.ts
// AA-1346: Vietnamese for the AI features in ./aiUse.generated.json (root AI Use Register, "Public summary", copied by
// api/scripts/gen_legal_annex.py). Keyed by the English sentence: when the register changes one, its translation is
// missing here and tests/legalDocument.test.ts fails until it is translated again. Company names stay as they are.

export const AI_USE_VI: Readonly<Record<string, string>> = {
  "Writing your content": "Viết nội dung cho bạn",
  "Rewrites catalogue tours in your brand voice, suggests angles, and writes blog and social pieces.":
    "Viết lại tour trong danh mục theo giọng văn thương hiệu của bạn, gợi ý góc viết, và viết bài blog, bài mạng xã hội.",
  "Tour content, your brand settings and your instructions for each piece.":
    "Nội dung tour, cài đặt thương hiệu của bạn và hướng dẫn của bạn cho từng bài.",
  "You review each piece before it is published.": "Bạn kiểm tra từng bài trước khi đăng.",
  "Checking the drafts": "Kiểm tra bản nháp",
  "Scores and checks each draft against the tour content and your brand settings.":
    "Chấm điểm và đối chiếu từng bản nháp với nội dung tour và cài đặt thương hiệu của bạn.",
  "The drafts, tour content and your brand settings.": "Bản nháp, nội dung tour và cài đặt thương hiệu của bạn.",
  "Reply drafts": "Soạn nháp câu trả lời",
  "Drafts client replies and follow-ups.": "Soạn nháp câu trả lời và tin nhắn theo dõi cho khách.",
  "The conversation and trip details, after the CRM replaces the personal details it knows or finds with placeholders. It may not find every detail.":
    "Cuộc trao đổi và thông tin chuyến đi, sau khi CRM thay những thông tin cá nhân mà nó biết hoặc tìm thấy bằng ký hiệu. CRM có thể không tìm được mọi thông tin.",
  "A person in your agency reviews each draft and sends it.": "Một người trong đại lý xem lại từng bản nháp rồi tự gửi.",
  "Ideas from call notes": "Gợi ý từ ghi chú cuộc gọi",
  "Suggests tour items for a day of a proposal from your notes.":
    "Gợi ý các mục tour cho một ngày trong đề xuất, dựa trên ghi chú của bạn.",
  "Your notes and the list of items on offer, after the CRM replaces the personal details it knows or finds with placeholders. It may not find every detail.":
    "Ghi chú của bạn và danh sách các mục đang có, sau khi CRM thay những thông tin cá nhân mà nó biết hoặc tìm thấy bằng ký hiệu. CRM có thể không tìm được mọi thông tin.",
  "A person in your agency adds an idea to the proposal, or not.":
    "Một người trong đại lý quyết định có thêm gợi ý vào đề xuất hay không.",
  "Reading supplier confirmations": "Đọc xác nhận của nhà cung cấp",
  "Reads a confirmation from one of your own suppliers and proposes the booking status and reference.":
    "Đọc xác nhận từ một nhà cung cấp của chính đại lý và đề xuất trạng thái cùng mã đặt chỗ.",
  "The text of the message, never its attachments, after the CRM replaces the personal details it knows or finds with placeholders. It may not find every detail.":
    "Nội dung tin nhắn, không bao giờ gồm tệp đính kèm, sau khi CRM thay những thông tin cá nhân mà nó biết hoặc tìm thấy bằng ký hiệu. CRM có thể không tìm được mọi thông tin.",
  "A person in your agency confirms the change before it is saved.":
    "Một người trong đại lý xác nhận thay đổi trước khi lưu.",
  "Finding personal details": "Tìm thông tin cá nhân",
  "Looks for personal details in a text before any CRM text goes to an AI model.":
    "Tìm thông tin cá nhân trong văn bản trước khi bất kỳ văn bản nào của CRM được gửi tới mô hình AI.",
  "The text to check.": "Văn bản cần kiểm tra.",
  "Automatic. If this step fails, the text is not sent to the model.":
    "Tự động. Nếu bước này lỗi, văn bản không được gửi tới mô hình.",
  "Anthropic (Claude), through the Anthropic API or Amazon Bedrock": "Anthropic (Claude), qua Anthropic API hoặc Amazon Bedrock",
  "OpenAI, through the OpenAI API or Amazon Bedrock": "OpenAI, qua OpenAI API hoặc Amazon Bedrock",
  "Amazon (Nova), through Amazon Bedrock": "Amazon (Nova), qua Amazon Bedrock",
  "Anthropic (Claude), through Amazon Bedrock": "Anthropic (Claude), qua Amazon Bedrock",
  "Jev (TypeSafe), for some partners": "Jev (TypeSafe), với một số đối tác",
  "Amazon (Bedrock Guardrails)": "Amazon (Bedrock Guardrails)",
};
