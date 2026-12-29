#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${OUT_DIR:-$ROOT/dist}"
APP_OUT="$OUT_DIR/Hornet.app"
SIGN_IDENTITY="${HORNET_SIGN_IDENTITY:-}"

echo "==> Building Hornet web UI..."
(cd "$ROOT/web" && npm run build)

echo "==> Bundling Hornet.app via Bezel + Clack..."
mkdir -p "$OUT_DIR"
rm -rf "$APP_OUT"
bezel bundle --release -o "$APP_OUT" "$ROOT"

if [ -n "$SIGN_IDENTITY" ] && [ "${HORNET_SKIP_SIGN:-0}" != "1" ]; then
  echo "==> Signing Hornet.app with configured signing identity..."
  codesign --force --options runtime --timestamp \
    --entitlements "$ROOT/Entitlements.plist" \
    --sign "$SIGN_IDENTITY" \
    "$APP_OUT"
  codesign --verify --deep --strict --verbose=2 "$APP_OUT"
else
  echo "==> Ad-hoc signing Hornet.app..."
  codesign --force --deep --sign - "$APP_OUT"
fi

echo "==> Bundle size:"
du -sh "$APP_OUT" "$APP_OUT/Contents/MacOS/hornet"
