"""Build the scanner source download and cache only versioned application resources."""
from pathlib import Path
import hashlib
import json
import base64
import zipfile

dist = Path("dist")
(dist / "sources").mkdir(exist_ok=True)
with zipfile.ZipFile(dist / "sources/scanner.zip", "w", zipfile.ZIP_DEFLATED) as archive:
    for name in ("src", "test", "public", "scripts", ".github/workflows"):
        for path in sorted(Path(name).iterdir()):
            if path.is_file():
                archive.write(path)
    for name in ("LICENSE", "README.md", "package.json", "package-lock.json", "tsconfig.json", ".gitignore"):
        archive.write(name)

paths = [p.relative_to(dist).as_posix() for p in sorted(dist.rglob("*")) if p.is_file()]
files = {name: hashlib.sha256((dist / name).read_bytes()).hexdigest()
         for name in paths if name != "offline.js" and not name.startswith(("models/", "sources/"))}
version = hashlib.sha256(json.dumps(files).encode()).hexdigest()[:20]
worker = Path("scripts/offline.js").read_text()
(dist / "offline.js").write_text("const version = " + json.dumps(version) + "\nconst paths = " +
                                json.dumps({key: 'sha256-' + base64.b64encode(bytes.fromhex(value)).decode() for key, value in files.items()}) + "\n" + worker)
