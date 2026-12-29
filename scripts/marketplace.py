"""Package the sidebar with a reference to the attested GitHub release asset."""
import hashlib
import json
from pathlib import Path
import shutil
import sys
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
asset = Path(sys.argv[1])
manifest = json.loads((root / "plugin.json").read_text())
version = manifest["version"]
native = manifest["extensions"]["sh.kettu"]["native"]
program, = native["programs"]
app = Path(program.pop("path")).name
with ZipFile(asset) as archive:
    archive.getinfo(f"{app}/Contents/MacOS/KettuDrop")
    if asset.name != "KettuDrop-arm64.zip" or archive.testzip():
        raise ValueError("Invalid native release asset")
program.update(url=f"{native['source']}/releases/download/v{version}/{asset.name}",
               sha256=hashlib.sha256(asset.read_bytes()).hexdigest(),
               size=asset.stat().st_size, run=app)

dest = root / "dist" / f"app-{version}"
package = dest / "Kettu Drop App"
package.mkdir(parents=True, exist_ok=False)
(package / "plugin.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
for name in ("README.md", "README.zh-CN.md", "THIRD_PARTY_NOTICES.txt", "assets/icon.png",
             ".kettu/listing.json", "sh.kettu/main.js", "sh.kettu/ui/index.html",
             "sh.kettu/ui/app.js", "sh.kettu/ui/history.js", "sh.kettu/ui/style.css",
             *json.loads((root / ".kettu/listing.json").read_text())["screenshots"]):
    source = root / name
    if source.resolve() != source or not source.is_relative_to(root):
        raise ValueError(name)
    (package / name).parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, package / name)

with ZipFile(dest / f"Kettu-Drop-App-{version}-plugin.zip", "w", ZIP_DEFLATED) as out:
    for path in sorted(package.rglob("*")):
        if path.is_file():
            out.write(path, path.relative_to(dest))
print(package)
