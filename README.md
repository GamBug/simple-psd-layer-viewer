# PSD Layer Editor

Mở file PSD, sửa theo từng lớp và xuất ảnh — ngay trong trình duyệt.
Resize ảnh là tiện ích phụ kèm theo ở tab Resize. Ứng dụng cũng được
đóng gói thành **ứng dụng Ubuntu** — nhấp đúp file `.psd` trong
Files là mở ngay, không cần gõ lệnh.

## Cài đặt trên Ubuntu

Cần: Node.js (để build), Python 3 (có sẵn trên Ubuntu), Chromium/Google
Chrome hoặc Firefox.

```bash
npm install        # lần đầu
npm run ubuntu:install
```

Lệnh cài đặt sẽ:

1. Build bản web (`npm run build`).
2. Cài launcher vào `~/.local/bin/simple-psd-layer-viewer`, bản build vào
   `~/.local/share/simple-psd-layer-viewer/dist`, icon + file `.desktop`
   vào thư mục applications của người dùng.
3. Đặt ứng dụng làm **chương trình mặc định mở file `.psd`**
   (`image/vnd.adobe.photoshop` và các alias của nó).

Sau đó chỉ cần nhấp đúp file `.psd`. Muốn mở từ menu Activities, tìm
**PSD Layer Editor**.

> Sau khi sửa code, chạy lại `npm run ubuntu:install` để cập nhật bản đã cài.

### Cách hoạt động

`packaging/launch.py` chạy một máy chủ HTTP nhỏ chỉ trên `127.0.0.1`
(cổng 18765–18784, chọn cổng trống đầu tiên) phục vụ bản build và gửi file
PSD được nhấp đúp tới app qua `/__open__/<token>` (token ngẫu nhiên, trỏ
bằng symlink trong `~/.cache/simple-psd-layer-viewer/open/`). App được mở
bằng `chromium --app=...` (cửa sổ app riêng, không thanh địa chỉ/tab);
không có Chromium thì dùng Firefox, rồi `xdg-open`. Máy chủ được tái sử
dụng giữa các lần mở và chỉ dừng khi gỡ cài đặt (`--stop`).

Kiểm tra thủ công:

```bash
simple-psd-layer-viewer --dry-run file.psd   # in URL sẽ mở, không bật trình duyệt
simple-psd-layer-viewer --stop               # dừng máy chủ cục bộ
curl http://127.0.0.1:18765/__health__
```

Gỡ cài đặt:

```bash
npm run ubuntu:uninstall
```

Script này gỡ launcher, bản build, icon, mục `.desktop`, dừng máy chủ cục
bộ và xoá các dòng mặc định của ứng dụng khỏi `mimeapps.list`.

## Chạy phát triển (không cần cài)

```bash
npm run dev     # Vite ở http://localhost:3000
```

## Build / test

```bash
npm run build
npm test
```

Biến môi trường hữu ích: `PSD_VIEWER_DIST` (đường dẫn thư mục build khác
mặc định), `BROWSER` (trình duyệt tuỳ chọn, hỗ trợ cả mẫu có `%s`),
`PSD_VIEWER_DEBUG` (bật log của máy chủ cục bộ).
