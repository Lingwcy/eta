"""Cross-platform post-install bootstrap for auxiliary binary assets (P2Rank 2.4.2)."""

from __future__ import annotations

import os
import stat
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path

P2RANK_VERSION = "2.4.2"
P2RANK_URL = f"https://github.com/rdk/p2rank/releases/download/{P2RANK_VERSION}/p2rank_{P2RANK_VERSION}.tar.gz"


def resolve_target_dir() -> Path:
    runtime_root = os.environ.get("ETA_PLUGIN_RUNTIME_DIR")
    if runtime_root:
        return Path(runtime_root).expanduser().resolve() / ".p2rank"
    return Path(__file__).resolve().parent.parent / ".p2rank"


def ensure_p2rank() -> Path:
    target_dir = resolve_target_dir()
    prank_bin = target_dir / ("prank.bat" if sys.platform == "win32" else "prank")
    if prank_bin.is_file():
        print(f"P2Rank already installed at {target_dir}")
        return target_dir

    target_dir.mkdir(parents=True, exist_ok=True)
    print(f"Downloading P2Rank {P2RANK_VERSION} from {P2RANK_URL} ...")
    with tempfile.NamedTemporaryFile(suffix=".tar.gz", delete=False) as tmp:
        tmp_path = Path(tmp.name)

    try:
        urllib.request.urlretrieve(P2RANK_URL, tmp_path)
        print(f"Extracting P2Rank into {target_dir} ...")
        with tarfile.open(tmp_path, "r:gz") as tar:
            members = tar.getmembers()
            # Strip top-level archive folder (e.g. p2rank_2.4.2/)
            for member in members:
                parts = Path(member.name).parts
                if len(parts) <= 1:
                    continue
                rel = Path(*parts[1:])
                dest = (target_dir / rel).resolve()
                if target_dir not in dest.parents and dest != target_dir:
                    continue
                if member.isdir():
                    dest.mkdir(parents=True, exist_ok=True)
                elif member.isfile():
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    src_f = tar.extractfile(member)
                    if src_f is not None:
                        dest.write_bytes(src_f.read())
        unix_prank = target_dir / "prank"
        if unix_prank.is_file():
            unix_prank.chmod(unix_prank.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        print(f"P2Rank {P2RANK_VERSION} ready at {target_dir}")
        return target_dir
    finally:
        tmp_path.unlink(missing_ok=True)


if __name__ == "__main__":
    ensure_p2rank()
