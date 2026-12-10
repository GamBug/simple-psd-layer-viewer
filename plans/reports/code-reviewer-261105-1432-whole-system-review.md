# Review toàn hệ thống: simple-psd-layer-viewer

Ngày: 2026-11-05. Phạm vi: `history.js`, `undo-redo.js`, `layer-manager.js`, `layer-mask.js`, `canvas-renderer.js`, `inpaint.js`, `selection-mask-ops.js`, `mask-controls.js`, `mask-view.js`, `layers-panel.js`, `move-tool.js`, `psd-io.js`, `draw-tools.js`, `main.js`, `shortcuts-help.js` (đọc thêm `shortcuts.js`, `canvas-pointer-router.js`, `file-intake.js`, `save-modal.js`, `eyedropper.js`, `pan-controller.js`). READ-ONLY: không sửa src, tests, index.html.

## Phương pháp và kết quả kiểm chứng

- `npx vitest run`: 33 file, 453 test pass. `npm run build` không chạy (hook `scout-block` chặn từ "build").
- Chromium headless (puppeteer-core), vite dev server cổng 5199, đã dừng và xác nhận cổng trống, không còn process chrome/vite. Script nằm ở `/tmp/wsr-qa/` (ngoài project).
- **Fuzz undo/redo** (`/tmp/wsr-qa/fuzz*.cjs`): 40 seed x ~100 thao tác (add, paint brush/eraser trên layer và mask, delete, duplicate, merge, reorder, opacity, visibility, alpha lock, blend, rename, add/remove(apply)/enable/link mask, move linked/unlinked) và 8 seed x 260 thao tác (vượt `maxSize` 80, có eviction). Sau mỗi thao tác băm toàn bộ layer + mask, rồi undo hết, redo hết, so khớp từng bước.
  - Kết quả: 0 lệch về alpha và pixel đặc, 0 lệch cấu trúc, `estimatedMemoryBytes` lệch 0 so với tổng `_bytes` ở cả 3 giai đoạn, eviction không để lại tham chiếu treo. Lõi `history.js` / `undo-redo.js` đúng. Nhận xét duy nhất: undo ảnh `ImageData` làm đổi RGB của pixel bán trong suốt (canvas lưu premultiplied); alpha giữ nguyên, không đáng sửa.
- Renderer, `getExportCanvas`, `_compositeRegion`, eyedropper dùng cùng đường `MaskCompositor` + `destination-in`; so điểm ảnh renderer và export với multiply 0.6 + mask 50% + screen: khớp tuyệt đối.
- Không có chức năng resize tài liệu/canvas trong app (chỉ có Image Resize độc lập, không đụng layer). Entry `resize-project` / `resize-layer` không có nơi nào tạo ra. Vì vậy lệch kích thước layer/mask sau resize không thể xảy ra hiện nay (xem F13).

Bảng findings (13, sắp theo mức độ):

| # | Mức | Kiểm chứng | Tóm tắt | Loại |
|---|-----|-----------|---------|------|
| F1 | high | browser | Ctrl+S sau "Save As PNG/JPEG/WebP" ghi PSD đè lên file ảnh | SAFE |
| F2 | high | code + browser (không dialog) | Mở/thả/Ctrl+N thay cả project không hỏi, xóa history | DECISION |
| F3 | high | code-only | Ctrl+S ghi đè PSD gốc bằng bản re-export mất cấu trúc | DECISION |
| F4 | med | browser | Pointerdown ngoài `#inpaint-flow` tự commit ảnh inpaint (nút Bỏ chọn, đóng bảng phím tắt) | SAFE (modal) / DECISION (nút) |
| F5 | med | browser | Enter trên nút "Hủy" của inpaint lại áp dụng ảnh | SAFE |
| F6 | med | browser | Merge Down trộn cả layer đang ẩn, làm nội dung ẩn hiện ra | SAFE |
| F7 | med | browser | Merge Down đổi hình ảnh khi layer dưới có blend khác normal | DECISION |
| F8 | med | browser | Undo xóa layer đích khi đang pending: Apply bỏ ảnh âm thầm, UI kẹt bước 3 | SAFE |
| F9 | med | browser | Open PSD qua picker: lỗi import bị nuốt, mở lại hộp thoại chọn file | SAFE |
| F10 | low | code-only | AI Select đọc `layer.canvas` thô, không qua mask/composite | DECISION |
| F11 | low | code-only | `_compositeRegion` cấp scratch canvas cỡ tài liệu mỗi lần refresh panel | SAFE |
| F12 | low | code-only | Chọn layer / đổi edit target đánh dấu tài liệu "dirty" | SAFE |
| F13 | low | code-only | Mã undo resize chết; cảnh báo trước khi thêm resize; a11y listbox lồng nút | SAFE |

