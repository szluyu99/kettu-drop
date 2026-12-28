#!/bin/sh
# Kettu publishes its plugin test harness inside its source tree, not on npm.
set -eu
cd "$(dirname "$0")/.."
ref=b72a0ba6428f646149afeeb6341175d8a4e7a7e1
dir=".vendor/Kettu-$ref"
if [ ! -f "$dir/packages/plugin-api/testing.mjs" ]; then
  mkdir -p .vendor
  git init -q "$dir"
  git -C "$dir" sparse-checkout set packages/plugin-api
  git -C "$dir" fetch --depth=1 --filter=blob:none https://github.com/KettuAI/Kettu.git "$ref"
  git -C "$dir" checkout --detach FETCH_HEAD
fi
npm install --ignore-scripts --no-audit --no-fund --package-lock=false
