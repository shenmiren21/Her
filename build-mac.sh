#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
[[ "$(uname -s)" == Darwin ]] || { echo "Run on macOS with Xcode command line tools"; exit 1; }
export CGO_ENABLED=1
go test ./...
mkdir -p build/bin
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
app="$stage/HER.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
go build -trimpath -tags desktop,production -ldflags="-s -w" -o "$app/Contents/MacOS/HER" .
icons="$stage/HER.iconset"
mkdir "$icons"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" assets/app.png --out "$icons/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" assets/app.png --out "$icons/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$app/Contents/Resources/HER.icns"
rm -r "$icons"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIconFile</key><string>HER.icns</string>
<key>CFBundleName</key><string>HER</string>
<key>CFBundleExecutable</key><string>HER</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIdentifier</key><string>local.shenmiren21.her</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign - "$app"
ln -s /Applications "$stage/Applications"
hdiutil create -ov -format UDZO -volname HER -srcfolder "$stage" build/bin/HER.dmg