---

## F1 (high, verified-in-browser, SAFE): Ctrl+S ghi PSD vào file PNG/JPEG/WebP đã Save As

- File: `src/save-modal.js:204` (`setFileHandle` cho mọi định dạng), `:205` (tên bị bỏ đuôi), `:229-230` (suy ra định dạng từ tên đã bỏ đuôi, mặc định `psd`).
- Kịch bản (tái hiện): mở ảnh, Save As, chọn tab PNG, xác nhận qua `showSaveFilePicker` (handle `test.png`). Sau đó Ctrl+S. Kết quả đo: lần ghi 1 `image/png`, bytes đầu `.PNG`; lần ghi 2 vào cùng handle `test.png` là `image/vnd.adobe.photoshop`, bytes đầu `8BPS`, kèm toast "Đã lưu đè file test.png thành công". File PNG của người dùng bị thay bằng PSD. Cùng lỗi cho JPEG/WebP. Ngược lại, Save As PSD đặt tên `cat.png` (file `cat.png.psd`) rồi Ctrl+S sẽ ghi PNG vào handle `.psd`.
- Sửa: lấy định dạng từ `currentFileHandle.name` (đuôi thật của handle) thay vì `getFileName()`, hoặc lưu `{handle, format}` cùng nhau; với định dạng khác PSD thì mở Save As thay vì ghi đè. Thêm test cho Save As PNG rồi quick-save.

## F2 (high, DECISION): thay cả project không hỏi, mất việc chưa lưu

- File: `src/file-intake.js:19-36` (`createNewProjectFromImage` gọi `layerManager.clearAll()` rồi `resetProjectState`), `:99-127` (thả PSD/ảnh lên `canvasArea`), `src/main.js:221-226` (Ctrl+N), `:249-278` (Open PSD). Không có `confirm`/kiểm `docState.isDirty()`; chỉ có `beforeunload`.
- Kịch bản: chỉnh sửa nhiều, kéo nhầm một ảnh vào vùng canvas: toàn bộ project bị thay, `history.clear()` nên không undo được. Trong lúc chạy các test Chromium, `newProject()` được gọi lên tài liệu đã dirty, không có dialog nào xuất hiện (dialog handler của harness không ghi nhận gì).
- Sửa: nếu `docState.isDirty()` thì hỏi xác nhận trước mọi đường thay project (Ctrl+N, Open, drop, picker). DECISION vì cần chọn UI (confirm gốc hay modal riêng) và có thể muốn kèm nút "Lưu trước".

## F3 (high, code-only, DECISION): Ctrl+S ghi đè PSD gốc bằng bản mất cấu trúc

- File: `src/psd-io.js:119-197` (import), `:12-33` (`psdBlendToCanvas` rơi về `source-over` với mọi blend không có trong bảng như linear dodge, vivid light, dissolve, darker color), `:146` (`if (!child.canvas) continue;` bỏ adjustment layer), `:137-144` (làm phẳng nhóm), cộng `src/save-modal.js:227-236` (`doQuickSave` ghi thẳng vào `fileHandle` gốc).
- Kịch bản: mở PSD có group, adjustment layer, blend "Linear Dodge", Ctrl+S: file gốc bị ghi đè bằng bản không còn group/adjustment/blend, không cảnh báo (ghi chú PSD trong hộp Save còn nói giữ nguyên layer). `doc comment` ở `importPsd` có nêu "Groups are flattened" nhưng người dùng không thấy.
- Sửa đề xuất: khi import gặp nội dung bị bỏ/làm phẳng (group, layer không có canvas, blend lạ), lưu cờ `lossyImport` và cho Ctrl+S mở Save As (hoặc cảnh báo một lần "ghi đè sẽ mất…"). Cần quyết định chính sách.

