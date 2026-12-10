# Nâng cấp toàn diện simple-psd-layer-viewer

Status: in progress. Nguồn: nghiên cứu web (Adobe Learn, Photopea Learn, Krita manual, MDN, Chrome Developers). Mục không có nguồn xác minh bị bỏ hoặc đánh dấu rõ.

## Outcome
Biến app thành trình sửa ảnh inpainting-centric dễ dùng: tinh chỉnh vùng chọn, chỉnh sửa không phá hủy, hiệu năng tốt, vẫn giữ mọi test và build xanh.

## Non-goals
Không thêm framework, không thêm dependency nặng, không đổi định dạng PSD đã lưu, không làm clone/heal/adjustment layer (chưa có nguồn xác minh).

## Acceptance (mỗi đợt)
`npm test` và `npm run build` pass, mọi tính năng mới có test, không đổi id DOM hiện có, quyết định thiết kế ghi rõ ở báo cáo đợt.

## Đợt 1: nhanh, rủi ro thấp
- Sửa vùng chọn: Expand/Contract/Feather/Invert (ô nhập pixel) và xem vùng chọn dạng overlay mask. (inpaint.js, panel Inpaint)
- Hiệu năng đọc pixel: `willReadFrequently` cho canvas đọc nhiều (có đo trước/sau) và `getCoalescedEvents` cho nét vẽ mượt. (layer-manager, draw-tools, pointer router)
- Sao chép kết quả ra clipboard (PNG) và bảng phím tắt xem được.

## Đợt 2: lõi không phá hủy (rủi ro cao nhất)
- Patch dán thành layer riêng kèm mask; layer mask tô được; bật/tắt, link mask; Add/Subtract/Intersect cho vùng chọn.
- Test: round-trip PSD qua ag-psd, undo/redo bao thao tác mask, composite có/không mask.

## Đợt 3: mở rộng
- Nhiều variation cho patch (giới hạn bộ nhớ), Web Worker + OffscreenCanvas nếu đo cho thấy cần, dirty-rect nếu đo cho thấy cần.

## Câu hỏi còn mở
- Có cần hỗ trợ Firefox/Safari không (ảnh hưởng File System Access)?
- Codebase đã có layer mask chưa? Quyết định effort thật của Đợt 2 (cần scout).
