#!/usr/bin/env python3
"""Zip extension/ so it can be installed on Orion (iOS) or side-loaded."""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT = ROOT / "extension"
DIST = ROOT / "dist"


def main() -> None:
    manifest = json.loads((EXT / "manifest.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    DIST.mkdir(exist_ok=True)
    target = DIST / f"watchsomuch-magnet-qbittorrent-{version}.zip"

    files = sorted(
        path
        for path in EXT.rglob("*")
        if path.is_file() and ".DS_Store" not in path.name
    )

    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in files:
            archive.write(path, path.relative_to(EXT).as_posix())

    size = target.stat().st_size
    print(f"wrote {target.relative_to(ROOT)} ({len(files)} files, {size / 1024:.1f} KiB)")


if __name__ == "__main__":
    main()
