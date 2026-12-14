#!/bin/bash
set -euo pipefail

probe_sources="$(cd "$(dirname "$0")" && pwd)"
native_sources="$probe_sources/../../mobile/modules/outline-native/ios"
probe_temp="$(mktemp -d "${TMPDIR:-/tmp}/outline-ios-probe.XXXXXX")"
probe_bundle="org.example.outlinelisten.probe.mac.${probe_temp##*.}"
probe_app="$probe_temp/OutlineProbe.app"

cleanup() {
  defaults delete "$probe_bundle" >/dev/null 2>&1 || true
  rm -rf "$probe_temp"
}
trap cleanup EXIT

mkdir -p "$probe_app/Contents/MacOS" "$probe_temp/data"
cat > "$probe_app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>$probe_bundle</string>
  <key>CFBundleExecutable</key><string>OutlineProbe</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleName</key><string>OutlineProbe</string>
  <key>CFBundleShortVersionString</key><string>0.1</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
  <key>LSMinimumSystemVersion</key><string>13.3</string>
  <key>UILaunchScreen</key><dict/>
</dict>
</plist>
EOF

# Compile the production Swift services and keep this probe independent of React Native.
{
  printf 'import Foundation\n'
  sed -n '/^struct OutlineClip:/,$p' "$native_sources/OutlineNativeModule.swift" |
    sed 's/OutlineClip: Record/OutlineClip/;s/@Field //'
} > "$probe_temp/ProbeTypes.swift"

probe_sdk="$(xcrun --sdk macosx --show-sdk-path)"
probe_sdk_support="$probe_sdk/System/iOSSupport"
xcrun --sdk macosx swiftc \
  -target "$(uname -m)-apple-ios16.4-macabi" -sdk "$probe_sdk" \
  -F "$probe_sdk_support/System/Library/Frameworks" \
  -I "$probe_sdk_support/usr/include" -L "$probe_sdk_support/usr/lib" \
  "$probe_temp/ProbeTypes.swift" "$probe_sources/Probe.swift" \
  "$native_sources/OutlineSpeech.swift" "$native_sources/OutlineDocuments.swift" "$native_sources/OutlinePlayback.swift" \
  -o "$probe_app/Contents/MacOS/OutlineProbe"
codesign --force --sign - "$probe_app"
export OUTLINE_PROBE_DATA="$probe_temp/data"
"$probe_app/Contents/MacOS/OutlineProbe"
"$probe_app/Contents/MacOS/OutlineProbe" --resume
