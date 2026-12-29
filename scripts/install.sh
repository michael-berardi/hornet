#!/usr/bin/env bash
set -euo pipefail

REPO="${HORNET_REPO:-michael-berardi/hornet}"
ARCH="$(uname -m)"
OS="$(uname -s)"

if [ "$OS" != "Darwin" ]; then
  echo "Hornet prebuilt installers target macOS (Apple Silicon). Build from source with Bezel + Clack on Linux." >&2
  exit 1
fi

if [ "$ARCH" != "arm64" ]; then
  echo "Prebuilt Hornet packages target macOS (Apple Silicon / arm64). On Apple Intel, build from source with Bezel + Clack." >&2
  exit 1
fi

VERSION="${HORNET_VERSION:-}"
if [ -z "$VERSION" ]; then
  VERSION="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"v\([^"]*\)".*/\1/p' | head -n 1)"
fi
if [ -z "$VERSION" ]; then
  echo "Could not resolve latest Hornet release version from GitHub." >&2
  exit 1
fi

ASSET="Hornet-${VERSION}-macos-arm64.tar.gz"
BASE="https://github.com/$REPO/releases/download/v${VERSION}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Downloading Hornet v${VERSION} for macOS (Apple Silicon)..."
curl -fsSL "$BASE/$ASSET" -o "$TMP/$ASSET"
curl -fsSL "$BASE/SHA256SUMS" -o "$TMP/SHA256SUMS"

EXPECTED="$(grep " $ASSET\$" "$TMP/SHA256SUMS" | awk '{print $1}')"
ACTUAL="$(shasum -a 256 "$TMP/$ASSET" | awk '{print $1}')"
if [ -z "$EXPECTED" ] || [ "$EXPECTED" != "$ACTUAL" ]; then
  echo "SHA-256 verification failed for $ASSET (expected $EXPECTED, got $ACTUAL)" >&2
  exit 1
fi
echo "SHA-256 verified: $ACTUAL"

tar -xzf "$TMP/$ASSET" -C "$TMP"
EXPECTED_REQ='=anchor apple generic and identifier "com.paretocybernetics.hornet" and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = "T63VT9UAY2"'
codesign --verify --deep --strict -R "$EXPECTED_REQ" "$TMP/Hornet.app"
echo "Apple Developer ID signature verified."

INSTALL_DIR="${HORNET_INSTALL_DIR:-/Applications}"
BACKUP_DIR="$HOME/Library/Application Support/Hornet/rollback"
mkdir -p "$BACKUP_DIR"

if [ -d "$INSTALL_DIR/Hornet.app" ]; then
  rm -rf "$BACKUP_DIR/Hornet.app.previous"
  cp -R "$INSTALL_DIR/Hornet.app" "$BACKUP_DIR/Hornet.app.previous"
fi

rm -rf "$INSTALL_DIR/Hornet.app.new"
cp -R "$TMP/Hornet.app" "$INSTALL_DIR/Hornet.app.new"
rm -rf "$INSTALL_DIR/Hornet.app"
mv "$INSTALL_DIR/Hornet.app.new" "$INSTALL_DIR/Hornet.app"
echo "Installed Hornet v${VERSION} to $INSTALL_DIR/Hornet.app"
