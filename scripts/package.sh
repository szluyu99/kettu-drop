#!/bin/sh
# Build a read-only disk image from an explicit file list.
set -eu
cd "$(dirname "$0")/.."
version=$(plutil -extract version raw -o - plugin.json)
test "$version" = "$(plutil -extract CFBundleShortVersionString raw -o - helper/Info.plist)"
sh build.sh
mkdir -p dist
stage=$(mktemp -d "$PWD/build/stage.XXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/Kettu Drop/sh.kettu/ui"
cp README.md plugin.json THIRD_PARTY_NOTICES.txt "$stage/Kettu Drop/"
cp sh.kettu/main.js "$stage/Kettu Drop/sh.kettu/"
cp sh.kettu/ui/index.html sh.kettu/ui/app.js sh.kettu/ui/style.css "$stage/Kettu Drop/sh.kettu/ui/"
cp INSTALL.txt "$stage/"
ditto --noextattr --norsrc build/KettuDrop.app "$stage/KettuDrop.app"
ln -s /Applications "$stage/Applications"
name="Kettu-Drop-$version-macOS-arm64.dmg"
hdiutil create -quiet -ov -format UDZO -volname "Kettu Drop $version" -fs HFS+ -srcfolder "$stage" "dist/$name"
hdiutil verify "dist/$name"
(cd dist && shasum -a 256 "$name" > "$name.sha256")
