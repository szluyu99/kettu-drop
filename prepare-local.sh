#!/bin/sh
# Stage a self-contained local plugin without overwriting an installed copy.
set -eu
cd "$(dirname "$0")"
dest=${1:-"$PWD/local-plugin"}
if test -e "$dest"; then echo "Already present: $dest" >&2; exit 1; fi
sh build.sh
mkdir -p "$dest/sh.kettu/ui" "$dest/build"
cp README.md README.zh-CN.md plugin.json THIRD_PARTY_NOTICES.txt "$dest/"
cp sh.kettu/main.js "$dest/sh.kettu/"
cp sh.kettu/ui/index.html sh.kettu/ui/app.js sh.kettu/ui/history.js sh.kettu/ui/style.css "$dest/sh.kettu/ui/"
ditto --noextattr --norsrc build/KettuDrop.app "$dest/build/KettuDrop.app"
codesign --verify --strict "$dest/build/KettuDrop.app"
