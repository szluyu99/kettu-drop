#!/bin/sh
# Build a read-only disk image from an explicit file list.
set -eu
cd "$(dirname "$0")/.."
version=$(plutil -extract version raw -o - plugin.json)
test "$version" = "$(plutil -extract CFBundleShortVersionString raw -o - helper/Info.plist)"
mkdir -p build dist
stage=$(mktemp -d "$PWD/build/stage.XXXXXX")
trap 'rm -rf "$stage"' EXIT
sh prepare-local.sh "$stage/Kettu Drop App"
cp INSTALL.txt "$stage/"
name="Kettu-Drop-$version-macOS-arm64.dmg"
hdiutil create -quiet -ov -format UDZO -volname "Kettu Drop $version" -fs HFS+ -srcfolder "$stage" "dist/$name"
hdiutil verify "dist/$name"
(cd dist && shasum -a 256 "$name" > "$name.sha256")
