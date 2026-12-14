#!/bin/bash
# Build the independent listening fixture using an existing development build.
set -euo pipefail
cd "$(dirname "$0")/../.."
root="$PWD"
work="$(mktemp -d "${TMPDIR:-/tmp}/outline-voice.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
app="${1:?Supply a new output path ending in .app}"
if [[ "$app" != *.app || -e "$app" ]]; then
  echo "请指定尚不存在的 .app 输出路径。" >&2
  exit 2
fi
id="org.example.outlinelisten.voicepreview"
src="$root/mobile/modules/outline-native/ios"
original="${2:?Supply an existing development .app with a wildcard provisioning profile}"
reference="${3:-}"
mkdir -p "$app"
cp "$original"/{AppIcon60x60@2x.png,Assets.car,embedded.mobileprovision} "$app/"
codesign -d --entitlements - --xml "$original" 2>/dev/null > "$work/entitlements.plist"

team=$(security cms -D -i "$app/embedded.mobileprovision" | plutil -extract TeamIdentifier.0 raw -o - -)
plutil -replace application-identifier -string "$team.$id" "$work/entitlements.plist"
cat > "$app/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>org.example.outlinelisten.voicepreview</string>
<key>CFBundleDisplayName</key><string>翻页听试听</string>
<key>CFBundleName</key><string>VoicePreview</string>
<key>CFBundleExecutable</key><string>VoicePreview</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleDevelopmentRegion</key><string>zh-Hans</string>
<key>CFBundleVersion</key><string>2</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleIcons</key><dict><key>CFBundlePrimaryIcon</key><dict><key>CFBundleIconFiles</key><array><string>AppIcon60x60</string></array><key>CFBundleIconName</key><string>AppIcon</string></dict></dict>
<key>UILaunchScreen</key><dict/>
<key>MinimumOSVersion</key><string>17.0</string>
<key>LSRequiresIPhoneOS</key><true/>
<key>UIDeviceFamily</key><array><integer>1</integer></array>
</dict></plist>
PLIST
{ echo 'import Foundation'; sed -n '/^struct OutlineNativeError:/,$p' "$src/OutlineNativeModule.swift"; } > "$work/Types.swift"
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON fixtures/ios-voices/samples.mjs "$app" "$reference"
xcrun --sdk iphoneos swiftc -sdk "$(xcrun --sdk iphoneos --show-sdk-path)" -target arm64-apple-ios17.0 -parse-as-library -O "$work/Types.swift" "$src/OutlineSpeech.swift" "fixtures/ios-voices/Preview.swift" -o "$app/VoicePreview"
identity=$(security find-identity -v -p codesigning | awk '/Apple Development:/ {print $2; exit}')
test -n "$identity"
codesign --force --sign "$identity" --entitlements "$work/entitlements.plist" --timestamp=none "$app"
codesign --verify --deep --strict "$app"
