"""Fetch a fixed build of the reader. Never copy a local score into the site."""
import hashlib
import io
import json
import time
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

OUTPUT = Path("dist")
MANIFEST = json.loads(Path("scripts/assets.json").read_text())


def verified(path, digest):
    return path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == digest


def prepare(entry):
    name, (url, digest) = entry
    if name.startswith("source/"):
        path = Path(".build") / name.removeprefix("source/")
    else:
        path = OUTPUT / name
    if verified(path, digest):
        return
    path.parent.mkdir(exist_ok=True, parents=True)
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=120) as response:
                data = response.read()
            if url.endswith(".zip"):
                with zipfile.ZipFile(io.BytesIO(data)) as archive:
                    member, = [p for p in archive.namelist() if p.endswith(".onnx")]
                    data = archive.read(member)
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError("Unexpected content for " + name)
            path.write_bytes(data)
            return
        except (OSError, TimeoutError):
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)


with ThreadPoolExecutor(5) as pool:
    list(pool.map(prepare, MANIFEST.items()))

with zipfile.ZipFile(OUTPUT / "sources/reader.zip", "w", zipfile.ZIP_DEFLATED) as archive:
    for name in sorted(MANIFEST):
        if name.startswith("source/"):
            source = name.removeprefix("source/")
            archive.write(Path(".build") / source, source)
