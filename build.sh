#!/bin/sh
set -eu
cd "$(dirname "$0")"
app="$PWD/build/KettuDrop.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp assets/drop.icns "$app/Contents/Resources/drop.icns"
(cd helper && CGO_ENABLED=1 GOOS=darwin GOARCH=arm64 go build -buildvcs=false -trimpath -ldflags="-linkmode=external -s -w" -o "$app/Contents/MacOS/KettuDrop" .)
cp helper/Info.plist "$app/Contents/Info.plist"
codesign --force --sign - --options runtime "$app"
codesign --verify --strict "$app"
