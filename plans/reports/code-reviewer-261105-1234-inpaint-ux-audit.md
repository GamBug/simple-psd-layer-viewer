# Audit Inpaint: UX, bug, hiệu năng (2026-11-05)

Phạm vi: đọc TOÀN BỘ `src/inpaint.js` (958 dòng) + phần inpaint của `src/main.js`, `src/canvas-pointer-router.js`, `src/shortcuts.js`, `src/file-intake.js` (đường Ctrl+V), `src/undo-redo.js`, `src/canvas-renderer.js` (overlay/getRect), `index.html` panel + CSS `#inpaint*`, `tests/inpaint-placement.test.js`, báo cáo audit trước. Không sửa src/index.html.

Phương pháp kiểm chứng: Chromium headless (puppeteer-core + chromium-1248 có sẵn), dev server Vite cổng 5199 do mình bật và đã tắt (port 5199 đã trống). Ảnh test sinh bằng canvas (nền xanh + hình tròn vàng). Script ở `/tmp/inpaint-audit/` (ngoài repo). Mỗi mục ghi rõ: **[VERIFIED]** = chạy thật trong trình duyệt, **[INFERRED]** = suy ra từ code, chưa chạy. Model AI (imgly) cần tải từ mạng nên KHÔNG chạy AI Select thật; phần thuật toán contour được chạy thật bằng cách import `inpaint.js` trong trang và gọi `_gaussianBlur/_marchingSquares` với mask tổng hợp.

## Trả lời ngắn cho 3 câu hỏi
1. **Dễ dùng?** Chưa. Luồng cốt lõi (chọn vùng -> copy ảnh -> dán kết quả AI -> đặt vị trí -> xác nhận) phụ thuộc vào 3 thao tác ẩn: Ctrl+V (không có nút Paste), "click ra ngoài để xác nhận" (không có nút Apply/Cancel, chỉ có toast 1 lần), và Esc xoá luôn cả vùng chọn. Người mới rất dễ làm mất kết quả.
2. **Có bug?** Có. Nặng nhất: toạ độ chuột lệch ~19px sau khi đổi tool (rect cache cũ), đổi tool khi đang đặt ảnh sẽ âm thầm vứt ảnh AI, AI Select cắt sai viền khi vật thể chạm mép vùng chọn.
3. **Chưa tối ưu?** Phần lớn ổn (rAF throttle, feather 4MP ~70ms). Điểm thật sự: blur float trên main thread 2000x2000 ~0.5s, `getImageData` trùng lặp ở commit, `inpaintHistory` không giới hạn. Không có full-canvas copy mỗi mouse move.

## Các phát hiện (xếp theo tác động lên người dùng)

### 1. [HIGH][SAFE][VERIFIED] Toạ độ con trỏ lệch ~19px dọc sau khi đổi tool (cache rect cũ)
- Evidence: `src/canvas-renderer.js:248-253` (`getRect` cache `_cachedRect`), chỉ bị xoá ở `:28-33` (resize/scroll), `:50` (zoom/pan), `:76` (đổi size canvas). Nhưng `src/style.css:293-296` hiện thanh `#tool-options` khi chọn Brush/Rect/Lasso/Gradient -> canvas (căn giữa) dịch xuống ~19px mà không sự kiện nào xoá cache.
- Kiểm chứng: canvas `top` 192 -> 211 sau khi nhấn A/R; rê chuột lên canvas rồi nhấn R rồi kéo từ local (100,100): selection ghi nhận `{x:100,y:119}` (lệch +19). Screenshot cũng thấy khung chọn lệch so với điểm bấm. Ảnh hưởng MỌI tool dùng `getCanvasPos` (brush, lasso, rect, gradient), không riêng inpaint, nhưng với inpaint thì vùng chọn lệch là sai nội dung gửi cho AI.
- Fix: gọi `renderer._cachedRect = null` (thêm method `invalidateRect()`) trong `selectTool` (`src/main.js:253`) và/hoặc gắn `ResizeObserver` vào `#canvas-area` + `#tool-options` để xoá cache. Thêm test getCanvasPos sau thay đổi layout.

