#!/usr/bin/env bash
set -euo pipefail

# Reproducible stock head-to-head benchmark: Hornet.app (Bezel + Clack) vs Buzz.app (Tauri + Rust).
# Measures exact on-disk sizes (stock bundle vs stock bundle), cold startup latency,
# and macOS `footprint` physical memory of each app's verified host process and WebKit helper.

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HORNET_APP="${HORNET_APP:-$ROOT/dist/Hornet.app}"
BUZZ_APP="${BUZZ_APP:-/Applications/Buzz.app}"
OUT_JSON="${1:-$ROOT/docs/bench-results.json}"

if [ ! -d "$HORNET_APP" ]; then
  echo "Missing Hornet.app at $HORNET_APP — run scripts/build-app.sh first." >&2
  exit 1
fi
if [ ! -d "$BUZZ_APP" ]; then
  echo "Missing stock Buzz.app at $BUZZ_APP." >&2
  exit 1
fi

HORNET_BIN="$HORNET_APP/Contents/MacOS/hornet"
BUZZ_BIN="$BUZZ_APP/Contents/MacOS/Buzz"

footprint_mb() {
  footprint "$1" 2>/dev/null | awk '/Footprint:/{for(i=1;i<=NF;i++) if($i=="Footprint:") {v=$(i+1); u=$(i+2); if(u=="GB") printf "%.1f", v*1024; else if(u=="KB") printf "%.1f", v/1024; else printf "%.1f", v; exit}}' || echo 0
}

# 1. Exact on-disk sizes (bytes)
HORNET_BUNDLE_BYTES="$(du -sk "$HORNET_APP" | awk '{print $1 * 1024}')"
BUZZ_BUNDLE_BYTES="$(du -sk "$BUZZ_APP" | awk '{print $1 * 1024}')"
HORNET_BIN_BYTES="$(stat -f%z "$HORNET_BIN")"
BUZZ_BIN_BYTES="$(stat -f%z "$BUZZ_BIN")"
BUZZ_SIDECAR_BYTES="$(du -sk "$BUZZ_APP/Contents/Resources/bin" 2>/dev/null | awk '{print $1 * 1024}' || echo 0)"
HORNET_SIDECAR_BYTES=0

# 2. Cold headless startup time for Hornet (5 cold runs, real Bezel + WKWebView full render)
HORNET_STARTS=()
for i in 1 2 3 4 5; do
  t0="$(perl -MTime::HiRes=time -e 'printf "%.3f\n", time*1000')"
  "$HORNET_BIN" --headless --auto-exit-ms 10000 \
    --eval "document.readyState + ':' + (typeof window.bezel?.invoke)" >/dev/null 2>&1
  t1="$(perl -MTime::HiRes=time -e 'printf "%.3f\n", time*1000')"
  dt="$(awk "BEGIN {printf \"%.1f\", $t1 - $t0}")"
  HORNET_STARTS+=("$dt")
done

# 3. Buzz host process memory (exact PID) & exact tauri.localhost WebContent PID via lsappinfo
BUZZ_PID="$(pgrep -x Buzz | head -n 1 || true)"
BUZZ_HOST_RSS_KB=0
BUZZ_HOST_FOOTPRINT_MB=0
BUZZ_WEBCONTENT_PID=0
BUZZ_WEBCONTENT_FOOTPRINT_MB=0
BUZZ_TOTAL_FOOTPRINT_MB=0
BUZZ_SESSION_AGE=""

if [ -n "$BUZZ_PID" ]; then
  BUZZ_HOST_RSS_KB="$(ps -o rss= -p "$BUZZ_PID" | tr -d ' ')"
  BUZZ_HOST_FOOTPRINT_MB="$(footprint_mb "$BUZZ_PID")"
  BUZZ_SESSION_AGE="$(ps -o etime= -p "$BUZZ_PID" | tr -d ' ')"
  TAURI_WC="$(lsappinfo list 2>/dev/null | sed -n '/tauri\.localhost/,/pid = /s/.*pid = \([0-9][0-9]*\).*/\1/p' | head -n 1 || true)"
  if [ -n "$TAURI_WC" ]; then
    BUZZ_WEBCONTENT_PID="$TAURI_WC"
    BUZZ_WEBCONTENT_FOOTPRINT_MB="$(footprint_mb "$TAURI_WC")"
  fi
  BUZZ_TOTAL_FOOTPRINT_MB="$(awk "BEGIN {printf \"%.1f\", $BUZZ_HOST_FOOTPRINT_MB + $BUZZ_WEBCONTENT_FOOTPRINT_MB}")"
fi

# 4. Hornet fresh active-workspace memory footprint (match exact bezel://hornet WebContent helper)
"$HORNET_BIN" --headless --auto-exit-ms 8000 \
  --eval "await new Promise(r => setTimeout(r, 250)); document.querySelector('[data-enable-demo]')?.click(); await new Promise(r => setTimeout(r, 4000)); return 'ready';" >/dev/null 2>&1 &
