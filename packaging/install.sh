#!/usr/bin/env bash
# Install Simple PSD Layer Viewer as a per-user Ubuntu app:
#   ~/.local/bin/simple-psd-layer-viewer            (launcher)
#   ~/.local/share/simple-psd-layer-viewer/dist     (built web app)
#   ~/.local/share/applications/*.desktop           (menu + file associations)
#   ~/.local/share/icons/.../simple-psd-layer-viewer.svg
# then register it as the default handler for .psd files.
# Usage: packaging/install.sh [--no-build]
set -euo pipefail

APP_ID="simple-psd-layer-viewer"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN_DIR="$HOME/.local/bin"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/$APP_ID"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ICON_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/scalable/apps"
EXEC_PATH="$BIN_DIR/$APP_ID"

if [[ "${1:-}" != "--no-build" ]]; then
  echo "==> Building web app (npm run build)..."
  (cd "$ROOT" && npm run build)
fi
test -f "$ROOT/dist/index.html" || { echo "Thiếu $ROOT/dist — hãy chạy npm run build trước." >&2; exit 1; }

echo "==> Dừng máy chủ cục bộ cũ (nếu có) để dùng bản mới..."
"$ROOT/packaging/launch.py" --stop >/dev/null 2>&1 || true
# The repo copy of the launcher stops the server via server.json; if that
# server was started from repo dist it is now down. Installed launcher is
# refreshed below.

echo "==> Installing launcher, web build, icon, .desktop..."
install -d "$BIN_DIR" "$DATA_DIR/dist" "$APP_DIR" "$ICON_DIR"
install -m 0755 "$ROOT/packaging/launch.py" "$EXEC_PATH"
cp -r "$ROOT/dist/." "$DATA_DIR/dist/"
install -m 0644 "$ROOT/packaging/icon.svg" "$ICON_DIR/$APP_ID.svg"
sed "s|__EXEC__|$EXEC_PATH|g" "$ROOT/packaging/simple-psd-layer-viewer.desktop" \
  > "$APP_DIR/$APP_ID.desktop"

update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
gtk-update-icon-cache -f -t "${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor" >/dev/null 2>&1 || true

echo "==> Đặt làm mặc định mở file .psd..."
for mime in image/vnd.adobe.photoshop image/x-photoshop image/psd \
            application/x-photoshop application/photoshop; do
  xdg-mime default "$APP_ID.desktop" "$mime" || true
done

echo
echo "Đã cài xong. Kiểm tra:"
echo "  Ứng dụng mặc định cho .psd: $(xdg-mime query default image/vnd.adobe.photoshop || echo '(chưa đặt)')"
echo "  Nhấp đúp vào bất kỳ file .psd nào trong Files, hoặc mở 'Image Workbench (PSD)' từ Activities."
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "  Lưu ý: $BIN_DIR chưa có trong PATH (thường Ubuntu đã tự thêm khi đăng nhập lại)." ;;
esac