### 2. [HIGH][DECISION][VERIFIED] Quy trình dán/xác nhận ẩn: không có nút Paste/Apply/Cancel; Enter vô tác dụng; Esc xoá luôn vùng chọn
- Evidence: dán chỉ qua `paste` event `src/file-intake.js:119-143`; xác nhận chỉ bằng pointerdown ngoài khung (`src/canvas-pointer-router.js:48-56, 184-189`); huỷ = `deselect` (`src/shortcuts.js:131-133` -> `src/main.js:512-515` -> `inpaint.clearSelection()` `src/inpaint.js:876-885`, gọi `cancelPendingPlacement` rồi xoá selection). Panel (`index.html:147-153`) chỉ có Copy Img / Copy Pos / Paste Pos / AI Select / Clear: không có nút dán ảnh từ clipboard.
- Kiểm chứng: Enter khi đang pending -> ảnh vẫn pending (pixel vẫn đỏ); Esc khi pending -> preview biến mất VÀ panel quay lại hint (mất vùng chọn, phải chọn lại). Hướng dẫn duy nhất là toast tiếng Việt thoáng qua `src/file-intake.js:136`. Khi vùng chọn gần phủ kín canvas thì "click ra ngoài" chỉ còn cách bấm ra ngoài canvas (không hiển nhiên).
- Fix đề xuất (kiểu Canva/Photoshop Generative Fill, nơi kết quả hiện kèm thanh Apply/Discard nổi): (a) nút "Paste result" trong panel dùng `navigator.clipboard.read()`; (b) khi pending hiện thanh nổi cạnh khung với "Apply (Enter)" / "Cancel (Esc)"; (c) Enter = commit, Esc lần 1 = chỉ huỷ preview (giữ vùng chọn), Esc lần 2 = bỏ vùng chọn; (d) hint panel ghi đủ 3 bước. Cần bạn chốt vì đổi hành vi phím + thêm UI.

### 3. [HIGH][DECISION][VERIFIED] Đổi tool (phím V/B/E/...) hoặc Delete khi đang pending âm thầm vứt ảnh AI
- Evidence: `src/main.js:261-264` (`selectTool` -> `clearSelection` -> `cancelPendingPlacement` `src/inpaint.js:557-564`); phím tắt đơn không cản khi pending (`src/shortcuts.js:136-163`). Click nút toolbar thì được commit nhờ listener capture (`canvas-pointer-router.js:186-189`) nhưng phím tắt thì không đi qua đó. Hai đường cho kết quả khác nhau cùng một hành động "đổi tool".
- Kiểm chứng: dán, nhấn V -> pending biến mất, pixel trả về màu cũ, không toast, không confirm.
- Fix: thống nhất 1 chính sách. Đề xuất: phím tắt khi pending bị bỏ qua cho tới khi Apply/Cancel (giống modal), hoặc auto-commit như click toolbar. Bạn chọn commit / chặn / hỏi.

### 4. [MED][SAFE][VERIFIED] Slider Feather không có tác dụng ở viền Lasso (chỉ ở viền bounding box)
- Evidence: `src/inpaint.js:933-939` tính `distFromEdge` theo hình chữ nhật bbox; `maskAlpha` từ stencil đa giác (`:895-925`) chỉ là 0/1 (anti-alias 1px). Với Lasso/AI Select (đường dùng chính) viền đa giác là bậc cắt cứng.
- Kiểm chứng (gọi `_applyWithFeathering` trong Chromium, feather=10, tam giác): kênh G dọc viền: `349:204, 350:50, 351:0` (chuyển cứng trong 1px); cùng dữ liệu với Rect: `300:204 -> 310:0` mượt 9px. Preview khi kéo (`canvas-renderer.js:108-150`) cũng không mô phỏng feather -> không có WYSIWYG.
- Fix: với polygon, làm mờ mask (blur alpha stencil bán kính `r`, hoặc distance transform) rồi nhân vào `blend`; chỉ giữ bbox-edge feather cho Rect. Đổi pixel xuất ra cho Lasso nhưng đúng với nhãn "Feather" -> nên báo trước nhưng không phải quyết định sản phẩm. Phân loại SAFE.

