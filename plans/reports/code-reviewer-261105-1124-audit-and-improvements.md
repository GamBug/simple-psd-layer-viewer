# Audit simple-psd-layer-viewer (2026-11-05)

Phạm vi: đọc toàn bộ src/*.js (trừ phần giữa inpaint.js, chỉ đọc đoạn history/AI/commit), index.html, vite.config.js, package.json, skim tests. Không sửa file nguồn. Không chạy lại test (đã biết 37/37 pass).

## 1. Chương trình làm gì (tóm tắt)
- Ứng dụng web vanilla JS + Vite, 2 "app" trong một trang: Simple PSD (editor layer) và Image Resize (resize-app.js, độc lập, chuyển bằng Ctrl+Alt+I).
- `layer-manager.js`: danh sách layer, mỗi layer là một `<canvas>` kích thước bằng cả tài liệu; `onChange` được gộp qua microtask.
- `canvas-renderer.js`: gộp (composite) mọi layer hiển thị lên `#main-canvas` mỗi frame (rAF), cộng overlay (selection, gradient, transform, cursor); zoom/pan bằng CSS transform.
- `psd-io.js`: đọc/ghi PSD bằng ag-psd, xuất PNG/JPEG/WebP, File System Access API (có fallback download), copy PNG vào clipboard.
- `draw-tools.js` (brush/eraser/smudge/gradient, alpha lock), `move-tool.js` (di chuyển/scale/xoay bằng cách "bake" pixel), `eyedropper.js`.
- `inpaint.js` (942 dòng): chọn vùng rect/lasso, copy/paste vùng, đặt ảnh inpaint dán vào, feathering, AI auto-select (imgly).
- `bg-remover.js`: xoá nền bằng @imgly/background-removal (WASM/ONNX).
- `history.js`: undo/redo bằng snapshot ImageData (ROI cho brush/inpaint, toàn layer cho move/gradient/bg-remove), giới hạn 80 mục / 500MB.
- `main.js` (1169 dòng): nối DOM, pointer events, doUndo/doRedo, panel layer, drag-drop, paste. `shortcuts.js`, `save-modal.js` là controller tách riêng.
- Kiến trúc: không framework, các class nhận dependency qua constructor; `main.js` là "god module" (khó test: doUndo/doRedo, dirty flag, panel layer không có test).

## 2. Các phát hiện (tối đa 12). SAFE = rủi ro thấp, test được, không đổi hành vi có chủ đích; RISKY = cần quyết định của người dùng

### #1 [SAFE] Dirty flag sai, thumbnail layer cũ sau khi vẽ (main.js)
- `isDirty` chỉ được bật qua `layerManager.onChange` (main.js:95-96), `markDirty()` ở move/inpaint (main.js:660, 565, 705). Các thao tác sửa pixel khác KHÔNG bật dirty và KHÔNG làm mới panel: brush/eraser/smudge `drawTools.onMouseUp()` (main.js:667), gradient (main.js:670-674), bg-remove (main.js:437-444 chỉ gọi `updateLayersPanel`), `doUndo`/`doRedo` (main.js:712-802). Hậu quả: vẽ xong rồi đóng tab không có cảnh báo `beforeunload`; sau Ctrl+Z khi đã lưu, file không được coi là đã đổi; thumbnail trong panel (main.js:1014-1024) cũ tới lần onChange kế tiếp.
- Ngược lại `createNewProjectFromImage` (main.js:173-189) gọi `resetProjectState()` → `markClean()` đồng bộ, nhưng `_notify` là microtask (layer-manager.js:245-253) chạy SAU đó và đặt `isDirty=true` lại: dự án mới từ ảnh bị coi là dirty. Đường drop PSD (main.js:866-873) tự chép lại các bước reset mà thiếu `markClean()` (khác `resetProjectState`, main.js:105-115).
- Fix: gọi `markDirty()` + `updateLayersPanel()` sau stroke/gradient/bg-remove/undo/redo; drop PSD dùng lại `resetProjectState()`; trong `createNewProjectFromImage` gọi `markClean()` sau khi microtask chạy (hoặc `queueMicrotask(markClean)`). File: main.js.

### #2 [SAFE] Không xử lý `pointercancel` (main.js)
- grep `pointercancel|lostpointercapture` trong src/ không có kết quả. Với pen/touch (code đã chủ đích hỗ trợ, main.js:319 "Touch / Pen"), khi trình duyệt huỷ pointer (palm rejection, gesture) thì `drawTools._isDrawing`, `moveTool._isDragging`, `isPanning`, `inpaint._isSelecting` kẹt ở true; stroke không được push vào history, tempCanvas full-size bị giữ.
- Fix: thêm listener `pointercancel` trên window gọi cùng nhánh finalize như `pointerup` (main.js:651-691). File: main.js.

### #3 [SAFE, cần xác minh thủ công] Đổi tên layer: Escape có thể vẫn lưu (main.js:1031-1051)
- `finishRename` gắn vào `blur` (main.js:1042); Escape chỉ gọi `updateLayersPanel()` (main.js:1045) làm input bị gỡ khỏi DOM. Trên Chrome, gỡ phần tử đang focus bắn `blur` → `finishRename` chạy với giá trị đã gõ → Escape không huỷ mà vẫn commit. Enter cũng chạy `finishRename` hai lần (Enter + blur). Chưa chạy thử trên trình duyệt thật nên đánh dấu "probable".
- Fix: cờ `done`/`cancelled` trong closure, bỏ qua blur nếu đã xử lý. File: main.js.

### #4 [SAFE] `duplicateLayer`/`mergeDown` làm mất thuộc tính (layer-manager.js)
- `duplicateLayer` tạo layer mới thiếu `alphaLock` (layer-manager.js:73-80) trong khi `addLayer` luôn có (layer-manager.js:29): bản copy của layer đang khoá alpha bị mở khoá. `mergeDown` cũng không đặt `alphaLock` (layer-manager.js:223-230) và gộp cả layer đang ẩn như thể hiển thị (layer-manager.js:211-218, `visible` không được kiểm).
- Fix: copy `alphaLock: Boolean(source.alphaLock)` ở duplicate; ở merge đặt `alphaLock:false` tường minh; thêm test vào tests/layer-manager.test.js (phần merge-hidden để sau, vì đổi hành vi). File: layer-manager.js (+ test).

### #5 [SAFE] Save modal: race preview + preview PSD (save-modal.js:124-170)
- Debounce chỉ huỷ timer chưa chạy; request đang bay (`await exportImageBlob`) không bị huỷ nên kết quả cũ có thể về sau kết quả mới và ghi đè ảnh/size/dimension sai (save-modal.js:143-164). Với tab PSD, `exportImageBlob` mã hoá cả PSD (ag-psd) mỗi lần đổi scale/scope chỉ để hiển thị size, rồi gán blob `image/vnd.adobe.photoshop` làm `src` của `<img>` (save-modal.js:157-158); trình duyệt không render được PSD (có thể hiện ảnh vỡ; chưa kiểm CSS có che không).
- Fix: thêm bộ đếm `previewSeq` (bỏ qua kết quả nếu seq đã đổi); với PSD, preview ảnh dùng `getExportCanvas`→PNG, size vẫn lấy từ blob PSD. File: save-modal.js (+ test mới cho controller).

### #6 [SAFE, khả năng cao là bug – cần repro] Move tool: xoay bị áp dụng lại ở lần kéo sau (move-tool.js)
- Sau khi thả chuột, `_activeTransformBox` giữ nguyên `rotation` (move-tool.js:247, 281-302 không reset). Lần kéo kế tiếp trong box: `box = {...init}` mang `rotation=θ` (move-tool.js:199) và `renderTransformedLayer` xoay thêm θ lần nữa quanh tâm (move-tool.js:263-269), đồng thời cắt nguồn theo hình chữ nhật chưa xoay (`init.x,y,w,h`, move-tool.js:272-276) nên góc ảnh đã xoay bị mất. Không có test cho nhánh `rot` (tests/move-tool.test.js chỉ hit-test handle). Chưa chạy trình duyệt.
- Perf kèm theo: `getLayerBounds` quét toàn bộ pixel bằng `getImageData` mỗi lần chọn layer/undo/redo/mouseDown (move-tool.js:27-59, gọi từ 101-107, 129-134, 154); `onMouseDown` lại `getImageData` toàn layer + sao chép tempCanvas (move-tool.js:178-185). Với PSD 8192² mỗi lần ~268MB + quét 67M pixel.
- Fix: sau `onMouseUp` có transform, đặt lại box = bounds mới với `rotation:0`; quét bằng `Uint32Array` view và thoát sớm theo hàng. File: move-tool.js (+ test).

### #7 [SAFE] Nạp @imgly eager + rò ObjectURL ở đường lỗi (bg-remover.js, inpaint.js)
- `import ... from '@imgly/background-removal'` tĩnh ở bg-remover.js:1 và inpaint.js:1, nên chunk `vendor-imgly-ai` (vite.config.js:15-17) nằm trong đường tải khởi động dù chỉ dùng khi bấm nút AI. Chuyển sang `await import()` trong hàm gọi.
- Rò URL: inpaint.js:613-625 `fgUrl` không revoke khi `onerror`/lỗi sau đó; bg-remover.js:46-51 không revoke nếu `drawImage` ném lỗi (chỉ revoke ở onerror và ở cuối). Dùng try/finally.
- Không thấy worker thủ công cần terminate trong code; vòng đời worker/WASM do thư viện quản lý (không đánh giá được). File: bg-remover.js, inpaint.js.

### #8 [SAFE] Gradient bỏ qua alpha lock; mỗi nét vẽ copy cả layer (draw-tools.js)
- Brush/eraser tôn trọng `alphaLock` (draw-tools.js:123, 133, 316) nhưng gradient `fillRect` toàn layer không dùng `source-atop` (draw-tools.js:429-430) → phá khoá alpha. Fix: set `globalCompositeOperation='source-atop'` khi `layer.alphaLock`.
- `onMouseDown` tạo `_tempCanvas` bằng bản sao toàn layer cho mỗi nét (draw-tools.js:49-53) chỉ để lấy ROI lúc thả; cấp phát/copy tới 268MB ở 8192². Có thể snapshot ROI lười theo vùng mới chạm. Chỉ nên làm khi có benchmark. File: draw-tools.js.

### #9 [RISKY] Ctrl+S ghi đè thẳng file ảnh gốc đã drop
- Thả ảnh (png/jpg) vào canvas lưu `currentFileHandle = droppedHandle` và `currentFileName = file.name` có đuôi (main.js:883-885). `doQuickSave` suy ra format từ đuôi tên (save-modal.js:220-222) và `saveToFileHandle` ghi đè file gốc bằng bản ảnh phẳng, mất layer, nén lại nếu JPEG, không hỏi xác nhận. So sánh đường "New" (main.js:160-161) đặt handle=null. Cần quyết định hành vi mong muốn (đề xuất: chỉ giữ handle khi là .psd; ảnh thì Save As).

### #10 [RISKY] Khoảng trống undo: thao tác cấu trúc layer không undo được
- Add/duplicate/delete/merge/reorder/rename/opacity/blend/visibility/alphaLock đi thẳng qua LayerManager, không push history (layer-manager.js toàn file; main.js:402-474). `mergeDown`/xoá layer mất dữ liệu vĩnh viễn. Hệ quả phụ: các mục history của layer đã bị xoá/gộp trở thành no-op nhưng vẫn bị pop và "nuốt" một lần Ctrl+Z (main.js:740-741, redoEntry=null ⇒ mất mục, main.js:766-768).
- Cần thiết kế loại entry mới (snapshot danh sách layer + canvas) và chốt phạm vi/bộ nhớ: quyết định sản phẩm.

### #11 [RISKY] PSD: độ trung thực và bộ nhớ
- Nhóm bị làm phẳng và bỏ qua `hidden`/`opacity` của group (psd-io.js:70-76): layer trong group ẩn sẽ hiện ra; mask/clipping không được xử lý (không thấy trong code; chưa kiểm ag-psd có áp mask vào `child.canvas` hay không). Xuất PSD mất `alphaLock`, group, text/effect (psd-io.js:176-186). 
- Mỗi layer là canvas cỡ tài liệu (psd-io.js:79-86); giới hạn chỉ theo kích thước 8192 (psd-io.js:62-64) chứ không theo số layer: 8192² × 4B = 268MB/layer, 20 layer ~5GB ⇒ tab có thể crash. `readPsd` mặc định còn tạo thêm canvas composite (psd-io.js:60); có thể bật `skipCompositeImageData`/`skipThumbnailData` khi đã có children. Đổi sang canvas theo bounding box là thay đổi kiến trúc lớn (đụng draw/move/history/inpaint).

### #12 [RISKY] Hiệu năng render/panel trên PSD lớn
- Mỗi frame composite lại mọi layer full-size (canvas-renderer.js:97-102), và con trỏ brush kích hoạt full render mỗi pointermove (main.js:616-618, vẽ cursor ngay trên canvas chính canvas-renderer.js:222-243). `updateLayersPanel` dựng lại toàn bộ DOM và vẽ lại tất cả thumbnail từ canvas full-size mỗi onChange, kể cả khi kéo slider opacity (main.js:140-147 → 95-103 → 947-1128). Hướng: overlay canvas riêng cho cursor/selection; cache thumbnail theo layer + chỉ cập nhật phần tử đổi; cache composite. Cần benchmark và dễ gây khác biệt hiển thị nên để người dùng quyết.

## 3. Ghi chú nhỏ (không nằm trong 12 mục)
- Phím tắt: không có Ctrl+J (duplicate), Ctrl+E (merge down), Ctrl+0/+/- (zoom), Escape (huỷ vùng chọn/inpaint đang đặt), phím mũi tên nudge. Tooltip nút zoom ghi "Ctrl+Scroll" (index.html:58,60) nhưng wheel zoom luôn bật không cần Ctrl (main.js:269-274), và chuột trái cuộn không còn cuộn canvas. Chỉ nên thêm sau khi chốt #1-#6 (cần sửa main.js).
- A11y: `role="option"` chứa nhiều `<button>` lồng (main.js:959 + 994-1125) là mẫu ARIA không hợp lệ; nút tool chỉ đổi class `active`, không có `aria-pressed` (main.js:350-352); thanh slider brush không có `aria-valuetext`. Toast đã có `aria-live` (index.html:291, tốt).
- Tên file: `openPsdFile` giữ đuôi `.psd` (main.js:211) còn "New" và Save As bỏ đuôi (main.js:160, save-modal.js:197); logic format ở `doQuickSave` phụ thuộc đuôi nên dễ nhầm.
- `vite.config.js:11` `sourcemap:true` cho bản build production (lộ source); chỉ ảnh hưởng nếu deploy công khai.
- Comment bg-remover.js:6-8 nói "offline-capable"; thư viện imgly mặc định tải model từ CDN lần đầu (không xác minh được cấu hình ở đây) – nên kiểm nếu quan tâm quyền riêng tư/offline.
- Test thiếu cho logic quan trọng: doUndo/doRedo, dirty flag (main.js chưa test được vì top-level DOM), canvas-renderer, save-modal, bg-remover, eyedropper, resize-app, xoay trong move-tool, importPsd với group.

## 4. Xếp hạng giá trị/công sức và phân chia file (5 mục SAFE đầu, file không giao nhau)

| Ưu tiên | Mục | File sở hữu | Công sức |
|---|---|---|---|
| 1 | #1 dirty/thumbnail + #2 pointercancel + #3 rename (gộp cùng một người vì cùng sửa main.js) | `src/main.js` | S-M |
| 2 | #6 move-tool xoay + quét bounds nhanh | `src/move-tool.js`, `tests/move-tool.test.js` | M |
| 3 | #5 save-modal race/preview PSD | `src/save-modal.js`, test mới `tests/save-modal.test.js` | S |
| 4 | #4 duplicate/merge giữ alphaLock | `src/layer-manager.js`, `tests/layer-manager.test.js` | S |
| 5 | #7 lazy-load imgly + try/finally revoke URL | `src/bg-remover.js`, `src/inpaint.js` | S |
| 6 | #8 gradient alpha lock | `src/draw-tools.js`, `tests/draw-tools.test.js` | S |

Chi tiết fix cho top 5 SAFE (đã nêu trong từng mục): 
1. main.js: `markDirty()` + `updateLayersPanel()` sau mouseUp của brush/eraser/smudge/gradient, bg-remove thành công, doUndo, doRedo; drop PSD gọi `resetProjectState()`; `createNewProjectFromImage` đảm bảo `isDirty=false` sau microtask; thêm handler `pointercancel` dùng chung nhánh finalize; cờ `cancelled` cho rename. Ngoài ra không đổi hành vi hiển thị.
2. move-tool.js: reset box (rotation 0, bounds mới) sau transform; quét alpha bằng `Uint32Array`; thêm test cho đường `rot` và translate hai lần liên tiếp (stub `getLayerBounds`).
3. save-modal.js: `this._previewSeq` tăng mỗi `updatePreview`, kiểm sau `await`; preview PSD dùng PNG composite.
4. layer-manager.js: `alphaLock` ở `duplicateLayer`/`mergeDown`; test.
5. bg-remover.js + inpaint.js: `const { removeBackground } = await import('@imgly/background-removal')` tại điểm dùng; `try/finally` revoke URL. Lưu ý inpaint.js được test (tests/inpaint-placement.test.js) – chạy lại `npm test` và `npm run build` để kiểm tra chunk.

Lưu ý phối hợp: #9-#12 cần quyết định của người dùng trước khi giao; #1 và phần phím tắt/a11y cùng chạm main.js nên phải do một implementer duy nhất.

## Câu hỏi chưa giải quyết
- #3 và #6 cần repro trên trình duyệt thật (chỉ suy ra từ code).
- Cách ag-psd xử lý mask/clipping và việc imgly lấy model từ đâu chưa kiểm chứng.
- Người dùng có muốn Ctrl+S trên ảnh đã drop ghi đè file gốc không (#9)?
