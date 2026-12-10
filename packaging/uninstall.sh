#!/usr/bin/env bash
# Remove the per-user installation made by packaging/install.sh.
set -euo pipefail

APP_ID="simple-psd-layer-viewer"
BIN="$HOME/.local/bin/$APP_ID"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/$APP_ID"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ICON="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/scalable/apps/$APP_ID.svg"
MIMEAPPS="${XDG_CONFIG_HOME:-$HOME/.config}/mimeapps.list"

if [[ -x "$BIN" ]]; then
  "$BIN" --stop || true
else
  # Installed binary already gone: stop via the repo copy if a server.json exists.
  ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  "$ROOT/packaging/launch.py" --stop >/dev/null 2>&1 || true
fi

rm -f "$BIN" "$APP_DIR/$APP_ID.desktop" "$ICON"
rm -rf "$DATA_DIR" "${XDG_CACHE_HOME:-$HOME/.cache}/$APP_ID"

if [[ -f "$MIMEAPPS" ]]; then
  sed -i "/$APP_ID\.desktop/d" "$MIMEAPPS"
fi

update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
gtk-update-icon-cache -f -t "${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor" >/dev/null 2>&1 || true

echo "Đã gỡ $APP_ID. Lưu ý: cấu hình mặc định cũ trong mimeapps.list đã được xoá;"
echo "nếu muốn, chọn lại ứng dụng mặc định cho .psd trong Files (chuột phải file .psd → Open With)."