### 5. [MED][SAFE][VERIFIED] AI Select cắt sai viền khi vật thể chạm mép vùng chọn
- Evidence: `src/inpaint.js:756-757` chỉ duyệt cell `< w-1`/`< h-1`; `:796` `break` khi ra ngoài; `val()` trả 0 ngoài biên nhưng không có ô nào được duyệt ngoài biên nên đường bao không khép kín. Người dùng thường kéo rect sát vật thể -> mask chạm 4 mép.
- Kiểm chứng (mask tròn r=100 trong crop 200x200, chạm cả 4 mép): `_marchingSquares` trả **278 contour**, contour dài nhất có diện tích đa giác 26 620 so với 31 397 điểm mask thật (thiếu ~15%). Vật thể tròn bên trong (r=60) và blob 7 thuỳ thì chuẩn (11 264 vs 11 277; 12 256 vs 12 266). Mask đặc 100% (crop trùng hẳn vật thể) -> 0 contour -> alert "AI could not detect" sai nghĩa.
- Fix: đệm mask 1-2px giá trị 0 quanh trước khi blur/trace rồi trừ offset; nếu 0 contour mà alpha trung bình cao thì dùng nguyên bbox thay vì báo lỗi. Thêm test với mask chạm biên (không cần model: test thuần thuật toán).

### 6. [MED][SAFE][INFERRED] Race ở AI Select: không khoá thao tác, kết quả có thể ghi đè vùng chọn/layer khác
- Evidence: `src/inpaint.js:593-700` crop từ `layer` bắt ở đầu, nhưng sau `await` (có thể vài giây + tải model lần đầu) gọi `_extractToPanel()` (`:692`) dùng `getSelectedLayer()` HIỆN TẠI và ghi `this.selection` bất chấp người dùng đã Esc/chọn lại/đổi layer/đang pending. Nút chỉ tự `disabled` (`main.js:429-432`); không cancel, không tiến trình lần tải model đầu (callback `progress` chỉ gọi khi `total > 0`, `:618`). Catch `:696-699` chỉ log rồi throw lại (thừa).
- Fix: giữ `const token = ++this._aiToken` và snapshot `{layerId, selection}`; sau await nếu token/layer/selection đổi thì bỏ kết quả. Khoá (hoặc overlay) canvas khi đang chạy AI và hiện thanh tiến trình + nút Cancel; hiện "Downloading model..." lần đầu.

### 7. [MED][SAFE][VERIFIED] Panel và "Inpaint History" lỗi thời sau Undo/Redo; history thực chất là lịch sử vùng chọn
- Evidence: `src/undo-redo.js` không đụng `InpaintManager`; `commitPendingPlacement` ghi ảnh sau-khi-sửa vào panel (`inpaint.js:533-536`). Kiểm chứng: sau commit panel màu magenta, sau Ctrl+Z layer trở về cũ nhưng panel vẫn magenta, số mục history không đổi, vùng chọn vẫn hiển thị.
- `_extractToPanel` (`:306-316`) push 1 mục cho MỌI lần chọn (kể cả Paste Pos, revisit), cộng 1 mục nữa khi commit (`:540`): kết quả kiểm chứng sau 1 chọn = 1 mục, sau chọn + commit = 2 mục. Tiêu đề "Inpaint History" gây hiểu nhầm (không phải lịch sử chỉnh sửa; click chỉ chọn lại vùng, `main.js:549-555`). Mỗi mục lưu cả polygon (Lasso 2px một điểm), không giới hạn số lượng.
- Fix: sau undo/redo gọi `inpaint._extractToPanel()` nếu có selection (hoặc `updateInpaintPanel` callback trong `finish()`); đổi nhãn thành "Recent selections"; chỉ push khi commit (hoặc dedupe theo polygon) và giới hạn ~30 mục.

