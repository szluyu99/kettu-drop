#!/bin/sh
# Only runtime files, notices and listing assets belong in an install.
set -eu
cd "$(dirname "$0")/.."
node pack.cjs --check
mkdir -p dist
python3 - <<'PY'
from pathlib import Path
import hashlib
import json
import shutil
import tempfile
import zipfile

version = json.loads(Path("plugin.json").read_text())["version"]
assert version == json.loads(Path("package.json").read_text())["version"]
base = Path("dist")
listing = json.loads(Path(".kettu/listing.json").read_text())
paths = ["plugin.json", "README.md", "README.zh-CN.md", "THIRD_PARTY_NOTICES.txt",
         "assets/icon.png", ".kettu/listing.json", "sh.kettu/main.js",
         "sh.kettu/ui/index.html", "sh.kettu/ui/qr.js", "sh.kettu/ui/history.js", "sh.kettu/ui/view.js",
         "sh.kettu/ui/style.css", *listing.get("screenshots", [])]
archive = base / f"Kettu-Drop-{version}-macOS-plugin.zip"
with tempfile.TemporaryDirectory(dir=base) as work:
    root = Path(work) / "Kettu Drop"
    with zipfile.ZipFile(archive, "w") as z:
        for name in sorted(paths):
            src = Path(name)
            assert src.is_file() and not src.is_symlink() and src.resolve().is_relative_to(Path.cwd())
            target = root / src
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, target)
            entry = zipfile.ZipInfo("Kettu Drop/" + name)
            entry.external_attr = 0o100644 << 16
            z.writestr(entry, src.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
    dest = base / "Kettu Drop"
    if dest.exists():
        assert (dest / "plugin.json").is_file() and not dest.is_symlink()
        shutil.rmtree(dest)
    root.rename(dest)
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
archive.with_suffix(".zip.sha256").write_text(f"{digest}  {archive.name}\n")
print(archive, digest)
PY
