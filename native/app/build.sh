#!/bin/sh
# Builds vendor/darwin.noindex/Flightdeck.app from main.swift, Info.plist and Flightdeck.icns: one binary for arm64 and x64,
# macOS 13 or later, ad hoc signed. Needs Xcode or its Command Line Tools. Run it after changing any of them and
# commit the bundle with the source.
# The icon is docs/design/brand/png/icon-dark-*.png packed with `iconutil -c icns`.
set -eu
cd "$(dirname "$0")"
out=../../vendor/darwin.noindex/Flightdeck.app
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
app=$tmp/Flightdeck.app
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"

for arch in arm64 x86_64; do
  # The prefix map keeps the builder's folders out of a published binary.
  xcrun swiftc -swift-version 5 -Osize -whole-module-optimization -target "$arch-apple-macos13.0" \
    -file-prefix-map "$PWD=." -module-cache-path "$tmp/cache" -Xlinker -dead_strip -o "$tmp/$arch" main.swift
  xcrun strip -x "$tmp/$arch"
done

xcrun lipo -create "$tmp/arm64" "$tmp/x86_64" -output "$app/Contents/MacOS/Flightdeck"
cp Info.plist "$app/Contents/Info.plist"
cp Flightdeck.icns "$app/Contents/Resources/Flightdeck.icns"
chmod 755 "$app/Contents/MacOS/Flightdeck"
chmod 644 "$app/Contents/Info.plist" "$app/Contents/Resources/Flightdeck.icns"
# After strip and lipo, which both break the signature the linker made. Signing the bundle seals Info.plist and the
# icon too, and takes the identifier from Info.plist.
codesign --force --sign - "$app"

mkdir -p "$(dirname "$out")"
rm -rf "$out"
mv "$app" "$out"
codesign --verify --strict --deep "$out"
# Which source the committed app came from: a test fails when one of these changed without a rebuild.
shasum -a 256 main.swift build.sh Info.plist > SOURCE.sha256
binary=$out/Contents/MacOS/Flightdeck
echo "built $(cd "$out" && pwd): $(xcrun lipo -archs "$binary"), $(wc -c < "$binary" | tr -d ' ') bytes"