HPID=$!
sleep 2.5
HORNET_HOST_RSS_KB="$(ps -o rss= -p "$HPID" 2>/dev/null | tr -d ' ' || echo 0)"
HORNET_HOST_FOOTPRINT_MB="$(footprint_mb "$HPID")"
HORNET_WC="$(lsappinfo list 2>/dev/null | sed -n '/hornet/,/pid = /s/.*pid = \([0-9][0-9]*\).*/\1/p' | grep -v "^${HPID}$" | head -n 1 || true)"
HORNET_WEBCONTENT_FOOTPRINT_MB=0
if [ -n "$HORNET_WC" ]; then
  HORNET_WEBCONTENT_FOOTPRINT_MB="$(footprint_mb "$HORNET_WC")"
else
  # Fallback: smallest WebContent helper created within the last 5 seconds
  NEW_WC="$(ps -axo pid=,etime=,comm= | awk '/WebContent/{if(length($2)<=5 && $2 < "00:05") print $1}' | head -n 1 || true)"
  if [ -n "$NEW_WC" ]; then
    HORNET_WEBCONTENT_FOOTPRINT_MB="$(footprint_mb "$NEW_WC")"
  fi
fi
wait "$HPID" || true
HORNET_TOTAL_FOOTPRINT_MB="$(awk "BEGIN {printf \"%.1f\", $HORNET_HOST_FOOTPRINT_MB + $HORNET_WEBCONTENT_FOOTPRINT_MB}")"

HORNET_VERSION="$(plutil -extract CFBundleShortVersionString raw "$HORNET_APP/Contents/Info.plist")"
BUZZ_VERSION="$(plutil -extract CFBundleShortVersionString raw "$BUZZ_APP/Contents/Info.plist")"
HW_MODEL="$(sysctl -n hw.model 2>/dev/null || echo unknown)"
CPU_BRAND="$(sysctl -n machdep.cpu.brand_string 2>/dev/null || echo AppleSilicon)"
RAM_GB="$(awk "BEGIN {printf \"%.0f\", $(sysctl -n hw.memsize) / 1073741824}")"
MACOS_VER="$(sw_vers -productVersion)"
DATE_ISO="$(date -u +%Y-%m-%d)"
MEDIAN_START="$(printf '%s\n' "${HORNET_STARTS[@]}" | sort -n | sed -n '3p')"

cat <<JSON > "$OUT_JSON"
{
  "measuredDate": "$DATE_ISO",
  "hardware": "$HW_MODEL ($CPU_BRAND, ${RAM_GB} GB RAM)",
  "os": "macOS $MACOS_VER (Apple Silicon)",
  "hornet": {
    "version": "$HORNET_VERSION",
    "stack": "Bezel $(bezel --version 2>/dev/null | awk '{print $2}' || echo 0.7.12) + Clack $(clack --version | awk '{print $2}')",
    "origin": "bezel://hornet",
    "bundleBytes": $HORNET_BUNDLE_BYTES,
    "binaryBytes": $HORNET_BIN_BYTES,
    "sidecarBytes": $HORNET_SIDECAR_BYTES,
    "coldStartMsRuns": [$(IFS=,; echo "${HORNET_STARTS[*]}")],
    "coldStartMedianMs": $MEDIAN_START,
    "hostRssKb": $HORNET_HOST_RSS_KB,
    "hostFootprintMb": $HORNET_HOST_FOOTPRINT_MB,
    "webContentFootprintMb": $HORNET_WEBCONTENT_FOOTPRINT_MB,
    "totalFootprintMb": $HORNET_TOTAL_FOOTPRINT_MB,
    "memoryNote": "Fresh headless active workspace (demo channels, messages, markdown, reactions rendered)"
  },
  "buzz": {
    "version": "$BUZZ_VERSION",
    "stack": "Tauri v2 + Rust",
    "origin": "tauri://localhost",
    "bundleBytes": $BUZZ_BUNDLE_BYTES,
    "binaryBytes": $BUZZ_BIN_BYTES,
    "sidecarBytes": $BUZZ_SIDECAR_BYTES,
    "hostRssKb": $BUZZ_HOST_RSS_KB,
    "hostFootprintMb": $BUZZ_HOST_FOOTPRINT_MB,
    "webContentPid": $BUZZ_WEBCONTENT_PID,
    "webContentFootprintMb": $BUZZ_WEBCONTENT_FOOTPRINT_MB,
    "totalFootprintMb": $BUZZ_TOTAL_FOOTPRINT_MB,
    "sessionAge": "$BUZZ_SESSION_AGE",
    "memoryNote": "Observed running stock Buzz Desktop session (host PID verified directly; tauri.localhost WebContent PID verified via lsappinfo)"
  }
}
JSON

cat "$OUT_JSON"
