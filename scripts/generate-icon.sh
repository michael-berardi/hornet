#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="$ROOT/assets"
mkdir -p "$OUT_DIR"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cat <<'SVG' > "$TMP/hornet.svg"
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#1A1815"/>
      <stop offset="55%" stop-color="#11100E"/>
      <stop offset="100%" stop-color="#090807"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="38%" r="54%">
      <stop offset="0%" stop-color="#F59E0B" stop-opacity="0.26"/>
      <stop offset="100%" stop-color="#F59E0B" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="amber" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FDE047"/>
      <stop offset="48%" stop-color="#F59E0B"/>
      <stop offset="100%" stop-color="#D97706"/>
    </linearGradient>
    <linearGradient id="wing" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FEF3C7" stop-opacity="0.96"/>
      <stop offset="100%" stop-color="#F59E0B" stop-opacity="0.72"/>
    </linearGradient>
    <linearGradient id="rim" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FBBF24" stop-opacity="0.45"/>
      <stop offset="100%" stop-color="#78350F" stop-opacity="0.25"/>
    </linearGradient>
  </defs>

  <!-- macOS squircle background -->
  <rect x="64" y="64" width="896" height="896" rx="205" ry="205" fill="url(#bg)"/>
  <rect x="64" y="64" width="896" height="896" rx="205" ry="205" fill="url(#glow)"/>
  <rect x="74" y="74" width="876" height="876" rx="196" ry="196" fill="none" stroke="url(#rim)" stroke-width="6"/>

  <!-- Subtle hex cell frame -->
  <polygon points="512,162 798,327 798,657 512,822 226,657 226,327"
           fill="none" stroke="#F59E0B" stroke-opacity="0.16" stroke-width="8" stroke-linejoin="round"/>

  <!-- Geometric swept wings -->
  <path d="M472,412 L212,262 L258,412 L438,484 Z" fill="url(#wing)"/>
  <path d="M552,412 L812,262 L766,412 L586,484 Z" fill="url(#wing)"/>
  <path d="M452,492 L268,452 L322,542 L448,554 Z" fill="url(#amber)" opacity="0.78"/>
  <path d="M572,492 L756,452 L702,542 L576,554 Z" fill="url(#amber)" opacity="0.78"/>

  <!-- Antennae -->
  <path d="M472,302 L416,214 L380,206" fill="none" stroke="#FBBF24" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M552,302 L608,214 L644,206" fill="none" stroke="#FBBF24" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>

  <!-- Head -->
  <polygon points="512,266 574,324 548,392 476,392 450,324" fill="url(#amber)"/>
  <polygon points="468,326 498,342 486,364 462,348" fill="#11100E"/>
  <polygon points="556,326 526,342 538,364 562,348" fill="#11100E"/>

  <!-- Thorax -->
  <polygon points="466,408 558,408 584,484 546,536 478,536 440,484" fill="url(#amber)"/>

  <!-- Striped tapered abdomen & stinger -->
  <polygon points="452,554 572,554 590,608 434,608" fill="url(#amber)"/>
  <polygon points="444,634 580,634 564,686 460,686" fill="url(#amber)"/>
  <polygon points="470,712 554,712 532,762 492,762" fill="url(#amber)"/>
  <polygon points="494,780 530,780 512,848" fill="#FDE047"/>
</svg>
SVG

# Render SVG -> 1024x1024 PNG using macOS qlmanage or rsvg-convert or sips+WebKit
if command -v rsvg-convert >/dev/null 2>&1; then
  rsvg-convert -w 1024 -h 1024 "$TMP/hornet.svg" -o "$OUT_DIR/icon.png"
else
  # Render via native WebKit/CoreGraphics in a tiny Swift one-liner (always available on macOS)
  swift - "$TMP/hornet.svg" "$OUT_DIR/icon.png" <<'SWIFT'
import AppKit
import WebKit

let args = CommandLine.arguments
let svgPath = args[1]
let pngPath = args[2]
let svg = try String(contentsOfFile: svgPath, encoding: .utf8)
let html = "<!doctype html><html><body style='margin:0;padding:0;background:transparent;overflow:hidden'>\(svg)</body></html>"

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

class Renderer: NSObject, WKNavigationDelegate {
    let webView: WKWebView
    let outPath: String
    init(outPath: String) {
        self.outPath = outPath
        let cfg = WKWebViewConfiguration()
        self.webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1024, height: 1024), configuration: cfg)
        self.webView.setValue(false, forKey: "drawsBackground")
        super.init()
        self.webView.navigationDelegate = self
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let snapCfg = WKSnapshotConfiguration()
        snapCfg.rect = NSRect(x: 0, y: 0, width: 1024, height: 1024)
        snapCfg.snapshotWidth = 1024
        webView.takeSnapshot(with: snapCfg) { img, err in
            guard let img = img, let tiff = img.tiffRepresentation,
                  let rep = NSBitmapImageRep(data: tiff),
                  let png = rep.representation(using: .png, properties: [:]) else {
                fputs("icon snapshot failed: \(String(describing: err))\n", stderr)
                exit(1)
            }
            try! png.write(to: URL(fileURLWithPath: self.outPath))
            exit(0)
        }
    }
}

let r = Renderer(outPath: pngPath)
r.webView.loadHTMLString(html, baseURL: nil)
RunLoop.main.run(until: Date(timeIntervalSinceNow: 15))
exit(1)
SWIFT
fi

ICONSET="$TMP/Hornet.iconset"
mkdir -p "$ICONSET"
for sz in 16 32 128 256 512; do
  sips -z $sz $sz "$OUT_DIR/icon.png" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null
  sz2=$((sz * 2))
  sips -z $sz2 $sz2 "$OUT_DIR/icon.png" --out "$ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$OUT_DIR/icon.icns"
ls -lh "$OUT_DIR/icon.png" "$OUT_DIR/icon.icns"
