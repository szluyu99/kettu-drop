#!/bin/sh
# Optional developer installation. Do not replace an existing app.
set -eu
cd "$(dirname "$0")"
dest="$HOME/Applications/KettuDrop.app"
for item in "$dest" /Applications/KettuDrop.app; do
  if test -e "$item"; then echo "Already present: $item" >&2; exit 1; fi
done
mkdir -p "$HOME/Applications"
ditto build/KettuDrop.app "$dest"
codesign --verify --strict "$dest"