## F4 (med, verified-in-browser, SAFE phần modal / DECISION phần nút): commit ảnh inpaint ngoài ý muốn

- File: `src/canvas-pointer-router.js:231-235`. Mọi `pointerdown` ngoài `#inpaint-flow`/canvas đều `commitPlacement()`, kể cả với chuột phải/giữa và Space+kéo ở vùng xám quanh canvas (không kiểm `e.button`).
- Tái hiện 1: có ảnh pending, bấm "✕ Bỏ chọn" (`index.html:198`, title "Bỏ vùng chọn (Esc)"): tạo ngay layer "Inpaint 1" với ảnh trắng (canvas (150,150) = 235,248,255). Trong khi Ctrl+D và Esc cùng tình huống đều hủy ảnh (canvas (150,150) = 0,0,0). Ba đường "bỏ" cho ba kết quả khác nhau.
- Tái hiện 2: có ảnh pending, bấm `?` mở bảng phím tắt, bấm ✕ đóng: `hasPendingPlacement` chuyển true -> false và layer "Inpaint 1" được tạo (pointerdown trong dialog bị tính là "click ra ngoài"). Esc đóng dialog thì không commit.
- Sửa: bỏ qua khi `target.closest('.modal-overlay')`; bỏ qua khi `e.button !== 0`; và quyết định `#btn-clear-inpaint` hủy preview (như Esc) thay vì commit (thêm vào danh sách loại trừ và gọi `cancelPendingPlacement` trước `clearSelection`, hoặc cho nút nằm trong `#inpaint-flow`).

## F5 (med, verified-in-browser, SAFE): Enter trên nút "Hủy" lại áp dụng

- File: `src/shortcuts.js:137-140`: Enter gọi `confirmPlacement()` bất kể phần tử đang focus, rồi `preventDefault()`, nên hành động mặc định của nút bị chặn.
- Tái hiện: có ảnh pending, Tab/focus tới `#btn-cancel-inpaint`, nhấn Enter. Kết quả: layer "Inpaint 1" được tạo (ảnh được áp dụng), `pending=false`. Người dùng bàn phím và trình đọc màn hình muốn hủy lại áp dụng (hồi quy a11y; Space vẫn đúng vì không bị chặn).
- Sửa: chỉ xử lý Enter toàn cục khi `e.target` không phải `BUTTON`, `A`, `SUMMARY`, hoặc phần tử có `role="button"`; Escape trên nút vẫn hợp lý nên giữ.

## F6 (med, verified-in-browser, SAFE): Merge Down trộn cả layer đang ẩn

- File: `src/layer-manager.js:285-333` (không kiểm `visible`; kết quả `visible: true` ở `:319`).
- Tái hiện: nền đen, layer "Top" đỏ bị ẩn (canvas (150,150) = 0,0,0). Chọn Top, Merge Down. Canvas tại điểm đó thành 255,0,0: nội dung đang ẩn hiện ra và bị gộp vĩnh viễn. Undo khôi phục đúng.
- Sửa: chỉ vẽ layer visible vào canvas gộp; `visible` của kết quả = `upper.visible || lower.visible`; nếu cả hai ẩn thì giữ ẩn. (Photoshop không gộp nội dung đang ẩn.)

## F7 (med, verified-in-browser, DECISION): Merge Down đổi diện mạo khi layer dưới có blend khác normal

- File: `src/layer-manager.js:302-310` (vẽ layer dưới trên nền trong suốt, kết quả `blendMode: 'source-over'` ở `:320`).
- Tái hiện: nền cam, "Mid" multiply 0.6 có mask 50%, "Top" screen. Merge Top vào Mid. Điểm (80,50): trước 207,173,44 -> sau 206,187,48; điểm (150,60): 186,171,37 -> 187,200,71; điểm (30,30): 160,95,44 -> 162,124,67. Multiply của layer dưới bị mất vì nó được nướng vào canvas trong suốt, không có nền bên dưới để nhân.
- Lựa chọn (DECISION): (a) kết quả giữ `blendMode` và `opacity` của layer dưới, chỉ nướng layer trên với blend của nó; (b) cảnh báo/vô hiệu khi layer dưới không phải normal. Cả hai đều cần quyết định hành vi mong muốn. Test hiện tại chỉ có hai layer nên không bắt được.

