#!/bin/sh
# Builds vendor/darwin/fdeck-menubar from main.swift: one binary for arm64 and x64, macOS 13 or later, ad hoc signed.
# Needs Xcode or its Command Line Tools. Run it after changing main.swift and commit the binary with the source.
set -eu
cd "$(dirname "$0")"
out=../../vendor/darwin/fdeck-menubar
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

for arch in arm64 x86_64; do
  # The prefix map keeps the builder's folders out of a published binary.
  xcrun swiftc -swift-version 5 -Osize -whole-module-optimization -target "$arch-apple-macos13.0" \
    -file-prefix-map "$PWD=." -module-cache-path "$tmp/cache" -Xlinker -dead_strip -o "$tmp/$arch" main.swift
  xcrun strip -x "$tmp/$arch"
done

mkdir -p "$(dirname "$out")"
rm -f "$out"
xcrun lipo -create "$tmp/arm64" "$tmp/x86_64" -output "$out"
# After strip and lipo, which both break the signature the linker made.
codesign --force --sign - --identifier com.nesolva.flightdeck.menubar "$out"
chmod 755 "$out"
codesign --verify --strict "$out"
# Which source the committed binary came from: a test fails when main.swift or this script changed without a rebuild.
shasum -a 256 main.swift build.sh > SOURCE.sha256
echo "built $(cd "$(dirname "$out")" && pwd)/$(basename "$out"): $(xcrun lipo -archs "$out"), $(wc -c < "$out" | tr -d ' ') bytes"
