#!/bin/bash
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
out=$(mktemp -d "${TMPDIR:-/tmp}/tapflow-probe.XXXXXXXX")
app="$out/Probe.app"
mkdir "$app"
cp "$src/Info.plist" "$app/Info.plist"
xcrun --sdk iphonesimulator swiftc -parse-as-library -target "$(uname -m)-apple-ios17.0-simulator" \
  -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" "$src/Probe.swift" -o "$app/Probe"
codesign --force --sign - "$app"
ditto -c -k --norsrc --keepParent "$app" "$out/Probe.app.zip"
echo "$out/Probe.app.zip"