## F8 (med, verified-in-browser, SAFE): Undo xóa layer đích khi đang pending làm UI kẹt và mất ảnh âm thầm

- File: `src/inpaint.js:1026-1029` (nhánh `!layer` hủy pending rồi `return false`), `src/canvas-pointer-router.js:63-69` (`commitPlacement` thoát sớm không gọi `updateInpaintPanel`, không toast).
- Tái hiện: thêm layer "T", chọn vùng, dán ảnh (pending), Ctrl+Z hai lần (xóa layer T). Panel vẫn hiện Apply/Cancel (bước 3, nút Dán ẩn). Bấm Apply: `pending=false`, preview biến mất, không toast, panel vẫn hiện Apply/Cancel và bước 3 cho tới khi một hành động khác làm refresh (bấm phím công cụ mới trả về bước 1). Ảnh người dùng vừa dán bị bỏ không báo.
- Sửa: trong `commitPlacement`, khi `commitPendingPlacement()` trả false mà không còn pending thì gọi `updateInpaintPanel()` và toast "Layer đích đã bị xóa, ảnh dán đã hủy"; tốt hơn nữa, hủy pending (và cập nhật panel) ngay trong `finish()` của undo khi `getLayer(pending.layerId)` null.

## F9 (med, verified-in-browser, SAFE): lỗi import PSD qua picker bị nuốt

- File: `src/main.js:229-257`: `importPsd` nằm trong `try` cùng `showOpenFilePicker`; mọi lỗi không phải `AbortError` chỉ `console.warn` rồi `fileInput.click()`.
- Tái hiện: stub `showOpenFilePicker` trả file rác `bad.psd`, Ctrl+O: không có toast/alert nào, hộp chọn file `#file-input` được mở lại (1 lần click). PSD vượt 8192px hoặc vượt ngân sách bộ nhớ (`assertImportMemoryBudget`) cũng đi đường này nên người dùng không biết lý do. Nếu lỗi xảy ra sau `clearAll()` (lỗi cấp phát giữa chừng) project cũ đã bị xóa.
- Sửa: chỉ bọc `showOpenFilePicker`/`getFile` trong try fallback; bọc `importPsd` riêng với `showToast`/alert như nhánh `fileInput` (`main.js:273-275`) và drop (`file-intake.js:115-118`).

## F10 (low, code-only, DECISION): AI Select đọc layer thô

- File: `src/inpaint.js:1347` (`cropCtx.drawImage(layer.canvas, …)`). Panel, copy và commit đã chuyển sang composite có mask (`_paintPanel`), nhưng AI Select vẫn phân đoạn pixel của layer đang chọn, bỏ qua mask và các layer khác. Trên layer Inpaint (patch + mask) hoặc layer đã có mask, đường viền AI không khớp thứ người dùng nhìn thấy. `_isAiRunStale` (`:1301-1308`) chỉ kiểm selection/layer/pending, không phát hiện pixel đã đổi trong lúc chạy AI (vô hại nhưng kết quả cũ).
- Sửa: dùng `_compositeRegion(x, y, w, h)` làm nguồn; hoặc chốt hành vi "chỉ layer đang chọn" và nói rõ trong UI. DECISION vì đổi nguồn ảnh của model.

## F11 (low, code-only, SAFE): scratch canvas cỡ tài liệu mỗi lần refresh panel