### 8. [MED][DECISION][VERIFIED] Commit lên layer ẩn hoặc layer khoá alpha: không cảnh báo / bỏ qua alphaLock
- Evidence: `getSelectedLayer` không kiểm `visible` (`src/inpaint.js:115, 269-271, 347`); `_applyWithFeathering` (`:889-957`) không đọc `layer.alphaLock` trong khi brush/eraser/gradient tôn trọng (`draw-tools.js`, xem audit trước #8).
- Kiểm chứng: ẩn layer, chọn vùng, dán, commit -> panel/preview chạy bình thường, pixel hiển thị không đổi (người dùng tưởng không có gì xảy ra); alphaLock được suy ra từ code (INFERRED).
- Fix: khi layer ẩn: toast "Layer is hidden" + (tuỳ chọn) tự bật hiển thị; khi alphaLock: giữ alpha gốc (`aOut = a1` của original). Bạn chọn: chặn, tự hiện layer, hay chỉ cảnh báo.

### 9. [MED][DECISION][INFERRED] Ảnh AI khác tỉ lệ bị kéo méo ép vào đúng w x h vùng chọn
- Evidence: `src/inpaint.js:356` `drawImage(img, 0, 0, w, h)`. Nhiều dịch vụ AI trả khung khác (vuông hoá, upscale, thêm viền): vật thể bị méo; người dùng chỉ sửa được bằng handle sau đó. Với Lasso, ảnh dán còn mất độ phân giải nếu AI trả ảnh lớn hơn (downscale về w x h ở `:521`).
- Fix: nếu tỉ lệ lệch > ~2% thì mở preview ở kích thước "contain/cover" mặc định (hoặc hỏi), giữ nguyên bản gốc độ phân giải cao tới lúc commit. Cần bạn chọn hành vi mặc định.

### 10. [MED][SAFE][VERIFIED] Esc giữa lúc đang kéo chọn không huỷ được; thả chuột vẫn tạo vùng chọn
- Evidence: `clearSelection` (`src/inpaint.js:876-885`) không reset `_isSelecting`/`_startPos`; `onMouseUp` (`:108-171`) vẫn chạy.
- Kiểm chứng: kéo, nhấn Esc, thả -> panel 150x150 hiện ra, history tăng.
- Fix: trong `clearSelection` (hoặc hàm `cancelDrag`) đặt `_isSelecting=false; _startPos=null`.

### 11. [MED][SAFE][INFERRED] Vùng bắt handle tính theo pixel canvas, không theo pixel màn hình -> khó/không bắt được handle khi zoom nhỏ
- Evidence: `src/inpaint.js:403` `threshold = 6` (đơn vị canvas) và `isPointInPendingPlacement` (`:379-384`) dùng bbox kể cả với Lasso. Ở zoom 25% bán kính bắt thực tế ~1.5px màn hình; click hụt handle mà nằm ngoài khung -> KHÔNG kéo được mà lại commit (do `canvas-pointer-router.js:52-54`). Thử kiểm chứng ở 10% không đủ tin cậy (ca thử gộp nhiều biến), nên để INFERRED.
- Fix: truyền `renderer.zoomScale` vào hit-test: `threshold = 8 / zoomScale`, và nới vùng chấp nhận hẳn quanh khung để không commit nhầm khi bấm trượt handle.

### 12. [LOW][SAFE][VERIFIED] Ctrl+V khi chưa chọn vùng âm thầm tạo layer mới
- Evidence: `src/file-intake.js:131-139`: không có selection -> `pasteAsNewLayer`. Kiểm chứng: số layer 1 -> 2. Người dùng đang làm inpaint mà quên chọn vùng sẽ thấy một layer lạ, không giải thích.
- Fix: toast "Pasted as new layer (select an area first to inpaint)" hoặc, khi tool là Rect/Lasso, hiện gợi ý thay vì tạo layer.

### 13. [LOW][SAFE][INFERRED+VERIFIED] Nhãn, ngôn ngữ, thông báo và panel chật
- Evidence: trộn Việt/Anh: tooltip `index.html:149` ("dán sang project khác"), toast `file-intake.js:136`, nhãn "THUỘC TÍNH LAYER" (screenshot). 5 nút theo lưới 2 cột (`style.css:680-690`), nút `Clear` + History bị đẩy dưới màn hình ở viewport cao 900px (screenshot: chỉ thấy Copy Img/Copy Pos/Paste Pos/AI Select; phải cuộn sidebar - mức cuộn chưa kiểm). `alert()` chặn luồng cho các lỗi/thiếu vùng chọn (`main.js:391, 400, 414, 425, 443, 447`). Nút "Copy Pos"/"Paste Pos"/"AI Select" không nói rõ chức năng; feather không có nhãn đơn vị ("px") và chỉ xuất hiện trên thanh tool options (`style.css:303`), cách xa panel Inpaint. Hint (`index.html:145`) chỉ nói cách chọn vùng, không nói bước tiếp theo.
- Fix: thống nhất 1 ngôn ngữ UI; thay `alert` bằng `showToast`; vô hiệu hoá (disabled + tooltip lý do) Copy Img/AI Select/Copy Pos khi chưa có vùng chọn thay vì alert; hint dạng 3 bước ("1 Select, 2 Copy Img -> AI, 3 Ctrl+V result, click outside / Enter to apply"); đưa Feather vào panel Inpaint; nhóm nút phụ (Copy/Paste Pos) vào menu "..." nếu cần gọn.

### 14. [LOW][DECISION][INFERRED] Đổi sang tool khác (kể cả Move) xoá vùng chọn
- Evidence: `src/main.js:261-264`. Photoshop giữ vùng chọn khi đổi tool, và cần giữ để dùng Move/Brush trong vùng. Ở đây chỉ Rect/Lasso giữ selection nên "chọn xong rồi dùng tool khác sửa trong vùng" không thể. Là chủ ý thiết kế hiện tại (vùng chọn chỉ phục vụ inpaint) -> cần bạn chốt.

### 15. [LOW][SAFE][VERIFIED/INFERRED] Hiệu năng: lặp getImageData, blur trên main thread, không có full-canvas copy mỗi mouse move
- Không có vấn đề ở mouse move: Rect chỉ gán `selectionRect` + `requestRender` (rAF gộp, `canvas-renderer.js:57-65`); Lasso thêm điểm khi dịch >= 2px (`inpaint.js:92`). Render lại toàn bộ composite mỗi frame là kiến trúc chung, không riêng inpaint.
- Commit (`inpaint.js:497-555`): đọc ROI 4 lần (`:509` before, `:522` new, `:911` original = trùng với `:509`, `:533` updated) + tạo canvas tạm; có thể tái dùng `beforeData` làm `originalData` (bớt 1 lần đọc/ghi ROI). Vòng lặp feather JS thuần: 2000x2000 ~70ms (đo trong Chromium) nên ổn.
- AI Select: `_gaussianBlur` float 2000x2000 ~486ms đồng bộ trên main thread (đo thật), marching squares ~49ms (`:705-740`); vùng chọn > 4MP sẽ đơ UI. Rect `_extractToPanel` dùng getImageData/putImageData thay vì `drawImage` (`:299-301`) - lệch nhỏ.
- `inpaintHistory` không giới hạn (xem #7); `window._inpaintRegionCopy` global (`:191`) và `localStorage` vùng chọn không dọn.
- Fix: truyền `beforeData` vào `_applyWithFeathering`; blur theo kênh `Uint8` hoặc `filter: blur()` của canvas / chạy trong Worker khi > 1MP; giới hạn history.

## Không phải lỗi (đã kiểm, để khỏi sửa nhầm)
- Mất đồng bộ undo của lần commit: `history.push({type:'inpaint',...})` trước khi ghi, redo khôi phục đúng ROI (`undo-redo.js:80-90`), không phát hiện lỗi pixel.
- Layer bị xoá/merge: `clearSelection` được gọi (`main.js:364-365, 373-376`); `commitPendingPlacement` có guard layer null (`inpaint.js:501-505`). Layer của dự án luôn có kích thước bằng tài liệu (`layer-manager.js:3`) nên không có lệch offset layer.
- `ObjectURL` ở AI Select đã revoke bằng `finally` (`inpaint.js:639-641`); không thấy rò canvas/ImageData đáng kể (canvas tạm đều là biến cục bộ).
- Phép tính vị trí lúc zoom/pan đúng khi cache rect hợp lệ (xem #1 cho trường hợp cache sai).
- Ảnh trong test `tests/inpaint-placement.test.js` chỉ phủ di chuyển/resize/commit rect; **không có test** cho Lasso, feather, AI Select/contour, undo sau commit, hay hủy bằng phím. Các mục #4, #5, #7, #10 nên được thêm test khi sửa.

## Thứ tự đề xuất
1. SAFE làm ngay: #1, #5, #10, #4, #6, #7, #11, #12, #13 (+test).
2. DECISION cần bạn chọn: #2 (luồng Paste/Apply/Cancel + phím), #3 (đổi tool khi pending), #8 (layer ẩn/khoá alpha), #9 (khác tỉ lệ), #14 (giữ vùng chọn khi đổi tool).

## Câu hỏi còn mở
- AI Select chưa chạy được end-to-end vì model tải từ mạng; contour được kiểm bằng mask tổng hợp, kết quả thực với `@imgly` chưa xác nhận.
- Viewport nhỏ: panel Inpaint có cuộn được tới nút Clear/History không (thấy bị cắt ở 900px cao; chưa kiểm cuộn).
- Cổng 5199 ban đầu đã có một Vite khác (không phải của mình) rồi tự tắt; mình bật Vite riêng trên 5199, đã dừng (kiểm bằng `ss`, cổng trống).

Status: DONE_WITH_CONCERNS