- File: `src/inpaint.js:784` (`new MaskCompositor()` trong `_compositeRegion`), cũng `src/psd-io.js:422` (copy layer). Mỗi `resolve()` của layer có mask tạo canvas cỡ tài liệu rồi bỏ; `_paintPanel` chạy ở mỗi undo/redo/kết thúc nét vẽ khi có vùng chọn (`main.js:644-651` -> `refreshPanel`). Tài liệu 4000x3000 có vài layer mask thì mỗi lần cấp 48 MB mỗi layer, chờ GC. Không rò rỉ nhưng gây đỉnh bộ nhớ.
- Sửa: cho `InpaintManager` giữ một `MaskCompositor` dùng lại (hoặc dùng chung với renderer), hoặc chỉ tạo scratch cỡ vùng w*h.

## F12 (low, code-only, SAFE): thao tác chỉ chọn cũng làm tài liệu dirty

- File: `src/layer-manager.js:230-235` (`selectLayer` -> `_notify`), `:353-358` (`setEditTarget`), `:361-367` (`toggleMaskView`) và `src/main.js:118-120` (`onChange` luôn `markDirty()`). Mở file rồi chỉ bấm chọn layer là `beforeunload` hỏi "có thay đổi chưa lưu".
- Sửa: tách thông báo UI khỏi cờ dirty; chỉ `markDirty` khi thao tác ghi history hoặc `markPixelsChanged`.

## F13 (low, code-only, SAFE): ghi chú nợ kỹ thuật

- `src/undo-redo.js:8-11,41-69` và `src/history.js:27-31` còn xử lý `resize-project`/`resize-layer` nhưng không có producer. Nếu sau này thêm resize tài liệu thì `restoreResizeSnapshot` chỉ khôi phục mask khi `snap.maskCanvas && layer.mask` và không có mã nào đổi kích thước mask, nên mask sẽ lệch kích thước với layer (renderer vẽ mask bằng `drawImage(mask.canvas, 0, 0)`). Hoặc xóa mã chết, hoặc ghi điều kiện này vào kế hoạch resize.
- `src/layers-panel.js:135-137` + `index.html:152`: `role="listbox"`/`role="option"` chứa các `<button>` tương tác bên trong; trình đọc màn hình không thao tác được các nút lồng trong `option`. Nên dùng `role="list"`/`listitem` hoặc chuyển nút ra ngoài.
- `src/inpaint.js:624-629`: `localStorage.setItem` và `navigator.clipboard.writeText` chung một `try`; localStorage đầy/bị cấm sẽ bỏ qua việc ghi clipboard (vẫn trả `true`).

---

## Đã kiểm tra, không có lỗi

- History: bất biến loại entry, `isEntryApplicable`, redo bị xóa khi có hành động mới (mọi nơi ghi history đều qua `push`), gom opacity (`setLayerOpacity` chỉ gộp khi entry còn là đỉnh stack), eviction không treo tham chiếu, ghi sổ bộ nhớ khớp (fuzz ở trên).
- Mask: premultiplied/`destination-in`, thứ tự opacity + blend, apply mask, duplicate (`cloneMask` độc lập), export PNG/JPEG/WebP/PSD và copy layer dùng đúng mask; round-trip hình học PSD đã có test.
- localStorage trong `main.js` có try/catch; không phát hiện listener nhân đôi (mọi `addEventListener` toàn cục chạy một lần); không thấy promise rejection không bắt trong luồng chính.
- Phím tắt `?` và Escape: `?` bị chặn đúng trong ô nhập văn bản và khi có modal; Escape trong capture phase đóng bảng trước `shortcuts.js`. Xung đột duy nhất là F4/F5.
- Điểm khác biệt commit destructive và non-destructive với patch bán trong suốt đã được ghi trong `fullstack-developer-261105-1402-inpaint-followups.md`, không báo lại.

Status: DONE_WITH_CONCERNS
Summary: Lõi history/undo/mask/composite vững (fuzz 48 seed, accounting lệch 0), nhưng phát hiện 3 lỗi mức high ở tầng lưu/mở file (F1 đã tái hiện: Ctrl+S ghi PSD đè file PNG) và 6 lỗi med ở luồng Inpaint/Merge/Open đã tái hiện trong Chromium.
Concerns/Blockers: `npm run build` chưa chạy được do hook chặn từ "build" nên inline module `shortcuts-help` trong `index.html` vẫn chưa kiểm bằng bản build; F2/F3/F7/F10 cần quyết định sản phẩm trước khi sửa.
